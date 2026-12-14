'use strict';
/** The automatic field mapping: no AI, no token. Every product route must build a route the engine runs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/poc/library');
const { Project } = require('../src/poc/project');
const { autoMapFor, buildChain, catalog } = require('../src/poc/automap');
const { runChain } = require('../src/transformers');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poc-map-'));
const row = (plan, target) => plan.mapping.find((m) => m.target === target);

test('every route of every record type gets a mapping whose route runs in the engine on the source example', async () => {
  const lib = new Library(null);
  let ran = 0;
  for (const entity of ['products', 'customers', 'orders', 'stock', 'prices', 'invoices']) {
  const cells = catalog(lib, entity).cells;
  assert.ok(cells.length > 200, 'all sources times all targets');
  for (const c of cells) {
    const route = { source: c.source, target: c.target, entity, platform: 'alumio' };
    const read = (lib.schema(c.source, entity) || {}).read;
    if (!read || !read.example) continue;
    const plan = autoMapFor(lib, route);
    const { steps } = buildChain(plan, { library: lib, route });
    // The example record already holds what the lookups add, so the lookups and their checks are left out here.
    const r = await runChain(steps.filter((s) => s.type !== 'mergeLookup' && s.type !== 'filter'), structuredClone(read.example), { dryRun: true });
    assert.equal(r.error, undefined, `${c.source} -> ${c.target}: ${r.error && r.error.message}`);
    for (const m of plan.mapping.filter((x) => x.required && x.status !== 'gap' && !x.needsLookup)) {
      assert.notEqual(m.preview, null, `${c.source} -> ${c.target}: required ${m.target} has a value`);
    }
    ran++;
  }
  }
  assert.ok(ran > 600, `${ran} routes ran`);
});

test('demo PIM to demo webshop: every field mapped, with the lookup, a language, translations and a list', () => {
  const lib = new Library(null);
  const plan = autoMapFor(lib, { source: 'demo-pim', target: 'demo-shop', entity: 'products', platform: 'alumio' });
  assert.equal(plan.auto.origin, 'library');
  assert.ok(plan.mapping.every((m) => m.status === 'mapped'));
  assert.deepEqual(plan.lookups.map((l) => l.as), ['product']);
  assert.deepEqual(row(plan, 'name').how, { type: 'language', lang: 'en-GB' });
  assert.equal(row(plan, 'name').preview, 'Wire marker sleeve (example)');
  assert.equal(row(plan, 'translations').how.type, 'translations');
  assert.equal(row(plan, 'catalogs').how.type, 'wrap');
  assert.equal(row(plan, 'active').how.value, true);
  assert.equal(row(plan, 'uom').confidence, 'sure');
});

test('a record from an API the library does not know maps by names and values', () => {
  const lib = new Library(null);
  const record = { ItemNo: 'A-100', Title: 'Desk lamp', EAN13: '0123456789012', SalesPrice: '49.95', Active: 'yes', Stock: 7 };
  const plan = autoMapFor(lib, { source: 'rest', target: 'woocommerce', entity: 'products', platform: 'alumio' }, { record });
  assert.equal(row(plan, 'sku').source, 'ItemNo');
  assert.equal(row(plan, 'name').source, 'Title');
  assert.equal(row(plan, 'regular_price').source, 'SalesPrice');
  assert.equal(row(plan, 'global_unique_id').source, 'EAN13');
  assert.equal(row(plan, 'status').preview, 'publish', '"yes" means active');
  assert.equal(row(plan, 'stock_quantity').preview, '7');
});

test('the developer edits the mapping: another source, a fixed value, a language, add and remove', () => {
  const p = new Project(path.join(tmp(), 'p.json'));
  p.setRoute({ source: 'demo-pim', target: 'demo-shop' });
  assert.equal(p.state.plan.auto.origin, 'library');
  p.updateMapping({ changes: [{ target: 'brand', source: 'product.Products[0].Type.Value' }] });
  assert.equal(row(p.state.plan, 'brand').preview, 'TYPE-A');
  assert.equal(row(p.state.plan, 'brand').confidence, 'set');
  p.updateMapping({ changes: [{ target: 'uom', value: 'PCE' }] });
  assert.deepEqual(row(p.state.plan, 'uom').how, { type: 'fixed', value: 'PCE' });
  p.updateMapping({ language: 'nl-NL' });
  assert.equal(row(p.state.plan, 'name').preview, 'Draadmarkering (voorbeeld)');
  p.updateMapping({ changes: [{ target: 'ean', remove: true }] });
  assert.equal(row(p.state.plan, 'ean'), undefined);
  p.updateMapping({ changes: [{ target: 'ean', add: true }] });
  assert.equal(row(p.state.plan, 'ean').source, 'GTIN.Value');
  p.updateMapping({ changes: [{ target: 'key', remove: true }] });
  assert.equal(row(p.state.plan, 'key').status, 'gap', 'a required field cannot disappear');
  assert.throws(() => p.updateMapping({ changes: [{ target: 'brand', source: 'a[?' }] }), /not a valid JMESPath/);

  // Building the route uses the edits; the fixed unit is a literal value.
  const built = p.routeFromPlan();
  const set = p.state.transformers.find((s) => s.type === 'setValues');
  assert.equal(set.values['Payload.uom'], 'PCE');
  assert.ok(built.notAutomatic.some((x) => /^key: no source/.test(x)));
});

test('the sample follows the source, a pasted record is kept, and switching back keeps the changes', () => {
  const p = new Project(path.join(tmp(), 'p.json'));
  p.setRoute({ source: 'demo-pim', target: 'demo-shop' });
  assert.match(p.state.route.sample, /ShortDescription/);
  p.updateMapping({ changes: [{ target: 'brand', value: 'Acme' }] });
  p.setRoute({ source: 'shopify' });
  assert.match(p.state.route.sample, /"title"/, 'the Shopify example record');
  assert.equal(p.state.plan.route.source, 'shopify');
  p.setRoute({ sample: JSON.stringify({ title: 'Lamp', variants: { nodes: [{ sku: 'L-1', price: '9.50' }] } }) });
  assert.equal(p.autoMap({ from: 'sample' }).from, 'sample');
  assert.equal(row(p.state.plan, 'name').preview, 'Lamp');
  p.setRoute({ source: 'demo-pim' });
  assert.deepEqual(row(p.state.plan, 'brand').how, { type: 'fixed', value: 'Acme' }, 'the change on the demo route is still there');
  p.setRoute({ source: 'shopify' });
  assert.match(p.state.route.sample, /"Lamp"/, 'the pasted Shopify record is back');
});

test('the team saves a mapping for a route; it is used next time; removing it brings the automatic one back', () => {
  const dir = tmp();
  const lib = new Library(path.join(dir, 'lib.json'));
  const p = new Project(path.join(dir, 'p.json'), { library: lib });
  p.setRoute({ source: 'shopify', target: 'woocommerce' });
  p.updateMapping({ changes: [{ target: 'type', value: 'variable' }] });
  p.saveTeamMapping();
  const again = new Project(path.join(tmp(), 'p.json'), { library: new Library(path.join(dir, 'lib.json')) });
  again.setRoute({ source: 'shopify', target: 'woocommerce' });
  assert.equal(again.state.plan.auto.origin, 'team');
  assert.deepEqual(row(again.state.plan, 'type').how, { type: 'fixed', value: 'variable' });
  assert.equal(again.publicState().teamMapping, true);
  again.removeTeamMapping();
  assert.equal(again.state.plan.auto.origin, 'library');
  assert.deepEqual(row(again.state.plan, 'type').how, { type: 'fixed', value: 'simple' });
});

test('the reviewed Compano to CloudSuite mapping builds attributes, translations and the product lookup', () => {
  const p = new Project(path.join(tmp(), 'p.json'));
  assert.equal(p.state.plan.auto.origin, 'reviewed');
  const r = p.routeFromPlan();
  const types = p.state.transformers.map((s) => s.type);
  assert.deepEqual(types.slice(0, 2), ['mergeLookup', 'filter']);
  assert.equal(p.state.transformers[0].request.path, '/api/feed/v2/{productLayoutName}/1');
  const set = p.state.transformers.find((s) => s.type === 'setValues');
  assert.deepEqual(set.values['Payload.attributes'].map((a) => a.key), ['BRAND', 'TYPE_NUMBER', 'GTIN']);
  assert.match(set.values['Payload.name'], /_map\.f\d/, 'the name per language comes from a script');
  assert.ok(r.notAutomatic.some((x) => /^category: the fixed value is still to choose/.test(x)));
});

test('a mapping written by the assistant gets conversions, field lists and previews', () => {
  const p = new Project(path.join(tmp(), 'p.json'));
  p.setRoute({ source: 'demo-pim', target: 'demo-shop' });
  p.savePlan({ summary: 'S', mapping: [{ source: 'Code.Value', target: 'key', transform: 'Copy', status: 'mapped', required: true }, { source: 'ItemSetCode.Value', target: 'catalogs', transform: 'Wrap in a list', status: 'mapped' }, { source: '', target: 'active', transform: 'Fixed value true', status: 'mapped' }] });
  assert.equal(p.state.plan.auto.origin, 'assistant');
  assert.equal(row(p.state.plan, 'catalogs').how.type, 'wrap');
  assert.equal(row(p.state.plan, 'catalogs').preview, '["NDK"]');
  assert.equal(row(p.state.plan, 'active').preview, 'true');
  assert.ok(p.state.plan.auto.sourceFields.length > 5 && p.state.plan.auto.targetFields.length > 5);
});

test('CloudSuite orders: the update call from the CloudSuite order API, and an order fetched from CloudSuite', async () => {
  const lib = new Library(null);
  assert.deepEqual(lib.outgoingFor('cloudsuite', 'orders').request, { method: 'PATCH', path: '/order/&{OrderId}', body: '&{Payload}' });
  assert.equal(lib.connector('cloudsuite').setup.baseUrl, 'https://{api-host}/api', 'orders live outside /origin/{ORIGIN}');
  assert.equal(lib.connector('cloudsuite').setup.outgoing.request.path, '/origin/{ORIGIN}/product/&{Payload.key}');
  const route = { source: 'business-central', target: 'cloudsuite', entity: 'orders', platform: 'alumio' };
  const plan = autoMapFor(lib, route);
  assert.equal(row(plan, 'OrderId').source, 'externalDocumentNumber');
  assert.equal(row(plan, 'OrderId').confidence, 'check', 'the CloudSuite ID needs a person to check it');
  assert.equal(row(plan, 'erp_order_number').source, 'number');
  assert.equal(row(plan, 'state').confidence, 'check', 'the state has its own values');
  const { steps } = buildChain(plan, { library: lib, route });
  const r = await runChain(steps, structuredClone(lib.schema('business-central', 'orders').read.example), { dryRun: true });
  assert.equal(r.records[0].OrderId, '#1001', 'the ID goes in the URL');
  assert.equal(r.records[0].Payload.OrderId, undefined, 'and not in the body');
  assert.deepEqual(r.records[0].Payload.order_lines, [{ product: { key: '1896-S' }, description: 'Wire marker sleeve', type: 'line', quantity: 2, unit_price: '12.5' }]);
  const back = autoMapFor(lib, { source: 'cloudsuite', target: 'business-central', entity: 'orders', platform: 'alumio' });
  assert.equal(row(back, 'externalDocumentNumber').source, 'reference', 'the order number the customer sees');
  assert.equal(row(back, 'salesOrderLines[].lineObjectNumber').source, 'order_lines[0].product.key');
});
