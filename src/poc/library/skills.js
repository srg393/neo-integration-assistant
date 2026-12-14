'use strict';
/**
 * Integration skills: short pieces of team knowledge the assistant applies.
 *
 *   group "team"     the Integration Assistant's mapping skills (switch on or off per route)
 *   group "alumio"   how Alumio (and this engine, which uses the same building blocks) works
 *   group "project"  lessons from the Compano to CloudSuite build
 *
 * The assistant always has every skill in its background. The ones switched on
 * for the route are the rules it must apply to the plan.
 */

const SKILLS = [
  { id: 'upsert', group: 'team', name: 'Create or update', on: true, text: [
    'Decide per record whether to create or update. When PUT replaces the whole object and PATCH cannot create, keep a storage entry per record with the key and the full payload last sent.',
    'No entry: create with the full payload. Entry differs: send only the changed fields. Entry equal: skip. Save the entry only after the target answered with success.',
    'Lists are replaced by the target, so always send complete lists.'
  ].join(' ') },
  { id: 'refdata', group: 'team', name: 'Reference data first', on: true, text: [
    'Anything a record points to (unit, brand, catalog, category, attribute, customer group) must exist in the target before the record is sent. List these as prerequisites.',
    'Say which are created once by hand and which need their own interface that runs before the main one.'
  ].join(' ') },
  { id: 'delta', group: 'team', name: 'Paging and changes only', on: true, text: [
    'State how all pages are fetched and where a page limit can silently cut off data. Split pages into one task per record, so one bad record does not block the rest.',
    'For daily runs prefer changed records only, and say which field or parameter makes that possible. Respect call limits and maintenance windows of the source.'
  ].join(' ') },
  { id: 'lang', group: 'team', name: 'Translations', on: false, text: [
    'For multilingual fields map each language separately and leave out a language whose text is empty. Name the language codes on both sides and flag codes that do not match.'
  ].join(' ') },
  { id: 'keys', group: 'team', name: 'Keys and duplicates', on: false, text: [
    'Pick one stable business key per record (item code, customer number, order number) and store it on both sides. Prefer an upsert on that key over search-then-create.',
    'Never match on a name or an e-mail address alone. Say what happens when the key changes in the source.'
  ].join(' ') },
  { id: 'orders', group: 'team', name: 'Orders: webshop to ERP', on: false, text: [
    'Send an order to the ERP only when it is complete (paid or approved). Use the webshop order number as the external reference, so a retry cannot create a second order.',
    'Match the customer by the ERP customer number stored on the webshop account. Say what flows back: order status, shipment with tracking, invoice.'
  ].join(' ') },
  { id: 'b2b', group: 'team', name: 'B2B customers and prices', on: false, text: [
    'In B2B the ERP usually owns customers, payment terms, credit blocks and customer-specific prices. Map company, contact persons and addresses as separate records.',
    'Say whether prices are synced as price lists or fetched live, and how a blocked customer is handled on the webshop.'
  ].join(' ') },
  { id: 'errors', group: 'team', name: 'Errors and retries', on: false, text: [
    'Say what happens on each kind of failure: a validation error stops only that record and is reported with the field name; a rate limit or timeout is retried later with a pause; a sign-in error stops the run and alerts the team.',
    'Name the call limits of both systems and keep the call rate below them.'
  ].join(' ') },
  { id: 'golive', group: 'team', name: 'Go-live checks', on: false, text: [
    'End the build steps with checks before go-live: record counts per system, a sample of records compared field by field, a full-volume test run with its duration, and what to do when a run has to be repeated.'
  ].join(' ') },

  // ---- Alumio platform knowledge ----
  { id: 'alumio-blocks', group: 'alumio', name: 'Alumio building blocks', on: true, text: [
    'An HTTP API connection (HTTP client) holds the base URI and sign-in of one system; requests refer to it by name, for example CompanoConnect.',
    'An incoming configuration (Execute HTTP request, HTTP Subscriber) fetches data and turns it into tasks. A route joins one incoming to one outgoing with transformers in between.',
    'An outgoing configuration (Execute HTTP request, HTTP Publisher) runs its transformers on New tasks and sends the result. Task statuses: New, Processing, Finished, Failed, Skipped.',
    'Transformers before New tasks shape what is stored, and a filter there means the task is never created. Transformers after New tasks change only what is sent and apply on the next run without fetching again.',
    'Empty output in incoming means no task; empty output in outgoing means the task is Skipped.',
    'In this dashboard: Connections = HTTP API connections, Incoming = HTTP Subscriber with its input transformers, Route = the transformer chain, Outgoing = HTTP Publisher.'
  ].join(' ') },
  { id: 'alumio-transformers', group: 'alumio', name: 'Choosing transformers', on: true, text: [
    'For each item (forEach) changes items inside one entity: use it when each item needs a lookup or a payload. Get branches from a path (getBranches, e.g. Items.* or Items.*.Payload) cuts one entity into one entity per item without changing it. Loop to prepare, then branch to split.',
    'A path like Products.*.ProductFeaturesEDynamic.* reaches nested lists in one step.',
    'Wrap every lookup in Merge transformer output (mergeLookup) with a named template such as {"product": "&{@}"} (the "as" name). A bare HTTP transformer replaces the data, and without the name response fields can overwrite the item\'s own fields.',
    'Condition on field value (filter) drops or skips the entity; Apply transformer conditionally (when) runs inner steps only when a condition holds. Decide deliberately: skip (not sellable) or fail (data error).',
    'A skip in the outgoing skips the whole task: when a task is a page of 50 products, all 50 are skipped. Per-record skips need per-record tasks, so split in the incoming.',
    'Set values builds the payload; Request Parameters (the outgoing body) decides what is sent. A field that is only in Set values never reaches the target, so send &{Payload} when the payload is complete.',
    'Standard patterns: build inside a result or Payload object and send only that; name helper fields *_tmp and remove them at the end; translate codes with a dictionary map; send only changes with a storage filter in the incoming.'
  ].join(' ') },
  { id: 'alumio-placeholders', group: 'alumio', name: 'Placeholders and JMESPath', on: true, text: [
    '&{...} placeholders are JMESPath. List positions use brackets: compano.Items[0].OrderUnitCode.Value (Items.0 is a syntax error).',
    'a || b falls back when a is empty; a && b is empty when a is empty. values(obj) turns an object into a list; [?IsArchived == `false`] filters; [?value] drops empty entries.',
    'A missing key is an error that stops the transformer: good for required fields. For optional fields add a fallback: &{Description.Value || \'\'}.',
    'Inside a loop, paths are relative to the current item. Joining placeholders always gives a string; a single placeholder keeps its type; literal JSON true stays a boolean.',
    'In Alumio a placeholder ends at the first }, so build objects as plain JSON with one placeholder per value (this engine allows braces inside, but keep flows portable).',
    'Filter fields in a URI: left side = field name in the feed being searched, right side = value read from the current entity, for example filter=Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}.',
    'Keep identifiers such as GTIN and EAN as strings: they have leading zeros.'
  ].join(' ') },
  { id: 'alumio-debugging', group: 'alumio', name: 'Testing and debugging', on: true, text: [
    'Read the target\'s HTTP response body first: it names the failing field, for example {"uom": ["Object with import_key=MMT does not exist."]}.',
    'Check the resolved request URL and body, not the configured template. Step through the tester: check the entity after the lookup, after Set values and after the branch.',
    'Get real data before mapping: open a sample record (Entity Data) and take the true field paths from it; never guess them.',
    'Trace a field to every place it is used before changing it. Changing a record\'s key changes its identity: records made under the old key are no longer updated, which leaves duplicates or orphans.',
    'Plan for missing source values: an empty placeholder stops the step, so skip the record with a condition or add a fallback.',
    'Status codes: 404 wrong path (missing /api segment, trailing slash), 415 content type, 400 field validation (read the body), 401 expired token.'
  ].join(' ') },

  // ---- Project lessons: Compano to CloudSuite ----
  { id: 'compano-cloudsuite', group: 'project', name: 'Compano to CloudSuite lessons', on: false, text: [
    'Design that worked: read the item feed with ItemSetCode=NDK, loop Items.*, look up the product with Merge + GET on the product feed (template {"product": "&{@}"}), build Payload with Set values, branch on Items.*.Payload, then PUT product/&{key}.',
    'Decisions: product key = item code, code = item code, NDK is a catalog (catalogs: ["&{ItemSetCode.Value}"]). No fallback for the key; missing required data fails the product.',
    'ShortDescription goes to description and Description to description2. Brand goes to brand and to the attribute BRAND; the type number is a searchable identifier.',
    'Always add ItemSetCode=NDK for sales items: without it a page size of 1 can return the purchase item. A Compano cursor belongs to one feed and one filter.',
    'Create once by hand in CloudSuite, with origin set: catalog NDK, tax category defaulttax, attribute groups GENERAL and SPECIFICATIONS, attributes BRAND, TYPE_NUMBER and GTIN (free text, searchable), and the units of measure.',
    'Run order: reference data (feature attributes, brands) first, then the category tree, then products, then assets. Prices come from Navision, not from Compano PriceInfos.',
    'Use PUT while this is the only writer; switch to PATCH before another system writes fields on the product.'
  ].join(' ') }
];

