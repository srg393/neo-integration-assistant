'use strict';
/**
 * The tools the assistant may use (the built-in chat, or Claude in Chrome through
 * window.poc.tool). Each tool calls the project; nothing here can read a secret
 * value or send data to the target without the developer's click in the dashboard.
 */

const authSchema = {
  type: 'object',
  description: 'How to sign in. Secret fields hold a reference such as "secret:SHOP_TOKEN", never the value. {baseUrl} in tokenUrl is replaced by the base URI.',
  properties: {
    type: { type: 'string', enum: ['none', 'apiKeyHeader', 'apiKeyQuery', 'bearer', 'basic', 'oauthClientCredentials', 'oauthPassword', 'oauthRefreshToken'] },
    header: { type: 'string' }, param: { type: 'string' }, value: { type: 'string' }, token: { type: 'string' },
    username: { type: 'string' }, password: { type: 'string' }, refreshToken: { type: 'string' },
    tokenUrl: { type: 'string' }, clientId: { type: 'string' }, clientSecret: { type: 'string' },
    scope: { type: 'string' }, audience: { type: 'string' },
    credentialsIn: { type: 'string', enum: ['body', 'header'] }, bodyFormat: { type: 'string', enum: ['form', 'json'] }
  },
  required: ['type']
};

const requestSchema = {
  type: 'object',
  properties: {
    method: { type: 'string' }, path: { type: 'string', description: 'Request URI, added to the base URI. &{...} placeholders read from the record.' },
    query: { type: 'object' }, body: { description: 'Request parameters (JSON body). "&{Payload}" sends the Payload object.' }, headers: { type: 'object' }
  },
  required: ['path']
};

const TRANSFORMER_HELP = [
  'Blocks (Alumio names in brackets):',
  'setValues [Set values] {values: {"Payload.key": "&{Code.Value}", "Payload.active": true}} (dotted keys write nested fields);',
  'mergeLookup [Merge transformer output + Execute HTTP request] {connector: "source"|"target", request: {method: "GET", path, query}, as: "product", pick?, onError?: "empty"} (reads an API and keeps the answer under "as"; only reading calls);',
  'filter [Condition on field value] {condition: JMESPath, onFalse?: "skip"|"fail", message?};',
  'when [Apply transformer conditionally] {condition, transformers: [...]};',
  'forEach [For each item] {path: "Items", transformers: [...]};',
  'getBranches [Get branches from a path] {path: "Items.*" or "Payload"};',
  'script {code: "JavaScript body with the record as data; return a value", source?, destination?}.',
  'Placeholders &{JMESPath} read from the current record; a single placeholder keeps its type; use &{x || \'\'} when empty is allowed. Give every step a short "label".'
].join(' ');

