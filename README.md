# Integration engine (hackathon prototype)

A small engine that runs an integration flow on the happy path: read from a source API page by page, transform each record, and send it to a target API. It uses the same building blocks as an iPaaS such as Alumio (HTTP connector, set values, get branches, for each, merge a lookup), so a flow that works here can be rebuilt there for production.

Not for production: no scheduler, queue, monitoring or parallel runs.

## Try it

```bash
npm install
npm test                                   # 40 tests against a local mock PIM, webshop and ERP
node examples/serve-mock.js &              # mock systems on port 4010
export PIM_API_KEY=demo-key SHOP_CLIENT_ID=demo-client SHOP_CLIENT_SECRET=demo-secret
node src/cli.js check examples/pim-items-to-webshop.json
node src/cli.js run examples/pim-items-to-webshop.json --dry-run --id Code.Value
node src/cli.js run examples/pim-items-to-webshop.json --id Code.Value --out run.json
```

`run.json` holds every record with the record before and after each step, and every HTTP call with secrets masked.

## HTTP connector

| Setting | Values |
|---|---|
| `baseUrl` | The API root. A request path starting with `/` is added to it; a full URL (a next-page link) is used as is. |
| `auth.type` | `none`, `apiKeyHeader` (`header`, `value`), `apiKeyQuery` (`param`, `value`), `bearer` (`token`), `basic` (`username`, `password`), `oauthClientCredentials` (`tokenUrl`, `clientId`, `clientSecret`, optional `scope`, `audience`, `credentialsIn: header`, `bodyFormat: json`), `oauthPassword` (adds `username`, `password`), `oauthRefreshToken` (adds `refreshToken`; a new refresh token in the answer replaces a `secret:` one, as Exact Online needs) |
| `headers` | Extra headers on every call |
| `minIntervalMs` | Minimum time between calls. Calls on one connector always run one at a time. |
| `retries` | Retries on 429, 502, 503, 504 and network errors, honouring `Retry-After`. Default 3. |
| `timeoutMs` | Default 30000 |

Secrets: write `"env:NAME"` and the value is read from the environment variable `NAME` at call time. Flow files never hold keys, and logs mask sign-in headers and key-like query parameters.

## Paging (incoming)

| `paging.type` | Settings | Fits |
|---|---|---|
| `none` | | single call |
| `page` | `param`, `start`, `sizeParam`, `size`, `totalPagesPath`, `totalPagesHeader` or `totalCountPath`; `in: body` for search APIs | BigCommerce, WooCommerce, Adobe Commerce (`totalCountPath: total_count`), Shopware search (`in: body`) |
| `offset` | `param`, `sizeParam`, `size`, optional `in: body` | commercetools (small sets), many REST APIs |
| `cursor` | `param`, `cursorPath`, `hasMorePath`, `in: body` with `bodyPath` for GraphQL | Compano feeds, HubSpot, Shopify GraphQL |
| `nextLink` | `path` (JMESPath to the link in the body) | OData (`"@odata.nextLink"`), Exact Online (`d.__next`), Akeneo (`_links.next.href`), Salesforce (`nextRecordsUrl`) |
| `linkHeader` | | Shopify REST, WooCommerce, GitHub |

`itemsPath` turns each item into its own record. `maxPages` and `maxRecords` limit a test run, and the result always says when a run stopped early.

## Transformer blocks

| Block | What it does |
|---|---|
| `setValues` | `values: { "Payload.key": "&{Code.Value}", "Payload.active": true }`. Dotted keys write nested fields. |
| `getBranches` | `path: "Items.*"` gives one record per item; `path: "Payload"` keeps only that part. |
| `forEach` | `path: "Items"`, `transformers: [...]` runs blocks on every item inside the record. |
| `mergeLookup` | Calls a connector and stores the answer under `as` (required, so a lookup can never overwrite the record). Optional `pick` (JMESPath) and `onError: "empty"`. |
| `filter` | `condition` (JMESPath). When false: drop quietly, `onFalse: "skip"` (reported as skipped) or `onFalse: "fail"`. |
| `when` | Runs `transformers` only when `condition` holds. |
| `script` | JavaScript with the record as `data`; `source` to pass a part, `destination` to store the result. Time limit 1 s. |
| `send` | Sends the request to a connector and stores the answer under `_response`. In a dry run it stores what would have been sent instead. |

