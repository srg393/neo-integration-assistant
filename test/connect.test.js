'use strict';
/** The Connect popup's sign-in detection, mapping confirmation and the route built from the mapping. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-server');
const { Project } = require('../src/poc/project');
const { connectSystem } = require('../src/poc/connect');
const { createServer } = require('../src/poc/server');
const { clearSecrets } = require('../src/http');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poc-con-')), 'p.json');

/** A small API that accepts the token "tok" in exactly one place. */
function api(accepts) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Content-Type', 'application/json');
    if (!accepts(req, url)) { res.statusCode = 401; return res.end('{"error":"no"}'); }
    if (url.pathname !== '/items') { res.statusCode = 404; return res.end('{}'); }
    res.end('{"items":[]}');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

test('connect: finds a token as a query parameter, in a header, with a prefix, and reports when nothing works', async () => {
  clearSecrets();
  const cases = [
    [(req, u) => u.searchParams.get('access_token') === 'tok', 'Query parameter access_token'],
    [(req) => req.headers['x-api-key'] === 'tok', 'Header X-API-Key'],
    [(req) => req.headers.authorization === 'Bearer tok', 'Header Authorization: Bearer <token>'],
    [(req) => req.headers.authorization === 'Token tok', 'Header Authorization: Token <token>']
  ];
  for (const [accepts, expected] of cases) {
    const a = await api(accepts);
    try {
      const p = new Project(tmp());
      p.setRoute({ source: 'rest' });
      const r = await connectSystem(p, { role: 'source', baseUrl: a.url, kind: 'token', values: { token: 'tok' }, test: { path: '/items' } });
      assert.equal(r.ok, true, expected);
      assert.equal(r.method, expected);
      assert.equal(r.attempts[0].label, 'Without signing in');
      assert.equal(p.steps()[0].done, true);
      assert.ok(!JSON.stringify(p.state).includes('"tok"'), 'the token is not in the project');
      assert.ok(!JSON.stringify(r).includes('tok"'), 'the token is not in the answer');
    } finally { a.close(); }
  }
  const a = await api(() => false);
  try {
    const p = new Project(tmp());
    p.setRoute({ source: 'rest' });
    const r = await connectSystem(p, { role: 'source', baseUrl: a.url, kind: 'token', values: { token: 'tok' }, test: { path: '/items' } });
    assert.equal(r.ok, false);
    assert.match(r.message, /None of the sign-in methods worked/);
    assert.equal(p.steps()[0].done, false);
    await assert.rejects(connectSystem(p, { role: 'source', baseUrl: 'https://{host}/api', kind: 'token', values: { token: 'x' } }), /Fill in \{host\}/);
    await assert.rejects(connectSystem(p, { role: 'source', baseUrl: a.url, kind: 'token', values: {}, test: { path: '/items' } }), /Enter the token/);
  } finally { a.close(); }
});

test('connect: signed in counts even when the check path does not exist', async () => {
  const a = await api((req) => req.headers.authorization === 'Bearer tok');
  try {
    const p = new Project(tmp());
    p.setRoute({ source: 'rest' });
    const r = await connectSystem(p, { role: 'source', baseUrl: a.url, kind: 'token', values: { token: 'tok' }, test: { path: '/nothing-here' } });
    assert.equal(r.ok, true);
    assert.equal(r.status, 404);
    assert.match(r.warning, /Signed in/);
  } finally { a.close(); }
});