const TOOLS = [
  {
    name: 'get_project_state',
    description: 'Read where the POC stands: route, plan, connections (secret references only), which secrets are entered or still missing, tests, incoming, transformers, outgoing, required target fields, sample count, run summaries, problems and the step checklist.',
    input_schema: { type: 'object', properties: {} },
    run: (p) => {
      const s = p.publicState();
      return { ...s, samples: s.samples.length, lastDryRun: s.lastDryRun && s.lastDryRun.summary, lastSend: s.lastSend && s.lastSend.summary, lastHappy: s.lastHappy && s.lastHappy.summary };
    }
  },
  {
    name: 'list_library',
    description: 'The connector library: every system with its id, kind, whether it can be a source or a target, which record types are documented, and whether it has a list call and a write call template. Also the skills and platforms.',
    input_schema: { type: 'object', properties: {} },
    run: (p) => ({
      connectors: p.library.index(),
      skills: p.library.skills().map((s) => ({ id: s.id, name: s.name, group: s.group, on: p.state.route.skills.includes(s.id) })),
      platforms: p.library.platforms().map((x) => ({ id: x.id, name: x.name })),
      entities: p.library.entities().map((e) => e.id)
    })
  },
  {
    name: 'get_connector_docs',
    description: 'The API documentation of one system from the library, with its setup template: base URI, sign-in, secret names, test call, list call with paging, write call and required fields. Use it before setting up or mapping a system.',
    input_schema: { type: 'object', properties: { system: { type: 'string', description: 'Library id, e.g. "compano" or "shopify"' } }, required: ['system'] },
    run: (p, i) => {
      const text = p.library.describe(i.system, p.state.route.entity);
      if (!text) throw new Error(`Unknown system "${i.system}". Ids: ${p.library.connectors().map((c) => c.id).join(', ')}`);
      return { docs: text };
    }
  },
  {
    name: 'list_templates',
    description: 'Setup starting points per system (connection name, base URI pattern, sign-in type). For the full template of one system use get_connector_docs; apply_template applies it.',
    input_schema: { type: 'object', properties: {} },
    run: (p) => p.library.templates()
  },
  {
    name: 'set_route',
    description: 'Set the route on the Plan tab: source and target system (library ids), what moves (products, customers, orders, invoices, stock, prices), the integration platform, the skills to apply, the client requirement and a sample record. Send only what changes.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'string' }, target: { type: 'string' }, entity: { type: 'string' }, platform: { type: 'string' },
        skills: { type: 'array', items: { type: 'string' } }, requirement: { type: 'string' }, sample: { type: 'string' }
      }
    },
    run: (p, i) => p.setRoute(i)
  },
  {
    name: 'apply_template',
    description: 'Set up the connection(s) for the route\'s systems from the library: the HTTP API connection, the incoming call (source) and the outgoing call (target). Secure boxes appear for the secrets. Returns the {fill-ins} the developer still has to give (host names, layout names) and notes.',
    input_schema: { type: 'object', properties: { role: { type: 'string', enum: ['source', 'target', 'both'] } } },
    run: (p, i) => p.applyTemplate(i)
  },
  {
    name: 'save_plan',
    description: 'Save the functional answer and the field mapping, shown on the Plan tab. Use only field names from the documentation or a sample. status: "mapped", "decision" (someone must choose; say what in the note) or "gap" (no known source). Required target fields first.',
    input_schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: '2 or 3 sentences that answer the client' },
        functional: { type: 'array', items: { type: 'object', properties: { topic: { type: 'string' }, answer: { type: 'string' } } }, description: '3 to 6 items: what is synced, new and changed records, timing, errors' },
        mapping: { type: 'array', items: { type: 'object', properties: { source: { type: 'string' }, target: { type: 'string' }, transform: { type: 'string' }, note: { type: 'string' }, status: { type: 'string', enum: ['mapped', 'decision', 'gap'] }, required: { type: 'boolean' } } } },
        steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' } } }, description: '4 to 8 build steps for the chosen platform' },
        prerequisites: { type: 'array', items: { type: 'string' } },
        questions: { type: 'array', items: { type: 'string' } },
        lookups: {
          type: 'array',
          description: 'Lookups the route needs before the payload can be built (Merge transformer output with a GET). Mapping sources may then read from "<as>.<path>".',
          items: { type: 'object', properties: { as: { type: 'string' }, connector: { type: 'string', enum: ['source', 'target'] }, path: { type: 'string' }, query: { type: 'object' }, pick: { type: 'string' }, note: { type: 'string' } }, required: ['as', 'path'] }
        }
      },
      required: ['summary', 'mapping']
    },
    run: (p, i) => p.savePlan(i)
  },
  {
    name: 'auto_map',
    description: 'Fill in the field mapping automatically, without AI: every target field gets the source field that means the same thing, from the library\'s field lists and a record, with the conversion it needs (a language, a number, a list, true/false). from: "sample" (the Plan tab sample, default), "read" (the record read from the source) or "example" (the library\'s example record). The developer\'s own changes are kept unless keepEdits is false. Every route already has a mapping; use this after the sample changed.',
    input_schema: { type: 'object', properties: { from: { type: 'string', enum: ['sample', 'read', 'example'] }, keepEdits: { type: 'boolean' }, language: { type: 'string', description: 'For targets that take one text, e.g. "en" or "nl-NL"' } } },
    run: (p, i) => p.autoMap(i)
  },
  {
    name: 'update_mapping',
    description: 'Change rows of the mapping. Each change names the target field and one of: source (a source path; the conversion is chosen again), how (a conversion: {"type": "copy" | "text" | "number" | "boolean" | "language" (with "lang") | "translations" | "first" | "join" | "wrap" | "hexId" | "uuid" | "cents" | "fromCents"}), value (a fixed value), add: true (add a target field from the target\'s field list), remove: true. language sets the language of every one-language row.',
    input_schema: {
      type: 'object',
      properties: {
        changes: { type: 'array', items: { type: 'object', properties: { target: { type: 'string' }, source: { type: 'string' }, how: { type: 'object' }, value: {}, add: { type: 'boolean' }, remove: { type: 'boolean' } }, required: ['target'] } },
        language: { type: 'string' }
      }
    },
    run: (p, i) => p.updateMapping(i)
  },
  {
    name: 'build_route_from_plan',
    description: 'Turn the mapping into route steps: one Merge lookup per lookup (with a check that it found something), scripts for translations and ids, one Set values step that builds the Payload with every row\'s conversion, and a step that leaves out empty values. Replaces steps made earlier from the mapping and keeps the others. Returns what could not be built (no source, an id that needs a lookup) and mapped fields missing from the record read.',
    input_schema: { type: 'object', properties: {} },
    run: (p) => p.routeFromPlan()
  },
  {
    name: 'request_secret',
    description: 'Ask the developer for a password, API key, token, client id or client secret. The dashboard shows a secure input box; the value goes to the server and you never see it. Use one call per secret. Then wait for the developer to confirm before testing.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Capitals, digits and _, for example SHOP_TOKEN' },
        label: { type: 'string', description: 'What the developer should paste, in plain words, e.g. "Webshop API token"' },
        help: { type: 'string', description: 'Where they can find it, one sentence' }
      },
      required: ['name', 'label']
    },
    run: (p, i) => p.requestSecret(i)
  },
  {
    name: 'set_connector',
    description: 'Save the source or target HTTP API connection: name (e.g. "CompanoConnect"), base URI, sign-in (with secret references) and extra headers. Overwrites the previous one for that role.',
    input_schema: {
      type: 'object',
      properties: {
        role: { type: 'string', enum: ['source', 'target'] },
        name: { type: 'string', description: 'Connection name, e.g. "CompanoConnect"' },
        description: { type: 'string' },
        system: { type: 'string', description: 'System name shown in the dashboard, e.g. "Akeneo PIM"' },
        libraryId: { type: 'string', description: 'Library id of the system, e.g. "akeneo"' },
        baseUrl: { type: 'string' },
        auth: authSchema,
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        minIntervalMs: { type: 'integer', description: 'Pause between calls, for strict rate limits' }
      },
      required: ['role', 'baseUrl', 'auth']
    },
    run: (p, i) => p.setConnector(i.role, i)
  },
  {
    name: 'test_connection',
    description: 'Make one reading call on the source or target to check the sign-in and see what an answer looks like: GET, or POST for a GraphQL query or a search endpoint.',
    input_schema: {
      type: 'object',
      properties: { role: { type: 'string', enum: ['source', 'target'] }, method: { type: 'string', enum: ['GET', 'POST'] }, path: { type: 'string' }, query: { type: 'object' }, body: {} },
      required: ['role', 'path']
    },
    run: (p, i) => p.testConnection(i.role, i)
  },
  {
    name: 'set_incoming',
    description: 'Save the incoming configuration (HTTP Subscriber): how records are read from the source (the list call, the paging type, where the list sits in the answer) and optional input transformers that run before the route.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'e.g. "Compano-Product-Feed-fetch"' },
        description: { type: 'string' },
        request: { type: 'object', properties: { method: { type: 'string', enum: ['GET', 'POST'] }, path: { type: 'string' }, query: { type: 'object' }, body: {} }, required: ['path'] },
        paging: {
          type: 'object',
          description: 'type none | page {param,start,sizeParam,size,totalPagesPath,totalPagesHeader,totalCountPath,in} | offset {param,sizeParam,size,in} | cursor {param,cursorPath,hasMorePath,in,bodyPath} | nextLink {path} | linkHeader',
          properties: { type: { type: 'string', enum: ['none', 'page', 'offset', 'cursor', 'nextLink', 'linkHeader'] } },
          required: ['type']
        },
        itemsPath: { type: 'string', description: 'Pattern to items: JMESPath to the list in each answer, e.g. "Items", "value", "_embedded.items", "@" for a bare list' },
        recordId: { type: 'string', description: 'JMESPath to a readable id in each record, used in reports, e.g. "Code.Value" or "identifier"' },
        transformers: { type: 'array', items: { type: 'object' }, description: 'Input transformers, same blocks as set_transformers' }
      },
      required: ['request', 'paging']
    },
    run: (p, i) => p.setIncoming(i)
  },
  {
    name: 'fetch_sample',
    description: 'Read the first page from the source and keep up to 5 records as samples. Returns every field path of the first record, which is what you map from.',
    input_schema: { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 5 } } },
    run: (p, i) => p.fetchSample(i.count || 2)
  },
  {
    name: 'set_transformers',
    description: 'Save the route\'s transformer chain that turns one source record into the payload. Replaces the previous chain. A "send" step at the end becomes the outgoing configuration. ' + TRANSFORMER_HELP,
    input_schema: { type: 'object', properties: { transformers: { type: 'array', items: { type: 'object' } } }, required: ['transformers'] },
    run: (p, i) => p.setTransformers(i.transformers)
  },
  {
    name: 'set_outgoing',
    description: 'Save the outgoing configuration (HTTP Publisher): the write call on the target, e.g. {method: "PUT", path: "/product/&{Payload.key}", body: "&{Payload}"}. In a dry run nothing is sent.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, description: { type: 'string' }, label: { type: 'string' }, request: requestSchema, as: { type: 'string', description: 'Where the answer is kept, default _response' } },
      required: ['request']
    },
    run: (p, i) => p.setOutgoing(i)
  },
  {
    name: 'test_transformers',
    description: 'The transformer tester: run the input transformers, the route and the outgoing (as a dry run) on one sample record and see the record before and after every step. Pass transformers to try a chain without saving it.',
    input_schema: { type: 'object', properties: { record: { type: 'integer', minimum: 0, maximum: 4 }, transformers: { type: 'array', items: { type: 'object' } } } },
    run: async (p, i) => {
      const r = await p.testTransformers(i);
      const s = JSON.stringify(r);
      return s.length > 12000 ? { ...r, trace: r.trace.map((t) => ({ step: t.step, status: t.status, error: t.error })), note: 'Trace shortened to the step outcomes.' } : r;
    }
  },
  {
    name: 'dry_run',
    description: 'Run the flow on 1 to 10 records without sending anything. Shows, per record, what would be sent or which step failed and why.',
    input_schema: { type: 'object', properties: { records: { type: 'integer', minimum: 1, maximum: 10 } } },
    run: (p, i) => p.dryRun(i.records || 3)
  },
  {
    name: 'request_send_approval',
    description: 'Ask the developer to approve sending 1 to 3 products to the target for real. Only possible after a dry run without errors. The developer clicks Approve or Decline in the dashboard; you cannot send yourself.',
    input_schema: { type: 'object', properties: { records: { type: 'integer', minimum: 1, maximum: 3 }, note: { type: 'string' } } },
    run: (p, i) => p.requestSendApproval(i)
  },
  {
    name: 'get_last_results',
    description: 'Read the full result of the last dry run, the last real send and the last happy-flow run, including the record before and after each step.',
    input_schema: { type: 'object', properties: { which: { type: 'string', enum: ['dryRun', 'send', 'happy'] } }, required: ['which'] },
    run: (p, i) => {
      const r = { dryRun: p.state.lastDryRun, send: p.state.lastSend, happy: p.state.lastHappy }[i.which];
      if (!r) return { none: true };
      const s = JSON.stringify(r);
      return s.length > 12000 ? { ...r, results: r.results.slice(0, 2), note: 'Shortened to the first two records.' } : r;
    }
  }
];

const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

async function runTool(project, name, input) {
  const t = byName[name];
  if (!t) return { error: `Unknown tool ${name}` };
  try { return await t.run(project, input || {}); }
  catch (e) { return { error: e.message, status: e.status, body: e.body }; }
}

const toolDefinitions = TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));

module.exports = { TOOLS, toolDefinitions, runTool };