Placeholders are `&{JMESPath}` as in Alumio, with two differences: an expression may contain braces (`&{ {a: b} }`), and a path that finds nothing is an error that names the placeholder. Use `&{X || ''}` when empty is allowed.

## Known limits

- JSON only. XML, SOAP and CSV responses are not parsed yet.
- One run at a time, in one process. No schedule, no stored state between runs (so no "changed since last run" yet).
- The script block runs in a Node `vm` context with a time limit. That is not a security boundary: only run scripts the team wrote or reviewed.
- Rate limits are handled by pacing and retries, not by daily quotas.

## NEO Integration Assistant (POC dashboard and Alumio-style builder)

**The short path.** Choose a source, what moves and a target on the Plan tab: the field mapping fills in straight away, with no API key, no token and no AI (see Automatic mapping below). Click **Confirm the mapping** and the **Integrate** tab opens with six steps: connect the source, connect the target, read a sample, build the route from the mapping, test without sending, send one record. **Connect** opens a popup that asks for the base URI and the token (or user name and password, or OAuth client). NEO then finds how the sign-in works with one reading call per try: without signing in, the documented way, as a query parameter (`api_key`, `apikey`, `key`, `access_token`, `token`), as a bearer token, in the usual headers (`X-API-Key`, `apikey`, `api-key`, `X-Auth-Token`, `Authorization`, `Authorization: Token`, `X-Shopify-Access-Token`, `Ocp-Apim-Subscription-Key`), and as a basic user name. The popup lists every try with its status code. The token goes to the server's memory only. The demo route (Demo PIM to Demo webshop) has a saved mapping, so the whole path can be tried without an assistant.

```bash
ANTHROPIC_API_KEY=... node src/poc/server.js     # http://127.0.0.1:4300, local only
```

The assistant sits on the left. The right side has the same tabs and forms as an Alumio integration, and the developer can edit everything there by hand:

| Tab | What it holds |
|---|---|
| Plan | The Integration Assistant: choose the source, the target and what moves from the connector library, write the client requirement, pick the platform and the skills, and get the functional answer, field mapping, build steps, prerequisites and client questions. "Create Set values from this mapping" turns the plan into a route step. |
| Connections | One HTTP API connection per system: name, base URI, authentication (secret fields hold `secret:NAME` with a masked box beside them), headers, pacing. A connection test and the system's API documentation sit next to the form. |
| Incoming | The HTTP Subscriber: connection, method, request URI, query parameters, pattern to items, record id; sub-tabs for input transformers and paging (Advanced). Read sample shows the real records and their field paths. |
| Route | The transformer chain with a form per block (Set values, Merge transformer output, Condition on field value, Apply transformer conditionally, For each item, Get branches from a path, Script), an Edit as JSON box, the sample's field paths to click into a step, a checklist of the target's required fields, and the transformer tester (before and after every step on one sample record, nothing sent). |
| Outgoing | The HTTP Publisher: connection, method, request URI, request parameters (`&{Payload}` by default), plus dry run and "Send 1 product for real" (which still needs the Approve click). |
| Runs | Dry run, the approved send and the happy flow, each record with every step's before and after. |
| Library | The connector library and the skills, with forms to add your own. Team additions are saved in `poc-library.json` next to the project file. |

Unsaved edits stay in their form while the assistant works; a note appears when the assistant changed the same thing meanwhile.