test('whole flow without an assistant: confirm the demo mapping, connect, sample, route from the mapping, dry run, send', async () => {
  clearSecrets();
  const sys = await mock.start();
  const app = createServer({ projectFile: tmp(), mode: 'browser' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body) => (await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const form = (name, input) => post('/api/tool', { name, input, origin: 'form' });
  try {
    assert.match((await post('/api/plan/confirm', {})).planConfirmed.at, /^20/, 'the Compano example can be confirmed');
    let s = await form('set_route', { source: 'demo-pim', target: 'demo-shop' });
    assert.equal(s.planConfirmed, null, 'a new route needs a new confirmation');
    assert.equal(s.plan.auto.origin, 'library', 'the demo route gets the automatic mapping');
    assert.ok(s.plan.mapping.filter((m) => m.required).every((m) => m.status === 'mapped'), 'every required field is mapped');
    assert.equal(s.plan.mapping.find((m) => m.target === 'name').preview, 'Wire marker sleeve (example)');
    s = await post('/api/plan/confirm', {});
    assert.equal(s.plan.lookups[0].as, 'product');

    s = await post('/api/connect', { role: 'source', baseUrl: sys.url + '/pim', kind: 'token', values: { token: 'demo-key' } });
    assert.equal(s.connect.ok, true);
    assert.equal(s.connect.method, 'Header apikey');
    s = await post('/api/connect', { role: 'target', baseUrl: sys.url + '/shop', kind: 'oauth', tokenUrl: sys.url + '/oauth/token', values: { clientId: 'demo-client', clientSecret: 'demo-secret' } });
    assert.equal(s.connect.ok, true, JSON.stringify(s.connect));
    assert.deepEqual(s.steps.slice(0, 2).map((x) => x.done), [true, true]);
    assert.ok(!JSON.stringify(s).includes('demo-secret') && !JSON.stringify(s).includes('demo-key'));
    assert.equal(s.pendingSecrets.length, 0);

    assert.equal((await form('fetch_sample', { count: 5 })).samples.length, 2);
    s = await form('build_route_from_plan', {});
    assert.equal(s.toolResult.lookups, 1);
    // Lookup, its check, the translations script, Set values, then leaving out empty values.
    assert.deepEqual(s.transformers.map((t) => t.type), ['mergeLookup', 'filter', 'script', 'setValues', 'script']);
    const set = s.transformers.find((t) => t.type === 'setValues');
    assert.equal(set.values['Payload.uom'], '&{OrderUnitCode.Value}', 'a required field stops the record when it is empty');
    assert.deepEqual(set.values['Payload.catalogs'], ["&{not_null(ItemSetCode.Value, '')}"], 'an optional field is left out when it is empty');
    assert.equal(set.values['Payload.active'], true);
    assert.deepEqual(s.toolResult.notAutomatic, []);
    s = await form('dry_run', { records: 3 });
    assert.equal(s.lastDryRun.summary.ready, 2);
    assert.match(s.lastDryRun.results[2].error.message, /Placeholder &\{OrderUnitCode\.Value\} found nothing/);

    const chain = s.transformers.slice();
    chain.splice(1, 0, { type: 'filter', label: 'Skip records without OrderUnitCode.Value (from the mapping)', condition: 'OrderUnitCode.Value', onFalse: 'skip' });
    await form('set_transformers', { transformers: chain });
    s = await form('dry_run', { records: 3 });
    assert.deepEqual([s.lastDryRun.summary.ready, s.lastDryRun.summary.failed, s.lastDryRun.summary.skipped], [2, 0, 1]);
    await post('/api/request-send', { records: 1 });
    s = await post('/api/approve', { approve: true });
    assert.equal(s.lastSend.summary.sent, 1);
    assert.equal(sys.state.put['87110923'].name, 'Wire marker sleeve (example)');
    assert.deepEqual(sys.state.put['87110923'].translations, [{ lang: 'en', value: 'Wire marker sleeve (example)' }, { lang: 'nl', value: 'Draadmarkering (voorbeeld)' }]);
    assert.deepEqual(sys.state.put['87110923'].catalogs, ['NDK']);
    assert.ok(s.steps.every((x) => x.done));
  } finally { await new Promise((r) => app.server.close(r)); await sys.close(); }
});

test('other record types without an assistant: orders from the demo webshop to the demo ERP, stock back to the webshop', async () => {
  clearSecrets();
  const sys = await mock.start();
  const app = createServer({ projectFile: tmp(), mode: 'browser' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body) => (await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const form = (name, input) => post('/api/tool', { name, input, origin: 'form' });
  const shop = { role: 'source', baseUrl: sys.url + '/shop', kind: 'oauth', tokenUrl: sys.url + '/oauth/token', values: { clientId: 'demo-client', clientSecret: 'demo-secret' } };
  const erp = { baseUrl: sys.url + '/erp', kind: 'basic', values: { username: 'demo-user', password: 'demo-pass' } };
  try {
    // Orders: every field mapped, order lines item by item.
    let s = await form('set_route', { source: 'demo-shop', target: 'demo-erp', entity: 'orders' });
    assert.equal(s.route.entity, 'orders');
    assert.ok(s.plan.mapping.every((m) => m.status === 'mapped'), JSON.stringify(s.plan.mapping.filter((m) => m.status !== 'mapped')));
    assert.equal(s.plan.mapping.find((m) => m.target === 'lines[].itemNo').preview, '["87110923","93100428"]');
    assert.equal(s.steps.find((x) => x.id === 'send').label, 'One order sent');
    await post('/api/plan/confirm', {});
    s = await post('/api/connect', shop);
    assert.equal(s.connect.ok, true, JSON.stringify(s.connect));
    assert.equal(s.incoming.request.path, '/api/orders', 'the list call for orders');
    s = await post('/api/connect', { ...erp, role: 'target' });
    assert.equal(s.connect.ok, true, JSON.stringify(s.connect));
    assert.equal(s.connect.method, 'Basic authentication');
    assert.equal(s.outgoing.request.path, '/sales-orders', 'the write call for orders');
    assert.equal((await form('fetch_sample', { count: 5 })).samples.length, 2);
    s = await form('build_route_from_plan', {});
    assert.match(s.transformers.find((t) => t.type === 'setValues').values['Payload.lines'], /^&\{line_items\[\]\.\{/);
    s = await form('dry_run', { records: 3 });
    assert.deepEqual([s.lastDryRun.summary.ready, s.lastDryRun.summary.failed], [2, 1]);
    assert.match(s.lastDryRun.results[2].error.message, /customer\.customer_number/, 'the guest order has no customer number');
    const chain = s.transformers.slice();
    chain.splice(chain.findIndex((t) => t.type === 'setValues'), 0, { type: 'filter', label: 'Skip orders without a customer number', condition: 'customer.customer_number', onFalse: 'skip' });
    await form('set_transformers', { transformers: chain });
    await form('dry_run', { records: 3 });
    await post('/api/request-send', { records: 1 });
    s = await post('/api/approve', { approve: true });
    assert.equal(s.lastSend.summary.sent, 1, JSON.stringify(s.lastSend.results));
    const order = Object.values(sys.state.erp.orders)[0];
    assert.equal(order.externalOrderNo, 'WEB-1001');
    assert.deepEqual(order.lines, [{ itemNo: '87110923', description: 'Wire marker sleeve', quantity: 2, unitPrice: 12.5 }, { itemNo: '93100428', description: 'Lockout hasp', quantity: 1, unitPrice: 37.4 }]);

    // Stock: the ERP is now the source and the webshop the target.
    s = await form('set_route', { source: 'demo-erp', target: 'demo-shop', entity: 'stock' });
    assert.ok(s.plan.mapping.every((m) => m.status === 'mapped'));
    assert.equal(s.lastSend, null, 'the order results went with the record type');
    await post('/api/plan/confirm', {});
    s = await post('/api/connect', { ...erp, role: 'source' });
    assert.equal(s.incoming.request.path, '/stock');
    s = await post('/api/connect', { ...shop, role: 'target' });
    assert.equal(s.outgoing.request.path, '/stock/&{Payload.sku}');
    await form('fetch_sample', { count: 5 });
    await form('build_route_from_plan', {});
    s = await form('dry_run', { records: 3 });
    assert.equal(s.lastDryRun.summary.ready, 3, 'a quantity of 0 is a value');
    await post('/api/request-send', { records: 1 });
    s = await post('/api/approve', { approve: true });
    assert.equal(s.lastSend.summary.sent, 1);
    assert.deepEqual(sys.state.stock['87110923'], { sku: '87110923', quantity: 120, location: 'MAIN' });
  } finally { await new Promise((r) => app.server.close(r)); await sys.close(); }
});

test('one click: sign in, then one button builds the route, tests the first records and creates one product', async () => {
  clearSecrets();
  const sys = await mock.start();
  const app = createServer({ projectFile: tmp(), mode: 'browser' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const raw = async (p, body) => { const r = await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const post = async (p, body) => (await raw(p, body)).body;
  const form = (name, input) => post('/api/tool', { name, input, origin: 'form' });
  try {
    await form('set_route', { source: 'demo-pim', target: 'demo-shop', entity: 'products' });
    let r = await raw('/api/create-one', {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Connect Demo PIM \(local mock\) first/);
    assert.match((await form('create_one', {})).error || '', /not available/, 'the assistant cannot press the button');

    await post('/api/connect', { role: 'source', baseUrl: sys.url + '/pim', kind: 'token', values: { token: 'demo-key' } });
    await post('/api/connect', { role: 'target', baseUrl: sys.url + '/shop', kind: 'oauth', tokenUrl: sys.url + '/oauth/token', values: { clientId: 'demo-client', clientSecret: 'demo-secret' } });
    let s = await post('/api/create-one', {});
    assert.equal(s.created.outcome, 'sent', JSON.stringify(s.created));
    assert.equal(s.created.record, '87110923');
    assert.equal(s.created.request.method, 'PUT');
    assert.equal(s.created.answer.status, 200);
    assert.equal(sys.state.put['87110923'].name, 'Wire marker sleeve (example)', 'the product is in the webshop');
    assert.ok(s.planConfirmed, 'the click confirms the mapping');
    assert.ok(s.transformers.length > 0, 'the route was built from the mapping');
    assert.equal(s.steps.find((x) => x.id === 'send').done, true);
    assert.match(s.chat.at(-1).text, /You created one product in Demo webshop/);

    // A mapping that no record can fill sends nothing and says why.
    const before = Object.keys(sys.state.put).length;
    await form('update_mapping', { changes: [{ target: 'key', source: 'Nope.Value' }] });
    s = await post('/api/create-one', {});
    assert.equal(s.created.outcome, 'none');
    assert.match(s.created.tried[0].reason, /Nope\.Value/);
    assert.equal(Object.keys(sys.state.put).length, before, 'nothing was sent');
  } finally { await new Promise((r) => app.server.close(r)); await sys.close(); }
});

test('paste a record: only the target is connected, one click sends the pasted record', async () => {
  clearSecrets();
  const sys = await mock.start();
  const app = createServer({ projectFile: tmp(), mode: 'browser' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body) => (await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const form = (name, input) => post('/api/tool', { name, input, origin: 'form' });
  const record = {
    Code: { Value: '55550001' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' }, GTIN: { Value: '0123456789999' }, ProductCode: { Value: '550001' }, ProductManufacturerCode: { Value: '8714598002200' },
    product: { Products: [{ Brand: { Value: 'Brady' }, ShortDescription: { Value: { 'en-GB': 'Pasted cable tie', 'nl-NL': 'Geplakte kabelbinder' } } }] }
  };
  try {
    await form('set_route', { source: 'demo-pim', target: 'demo-shop', entity: 'products', useSample: true, sample: JSON.stringify(record) });
    let s = await form('auto_map', { from: 'sample' });
    assert.equal(s.route.useSample, true);
    assert.equal(s.preview.method, 'PUT');
    assert.equal(s.preview.path, '/product/55550001', 'the preview is built from the pasted record');
    assert.equal(s.preview.body.name, 'Pasted cable tie');
    assert.equal(s.preview.from, 'pasted');

    // Only the target: the pasted record already holds what the product lookup adds.
    await post('/api/connect', { role: 'target', baseUrl: sys.url + '/shop', kind: 'oauth', tokenUrl: sys.url + '/oauth/token', values: { clientId: 'demo-client', clientSecret: 'demo-secret' } });
    assert.equal(s.connectors.source, null, 'the source was never connected');
    s = await post('/api/create-one', { from: 'sample' });
    assert.equal(s.created.outcome, 'sent', JSON.stringify(s.created));
    assert.equal(s.created.from, 'pasted');
    assert.deepEqual(sys.state.put['55550001'].translations, [{ lang: 'en', value: 'Pasted cable tie' }, { lang: 'nl', value: 'Geplakte kabelbinder' }]);
    assert.equal(sys.state.calls.filter((c) => c.path.startsWith('/pim/')).length, 0, 'nothing was read from the PIM');

    // Without the lookup's data and without a source connection, nothing is sent and the reason says why.
    const { product, ...bare } = record;
    await form('set_route', { sample: JSON.stringify({ ...bare, Code: { Value: '55550002' } }) });
    s = await post('/api/create-one', { from: 'sample' });
    assert.equal(s.created.outcome, 'none');
    assert.match(s.created.tried[0].reason, /looks up "product"/);
    assert.equal(sys.state.put['55550002'], undefined);
  } finally { await new Promise((r) => app.server.close(r)); await sys.close(); }
});