/* Integration platforms for the build steps. "any" gives platform-neutral steps. */
const PLATFORMS = [
  { id: 'alumio', name: 'Alumio', text: SKILLS.filter((s) => s.group === 'alumio').map((s) => s.text).join(' ') },
  { id: 'any', name: 'Any platform (general steps)', text: '' },
  { id: 'boomi', name: 'Boomi', text: '' },
  { id: 'mulesoft', name: 'MuleSoft', text: '' },
  { id: 'workato', name: 'Workato', text: '' },
  { id: 'celigo', name: 'Celigo', text: '' },
  { id: 'make', name: 'Make', text: '' },
  { id: 'n8n', name: 'n8n', text: '' },
  { id: 'code', name: 'Custom code', text: '' }
];

const ENTITIES = [
  { id: 'products', label: 'Products' }, { id: 'customers', label: 'Customers' }, { id: 'orders', label: 'Orders' },
  { id: 'invoices', label: 'Invoices' }, { id: 'stock', label: 'Stock' }, { id: 'prices', label: 'Prices' }
];

/* The saved example from the Integration Assistant, shown until the assistant writes a plan. */
const EXAMPLE = {
  route: { source: 'compano', target: 'cloudsuite', entity: 'products', platform: 'alumio' },
  requirement: 'Every item we sell must be on the webshop, with brand, GTIN and manufacturer type number searchable. Product texts come from the PIM in all our languages. New and changed items should be on the shop the next morning.',
  sample: JSON.stringify({
    Code: { Value: '87110923' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' },
    GTIN: { Value: '0123456789012' }, ProductCode: { Value: '110923' }, ProductManufacturerCode: { Value: '8714598002200' },
    product: { Products: [{
      Brand: { Value: 'Brady' }, Type: { Value: 'EXAMPLE-TYPE-01' },
      ShortDescription: { Value: { 'en-GB': 'Wire marker sleeve (example text)', 'nl-NL': 'Draadmarkering (voorbeeldtekst)' } },
      Description: { Value: { 'en-GB': 'Longer product text (example)' } }
    }] }
  }, null, 2),
  plan: {
    summary: 'Every sales item in the PIM becomes one product on the webshop, with the item code as its key. Brand, GTIN and type number are stored as searchable attributes, so a buyer can find a product by any of them.',
    functional: [
      { topic: 'What is synced', answer: 'Only sales items (item set NDK). Each one is completed with the brand, type number and texts of its product before it is sent.' },
      { topic: 'New and changed items', answer: 'A new item is created in full. A changed item sends only the fields that changed. An item with no change is skipped.' },
      { topic: 'Languages', answer: 'Texts are sent in every language that has text in the PIM. An empty language is left out, because the webshop rejects empty translations.' },
      { topic: 'When data is missing', answer: 'An item without a code, unit or product fails with a clear message. There is no fallback key, so a wrong product cannot be created by accident.' },
      { topic: 'Timing', answer: 'A nightly run picks up items changed since the last run. The PIM allows one call at a time and restarts at night, so the run is planned around that.' }
    ],
    mapping: [
      { source: 'Code.Value', target: 'key', transform: 'Copy', note: 'The item code is the product key.', status: 'mapped', required: true },
      { source: 'Code.Value', target: 'code', transform: 'Copy', note: '', status: 'mapped', required: true },
      { source: 'product.Products[0].ShortDescription.Value', target: 'name', transform: 'Copy per language', note: 'The client still has to agree the name pattern.', status: 'decision', required: true },
      { source: 'product.Products[0].ShortDescription.Value', target: 'description', transform: 'Copy per language', note: 'Empty languages are left out.', status: 'mapped', required: false },
      { source: 'product.Products[0].Description.Value', target: 'description2', transform: 'Copy per language', note: '', status: 'mapped', required: false },
      { source: 'OrderUnitCode.Value', target: 'uom', transform: 'Copy', note: 'The unit must exist in the webshop first.', status: 'mapped', required: true },
      { source: 'ItemSetCode.Value', target: 'catalogs', transform: 'Wrap in a list', note: 'NDK is sent as the catalog.', status: 'mapped', required: false },
      { source: 'product.Products[0].Brand.Value', target: 'brand', transform: 'Lookup on the product feed', note: 'The brand must exist in the webshop first.', status: 'mapped', required: false },
      { source: 'GTIN.Value', target: 'ean', transform: 'Copy', note: '', status: 'mapped', required: false },
      { source: 'ProductCode.Value', target: 'oem', transform: 'Copy', note: '', status: 'mapped', required: false },
      { source: 'product.Products[0].Brand.Value', target: 'attributes[key=BRAND].value', transform: 'Copy', note: 'Searchable attribute.', status: 'mapped', required: false },
      { source: 'product.Products[0].Type.Value', target: 'attributes[key=TYPE_NUMBER].value', transform: 'Copy', note: 'Searchable attribute.', status: 'mapped', required: false },
      { source: 'GTIN.Value', target: 'attributes[key=GTIN].value', transform: 'Copy as text', note: 'Free text keeps the leading zeros.', status: 'mapped', required: false },
      { source: '', target: 'active', transform: 'Fixed value true', note: '', status: 'mapped', required: true },
      { source: '', target: 'category', transform: 'Fixed value', note: 'This is the tax category. Confirm the value with the client.', status: 'decision', required: false },
      { source: 'product.Products[0].AllAssetLinks', target: 'product images and PDFs', transform: '', note: 'The assets API of the webshop is not in the library yet.', status: 'gap', required: false }
    ],
    steps: [
      { title: 'Read the item feed', detail: 'Fetch the sales items page by page with the filter ItemSetCode=NDK, following the cursor until hasNext is false.' },
      { title: 'Look up the product of each item', detail: 'Call the product feed with ProductCode and ProductManufacturerCode, and keep the answer next to the item under its own name.' },
      { title: 'Build the payload', detail: 'Fill one webshop product per item from the mapping above.' },
      { title: 'Split into one record per product', detail: 'Each product becomes its own task, so one bad record does not block the others.' },
      { title: 'Decide: new, changed or the same', detail: 'Compare with the stored key and payload. New goes to PUT, changed to PATCH, the same is skipped.' },
      { title: 'Send and remember', detail: 'PUT or PATCH product/{key}. Store the key and the payload after a successful answer.' }
    ],
    prerequisites: [
      'Catalog NDK exists in the webshop.',
      'Units of measure such as PCE exist.',
      'Every brand that the items use exists.',
      'Attributes BRAND, TYPE_NUMBER and GTIN exist as searchable free-text attributes.',
      'Records made by hand have their Origin set, or the API cannot find them.'
    ],
    lookups: [
      { as: 'product', connector: 'source', path: '/api/feed/v2/{productLayoutName}/1', query: { filter: 'Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}' }, note: 'The product of the item on the product feed: brand, type number and texts.', ensure: { condition: 'product.Products[0]', message: 'No product found for this item on the product feed.' } }
    ],
    questions: [
      'What is the name pattern for a product on the webshop?',
      'Should an archived product fail or be skipped?',
      'Which tax category applies to all products?',
      'Where is the documentation of the assets API?'
    ]
  }
};

/* Mappings reviewed by the team, shown instead of the automatic one for their route. */
const EXAMPLES = [EXAMPLE];

module.exports = { SKILLS, PLATFORMS, ENTITIES, EXAMPLE, EXAMPLES };