**Connector library.** Fifteen systems are built in, each a summary of the vendor's API documentation plus a setup template (connection, list call with paging, write call, required fields, secret names): Compano PIM, CloudSuite, Dynamics NAV, Shopify, Adobe Commerce, BigCommerce, commercetools, Shopware 6, WooCommerce, Business Central, SAP S/4HANA Cloud, Exact Online, Akeneo, Salesforce and HubSpot. A local demo PIM and demo webshop point at the mock on port 4010. "Set up connections from the library" applies the templates; values in `{braces}` such as `{api-host}` are fill-ins the dashboard keeps flagging until they are replaced.

**Always in the background.** The assistant's system prompt holds the documentation and setup template of every connector and every skill (cached between calls), plus the current route, plan and connections. Claude in Chrome gets the same through `window.poc.help()` (route, docs of both systems, skills that are on, tools) and `window.poc.docs()` (everything).

**Skills.** Team skills from the Integration Assistant (create or update, reference data first, paging and changes only, translations, keys, orders, B2B, errors, go-live), Alumio know-how (building blocks, choosing transformers, placeholders and JMESPath, testing and debugging) and the Compano to CloudSuite lessons. Ticked skills are the rules for the route; the rest stay as background.

**Safety.** Keys and passwords are only typed into masked boxes and stay in the server's memory; the assistant, the project file and the exported flow only hold `secret:NAME`, and a chat message that looks like a key is blocked. Tests, lookups and the incoming call may only read (GET, a GraphQL query or a search call), and nothing may DELETE. A real send needs the developer's Approve click; the happy flow (up to 1,000 products) only unlocks when every POC step is done. Download flow exports the flow as JSON for the engine's command line.

**Try it locally.** Start `node examples/serve-mock.js`, choose Demo PIM and Demo webshop on the Plan tab and click "Set up connections from the library". The mock's values are `demo-key` for `DEMO_PIM_KEY`, `demo-client` for `DEMO_SHOP_CLIENT_ID` and `demo-secret` for `DEMO_SHOP_CLIENT_SECRET`.

Known limits: SAP S/4HANA can only be a source (writing needs a CSRF token fetch), Navision's SOAP functions are not called (JSON only), and the library's field lists are the common ones, so map from a real sample.

Settings: `ANTHROPIC_API_KEY` (for the built-in chat), `ANTHROPIC_MODEL` (default `claude-sonnet-5-5`), `PORT` (default 4300).

### Automatic mapping (no API key)

Every route has a field mapping the moment its source, record type and target are chosen. `src/poc/automap.js` builds it without AI from `src/poc/library/schemas.js`, which holds, per system and record type, an example record (what the list call returns) and the fields of the write call with their type, whether they are required, defaults and notes.

- **Matching.** A target field gets the source field with the same meaning: first the meaning the library gives both fields, then the field name against the names that meaning goes by in other systems (`ItemNo`, `sku`, `Code.Value`, `hs_sku`), then the value (13 digits look like a GTIN). Each row says how sure it is: Sure, Likely or Check.
- **Conversions.** One language from a text per language, every language as translations, text to number, a status to true/false and back, a value into a list, the first item of a list, a stable id or UUID made from the SKU, amounts in cents. Order lines map item by item.
- **The route.** Build the route turns the mapping into steps the engine runs: the lookups with a check that they found something, scripts for translations and ids, one Set values step, and a last step that leaves out empty values. Required fields stop the record with a message that names the field; optional ones are left out.
- **The arrow mapper.** The Plan tab shows the source fields on the left and the target fields on the right, joined by animated arrows (green: sure, dashed amber: check, orange: set by people). Drag a source field onto a target field to change an arrow, or click one and then the other; the cross removes an arrow. Grey values are from the library's example record, not from your system, until you paste a record or read one from the source. Conversions, fixed values and languages are in the folded table under the arrows.
- **One click.** Create one product (or customer, order, ...) in the target: NEO opens the Connect popup for any system that is not signed in yet, builds the route from the arrows, reads the first records from the source, tests them without sending, and sends the first one that passes. The card shows what was sent, the target's answer, and any records passed over with the reason. Like Approve, only the developer's click does this; the assistant cannot. Step by step on the Integrate tab still works.
- **A record you paste.** Under the mapping, "The records come from" switches between reading the source's API and a record you paste (one JSON record, or a list). With a pasted record only the target needs a login: the one click runs the route on your record and sends it, and a lookup is skipped when your record already holds its data. "What will be sent" shows the method, address and JSON body before you click, without any login.
- **Confirm, or add your thoughts.** Confirm the mapping opens the Integrate tab. Add your thoughts sends what you write ("the name should be the Dutch text") to Claude, which moves the arrows with `update_mapping`; that needs `ANTHROPIC_API_KEY` on the server, and without it the request is copied for Claude in Chrome.
- **Saved mappings.** Save as the team's mapping stores the mapping in `poc-library.json`; it is used every time that route is chosen. Compano to CloudSuite has a mapping the team reviewed.
- **Record types.** Products, customers, orders, invoices, stock and prices, each with its own list and write call per system where the library knows it (`read.call` and `writeCall` in `schemas.js`). When a system has no field list for the chosen type, the Plan tab offers the systems that have one and a demo route. Switching the type keeps the connections and switches the calls. The assistant tools `auto_map` and `update_mapping` do the same as the buttons.

