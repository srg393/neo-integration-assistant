'use strict';
/**
 * The connector library, the skills, setup from templates, the Alumio-style
 * configuration tools and the transformer tester, plus the engine additions
 * they need (page numbers in a body, a record-count stop, refresh-token sign-in).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-server');
const { Library } = require('../src/poc/library');
const { Project, isReadOnly, fillIns } = require('../src/poc/project');
const { runTool } = require('../src/poc/tools');
const { createServer } = require('../src/poc/server');
const { HttpConnector, setSecret, clearSecrets, hasSecret } = require('../src/http');
const { paginate } = require('../src/paging');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poc-lib-'));
let sys;
test.before(async () => { sys = await mock.start(); });
test.after(async () => { await sys.close(); });

test('library: 15 documented systems, any REST API and 3 local demos, each with docs and a usable setup template', () => {
  const lib = new Library(null);
  const all = lib.connectors();
  assert.equal(all.filter((c) => !c.demo && !c.generic).length, 15);
  assert.equal(all.filter((c) => c.generic).length, 1);
  assert.equal(all.filter((c) => c.demo).length, 3);
  for (const c of all) {
    assert.ok(c.docs.length > 200, `${c.id} has documentation`);
    assert.ok(c.setup && c.setup.connectionName && /^https?:\/\//.test(c.setup.baseUrl), `${c.id} has a connection template`);
    // Every secret reference in the template is listed, so the dashboard asks for it.
    const refs = JSON.stringify(c.setup.authentication).match(/secret:([A-Z0-9_]+)/g) || [];
    for (const r of refs) assert.ok(c.setup.secrets.some((s) => s.name === r.slice(7)), `${c.id} lists ${r}`);
    if (c.can.includes('source') && c.setup.incoming) assert.ok(isReadOnly(c.setup.incoming.request), `${c.id} list call only reads`);
  }
  // The assistant's background holds every connector and every skill.
  const k = lib.knowledgeText();
  for (const c of all) assert.ok(k.includes(c.name), `knowledge has ${c.name}`);
  for (const s of lib.skills()) assert.ok(k.includes(s.name), `knowledge has skill ${s.name}`);
  assert.ok(lib.skills().some((s) => s.group === 'alumio') && lib.skills().some((s) => s.group === 'project'));
});

test('library: team additions are saved to a file; built-in entries cannot be removed', () => {
  const file = path.join(tmp(), 'lib.json');
  const lib = new Library(file);
  const c = lib.addConnector({ name: 'Acme ERP', role: 'ERP', style: 'REST (JSON)', can: ['source'], docs: 'GET /items lists items.', entities: ['products'], setup: { baseUrl: 'https://acme.example/api', authentication: { type: 'bearer' } } });
  const s = lib.addSkill({ name: 'Prices from the ERP', text: 'The ERP owns all prices.' });
  const again = new Library(file);
  assert.equal(again.connector(c.id).name, 'Acme ERP');
  assert.equal(again.connector(c.id).setup.authentication.type, 'bearer');
  assert.ok(again.skills().some((x) => x.id === s.id));
  assert.throws(() => again.removeConnector('shopify'), /Only connectors added by the team/);
  again.removeConnector(c.id);
  assert.equal(new Library(file).connector(c.id), null);
});

test('route and template: Compano to CloudSuite leaves fill-ins; demo route is ready to test', async () => {
  clearSecrets();
  const p = new Project(path.join(tmp(), 'p.json'));
  assert.equal(p.state.route.source, 'compano');
  const out = p.applyTemplate({ role: 'both' });
  assert.deepEqual(out.connections.map((c) => c.name), ['CompanoConnect', 'CloudSuiteConnect']);
  assert.ok(out.fillIn.some((f) => f.includes('{compano-host}')) && out.fillIn.some((f) => f.includes('{layoutName}')));
  assert.deepEqual(out.secretsRequested, ['COMPANO_API_KEY', 'CLOUDSUITE_TOKEN']);
  await assert.rejects(p.testConnection('source', { path: '/x' }), /Fill in \{compano-host\}/);
  assert.ok(p.problems().some((x) => /still has \{compano-host\}/.test(x)));

  assert.throws(() => p.setRoute({ source: 'cloudsuite', target: 'compano' }), /cannot be used as a target/);
  p.setRoute({ source: 'demo-pim', target: 'demo-shop' });
  p.applyTemplate({ role: 'both' });
  for (const [k, v] of [['DEMO_PIM_KEY', 'demo-key'], ['DEMO_SHOP_CLIENT_ID', 'demo-client'], ['DEMO_SHOP_CLIENT_SECRET', 'demo-secret']]) setSecret(k, v);
  // The template points at port 4010; aim it at this test's mock instead.
  p.setConnector('source', { ...p.state.connectors.source, baseUrl: sys.url + '/pim' });
  p.setConnector('target', { ...p.state.connectors.target, baseUrl: sys.url + '/shop', auth: { ...p.state.connectors.target.auth, tokenUrl: sys.url + '/oauth/token' } });
  assert.equal((await p.testConnection('source', { path: '/feed/products/1', query: { filter: 'Code=110923' } })).status, 200);
  assert.equal((await p.testConnection('target', { path: '/odata/Customers' })).status, 200);
  assert.equal((await p.fetchSample(3)).records, 2);
  assert.equal(p.requiredFields().system, 'Demo webshop (local mock)');
});

test('reading only: tests, lookups and the incoming call cannot write; nothing can DELETE', () => {
  assert.equal(isReadOnly({ method: 'GET', path: '/x' }), true);
  assert.equal(isReadOnly({ method: 'POST', path: '/graphql.json', body: { query: '{ shop { name } }' } }), true);
  assert.equal(isReadOnly({ method: 'POST', path: '/graphql.json', body: { query: 'mutation { productDelete }' } }), false);
  assert.equal(isReadOnly({ method: 'POST', path: '/api/search/product', body: {} }), true);
  assert.equal(isReadOnly({ method: 'PUT', path: '/product/1' }), false);
  const p = new Project(null);
  assert.throws(() => p.setIncoming({ request: { method: 'POST', path: '/products', body: {} }, paging: { type: 'none' } }), /may only read/);
  assert.throws(() => p.setTransformers([{ type: 'mergeLookup', connector: 'target', request: { method: 'PUT', path: '/x' }, as: 'r' }]), /may only read/);
  assert.throws(() => p.setOutgoing({ request: { method: 'DELETE', path: '/product/1' } }), /DELETE/);
  assert.deepEqual(fillIns('https://{api-host}/api/origin/{ORIGIN}/product/&{Payload.key}'), ['{api-host}', '{ORIGIN}']);
});

test('route and outgoing: a trailing send becomes the outgoing; the tester shows what would be sent', async () => {
  clearSecrets();
  for (const [k, v] of [['PIM_API_KEY', 'demo-key'], ['SHOP_CLIENT_ID', 'demo-client'], ['SHOP_CLIENT_SECRET', 'demo-secret']]) setSecret(k, v);
  const p = new Project(path.join(tmp(), 'p.json'));
  p.setConnector('source', { name: 'PimConnect', baseUrl: sys.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:PIM_API_KEY' } });
  p.setConnector('target', { name: 'ShopConnect', baseUrl: sys.url + '/shop', auth: { type: 'oauthClientCredentials', tokenUrl: sys.url + '/oauth/token', clientId: 'secret:SHOP_CLIENT_ID', clientSecret: 'secret:SHOP_CLIENT_SECRET' } });
  p.setIncoming({ name: 'Items-fetch', request: { path: '/feed/items/2', query: { filter: 'ItemSetCode=NDK' } }, paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' }, itemsPath: 'Items', recordId: 'Code.Value',
    transformers: [{ type: 'filter', label: 'Sales items only', condition: "ItemSetCode.Value == 'NDK'" }] });
  await p.fetchSample(2);
  const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '../examples/pim-items-to-webshop.json'), 'utf8'));
  const chain = JSON.parse(JSON.stringify(flow.transformers).replace(/"pim"/g, '"source"').replace(/"shop"/g, '"target"'));
  const r = p.setTransformers(chain);
  assert.equal(r.steps, 5);
  assert.equal(p.state.outgoing.request.path, '/product/&{Payload.key}');
  assert.deepEqual(r.problems, []);
  // The exported flow runs the input transformers, the route and the send, in that order.
  const f = p.flow();
  assert.deepEqual(f.transformers.map((s) => s.type), ['filter', 'mergeLookup', 'filter', 'setValues', 'script', 'script', 'send']);
  assert.equal(f.incoming.transformers, undefined);

  const t = await p.testTransformers({ record: 0 });
  assert.equal(t.outcome, 'ready');
  assert.equal(t.wouldSend.method, 'PUT');
  assert.equal(t.wouldSend.body.brand, 'Brady');
  assert.equal(Object.keys(sys.state.put).length, 0, 'the tester sends nothing');
  // An unsaved chain can be tried without saving it.
  const t2 = await p.testTransformers({ transformers: [{ type: 'setValues', values: { 'Payload.key': '&{Code.Value}', 'Payload.name': '&{Missing.Value}' } }] });
  assert.equal(t2.outcome, 'failed');
  assert.match(t2.error.message, /Missing\.Value/);
  assert.equal(p.state.transformers.length, 5, 'the saved chain is unchanged');
});

test('server: forms work in chat mode and are logged; the assistant gets every connector doc in its background', async () => {
  clearSecrets();
  const seen = [];
  const brain = async ({ system }) => { seen.push(system); return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }; };
  const dir = tmp();
  const app = createServer({ projectFile: path.join(dir, 'project.json'), brain });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body) => (await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    let s = await post('/api/tool', { name: 'set_route', input: { source: 'shopify', target: 'woocommerce', skills: ['upsert', 'alumio-transformers'] }, origin: 'form' });
    assert.equal(s.route.source, 'shopify');
    s = await post('/api/tool', { name: 'apply_template', input: { role: 'source' }, origin: 'form' });
    assert.equal(s.connectors.source.name, 'ShopifyConnect');
    assert.equal(s.incoming.request.method, 'POST', 'Shopify reads with a GraphQL query');
    assert.match(s.chat.at(-1).text, /You set up ShopifyConnect/);
    s = await post('/api/tool', { name: 'request_secret', input: { name: 'X_TOKEN', label: 'x' }, origin: 'form' });
    assert.equal(s.error, 'This action is not available as a button', 'secret requests stay with the assistant');

    await post('/api/chat', { message: 'Build the mapping plan.' });
    const [stat, live] = seen.at(-1);
    assert.ok(stat.cache_control, 'the static part is cached');
    for (const c of app.library.connectors()) assert.ok(stat.text.includes(c.name), `background has ${c.name}`);
    assert.match(live.text, /Source: Shopify \[shopify\]\. Target: WooCommerce \[woocommerce\]/);
    assert.match(live.text, /Skills switched on \(apply these\): Create or update, Choosing transformers/);
    assert.match(live.text, /ShopifyConnect/);

    s = await post('/api/library/skill', { name: 'Prices from the ERP', text: 'The ERP owns all prices.' });
    assert.ok(s.library.skills.some((x) => x.name === 'Prices from the ERP'));
    assert.ok(s.route.skills.some((id) => id.startsWith('team-prices')), 'a new skill is switched on');
    assert.ok(fs.existsSync(path.join(dir, 'poc-library.json')));

    const plan = await (await fetch(url + '/api/tool', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'dry_run', input: {} }) })).json();
    assert.match(plan.toolError, /Set up both connections first/);
    const brief = await (await fetch(url + '/api/brief')).json();
    assert.match(brief.docs.source, /Shopify, GraphQL Admin API/);
    assert.match(brief.docs.target, /WooCommerce, REST API v3/);
  } finally { await new Promise((r) => app.server.close(r)); }
});

test('engine: page numbers in the body, a record-count stop, and a rotating refresh token', async () => {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      calls.push({ url: req.url, body: raw });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/token') {
        const form = new URLSearchParams(raw);
        return res.end(JSON.stringify({ access_token: 'at-' + form.get('refresh_token'), refresh_token: 'rt-2', expires_in: 600 }));
      }
      if (req.url === '/search') {
        const { page, limit } = JSON.parse(raw);
        const all = [1, 2, 3, 4, 5];
        return res.end(JSON.stringify({ data: all.slice((page - 1) * limit, page * limit) }));
      }
      if (req.url.startsWith('/products')) {
        // Like Adobe Commerce: a page past the end repeats the last page; total_count tells where to stop.
        const page = Number(new URL(req.url, 'http://x').searchParams.get('p'));
        return res.end(JSON.stringify({ items: page >= 2 ? [3, 4] : [1, 2], total_count: 4 }));
      }
      if (req.url === '/me') return res.end(JSON.stringify({ auth: req.headers.authorization }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const c = new HttpConnector({ baseUrl: base, auth: { type: 'none' } });
    const got = [];
    for await (const pg of paginate(c, { method: 'POST', path: '/search', body: {} }, { type: 'page', in: 'body', param: 'page', sizeParam: 'limit', size: 2 }, { itemsPath: 'data' })) got.push(...pg.items);
    assert.deepEqual(got, [1, 2, 3, 4, 5]);
    assert.deepEqual(JSON.parse(calls.find((x) => x.url === '/search').body), { limit: 2, page: 1 });

    const items = [];
    for await (const pg of paginate(c, { path: '/products' }, { type: 'page', param: 'p', sizeParam: 's', size: 2, totalCountPath: 'total_count' }, { itemsPath: 'items' })) items.push(...pg.items);
    assert.deepEqual(items, [1, 2, 3, 4], 'stops at total_count instead of repeating the last page');

    clearSecrets();
    for (const [k, v] of [['RT', 'rt-1'], ['CID', 'id'], ['CS', 'secret']]) setSecret(k, v);
    const r = new HttpConnector({ baseUrl: base, auth: { type: 'oauthRefreshToken', tokenUrl: base + '/token', clientId: 'secret:CID', clientSecret: 'secret:CS', refreshToken: 'secret:RT' } });
    assert.equal((await r.request({ path: '/me' })).body.auth, 'Bearer at-rt-1');
    assert.ok(hasSecret('RT'));
    const r2 = new HttpConnector({ baseUrl: base, auth: { type: 'oauthRefreshToken', tokenUrl: base + '/token', clientId: 'secret:CID', clientSecret: 'secret:CS', refreshToken: 'secret:RT' } });
    assert.equal((await r2.request({ path: '/me' })).body.auth, 'Bearer at-rt-2', 'the new refresh token was kept');
  } finally { server.close(); clearSecrets(); }
});

test('tools: every tool has a schema; the library tools answer', async () => {
  const p = new Project(null);
  const lib = await runTool(p, 'list_library', {});
  assert.equal(lib.connectors.length, 19);
  const docs = await runTool(p, 'get_connector_docs', { system: 'exact-online' });
  assert.match(docs.docs, /60 calls per minute/);
  assert.match((await runTool(p, 'get_connector_docs', { system: 'nope' })).error, /Unknown system/);
  const saved = await runTool(p, 'save_plan', { summary: 'S', mapping: [{ source: 'Code.Value', target: 'key', status: 'mapped', required: true }, { target: 'images' }] });
  assert.equal(saved.rows, 2);
  assert.equal(p.state.plan.mapping[1].status, 'gap');
  assert.match((await runTool(p, 'save_plan', { summary: '' })).error, /needs a summary/);
});