**CloudSuite orders.** The library has CloudSuite's order update call: `PATCH /api/order/{ID}` (the default: only PATCH sets `erp_order_number` and `state`), plus `PUT /api/order/{ID}` and `PUT /api/order/ext:<key>` in its documentation. The CloudSuite base URI is `https://{api-host}/api`: products sit under `/origin/{ORIGIN}/...`, orders under `/order/...`. An ERP sales order maps to the update with the CloudSuite order ID in the URL; that ID and the state are marked Check, because the ID must be the one the order had when it was fetched and the state takes draft, quotation, confirmed, processing, done or cancel. The call that fetches CloudSuite orders is not in the library, so a fetched order maps from the order shape (reference, order_lines, ...) and the incoming call is set by hand.

**Try it.** Start `node examples/serve-mock.js` and `node src/poc/server.js` and open http://127.0.0.1:4300. Each record type has a demo route that runs end to end on the local mock:

| What moves | Source | Target |
|---|---|---|
| Products | Demo PIM (`http://127.0.0.1:4010/pim`, token `demo-key`) | Demo webshop |
| Customers, orders | Demo webshop (`http://127.0.0.1:4010/shop`, OAuth client `demo-client` / `demo-secret`) | Demo ERP |
| Stock, prices, invoices | Demo ERP (`http://127.0.0.1:4010/erp`, user `demo-user` / `demo-pass`) | Demo webshop |

Choose the route, click Confirm the mapping, and on the Integrate tab connect both systems, read a sample, build the route, run the dry run and send one record. The demo data has one record that stops on purpose: an item without a unit, a customer and an order without a customer number.

### Without an API key: Claude in Chrome as the assistant

Start the server without `ANTHROPIC_API_KEY`:

```bash
node examples/serve-mock.js        # optional: mock PIM and webshop on port 4010
node src/poc/server.js             # http://127.0.0.1:4300 in browser assistant mode
```

Open the page in Chrome, open the Claude side panel and ask, for example: "Build the integration POC on this page for the route on the Plan tab. Read window.poc.help() first." Claude then works through the page's own functions:

| Function | What it does |
|---|---|
| `await window.poc.help()` | The working order, the route, the API docs of both systems, the skills that are on, and the full tool list |
| `await window.poc.docs(system?)` | The documentation of one library system, or of every connector plus every skill |
| `await window.poc.state()` | Where the POC stands |
| `await window.poc.tool(name, input)` | Runs a tool (set_route, apply_template, save_plan, set_connector, test_connection, set_incoming, fetch_sample, set_transformers, set_outgoing, test_transformers, dry_run, ...) and refreshes the page |
| `await window.poc.note(text)` | Shows a short message in the activity log |
| `window.poc.open(tab)` | Shows a tab: plan, connections, incoming, route, outgoing, runs, library |

Keys and passwords are typed by the developer into the masked boxes, and a real send needs the developer's Approve click. No tool can do either.
