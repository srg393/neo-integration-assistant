'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mock = require('./mock-server');
const { HttpConnector, HttpError, paginate, resolve, runFlow, runChain } = require('../src');

let srv;
test.before(async () => {
  srv = await mock.start();
  Object.assign(process.env, { PIM_API_KEY: 'demo-key', SHOP_CLIENT_ID: 'demo-client', SHOP_CLIENT_SECRET: 'demo-secret' });
});
test.after(() => srv.close());

function exampleFlow() {
  const f = JSON.parse(fs.readFileSync(path.join(__dirname, '../examples/pim-items-to-webshop.json'), 'utf8'));
  f.connectors.pim.baseUrl = srv.url + '/pim';
  f.connectors.shop.baseUrl = srv.url + '/shop';
  f.connectors.shop.auth.tokenUrl = srv.url + '/oauth/token';
  return f;
}
const shop = () => new HttpConnector({ name: 'shop', baseUrl: srv.url + '/shop', auth: { type: 'oauthClientCredentials', tokenUrl: srv.url + '/oauth/token', clientId: 'env:SHOP_CLIENT_ID', clientSecret: 'env:SHOP_CLIENT_SECRET' } });

// ---------- HTTP connector ----------
test('API key header sign-in, and a wrong key gives a readable HttpError', async () => {
  const ok = new HttpConnector({ name: 'pim', baseUrl: srv.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'env:PIM_API_KEY' } });
  const res = await ok.request({ path: '/feed/products/1', query: { filter: 'Code=110923' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.Products[0].Brand.Value, 'Brady');
  assert.equal(ok.log[0].headers.apikey, '***', 'the key never appears in the log');

  const bad = new HttpConnector({ name: 'pim', baseUrl: srv.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'wrong' }, retries: 0 });
  await assert.rejects(bad.request({ path: '/feed/products/1' }), (e) => e instanceof HttpError && e.status === 401 && /401/.test(e.message));
});

test('a missing environment variable is reported by name', async () => {
  const c = new HttpConnector({ baseUrl: srv.url, auth: { type: 'bearer', token: 'env:DOES_NOT_EXIST_123' } });
  await assert.rejects(c.request({ path: '/x' }), /DOES_NOT_EXIST_123 is not set/);
});

test('OAuth client credentials: one token request is reused across calls', async () => {
  const before = srv.state.tokenCalls;
  const c = shop();
  await c.request({ path: '/odata/Customers' });
  await c.request({ path: '/odata/Customers' });
  assert.equal(srv.state.tokenCalls - before, 1);
});

test('429 is retried and then succeeds; 400 is not retried and carries the answer body', async () => {
  const c = shop();
  const ok = await c.request({ method: 'PUT', path: '/product/93100428', body: { uom: 'PCE' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(c.log.map((l) => l.status).filter(Boolean).slice(-2), [429, 200]);
  await assert.rejects(c.request({ method: 'PUT', path: '/product/x', body: {} }), (e) => e.status === 400 && e.body.uom[0] === 'This field is required.');
});

test('base URL path is kept when the request path starts with a slash', async () => {
  const { buildUrl } = require('../src/http');
  assert.equal(buildUrl('https://h.example/api/origin/X', '/product/1'), 'https://h.example/api/origin/X/product/1');
  assert.equal(buildUrl('https://h.example/api', 'https://other.example/next?a=1'), 'https://other.example/next?a=1');
});

// ---------- paging ----------
test('paging: cursor, OData next link, page number with Link header', async () => {
  const pim = new HttpConnector({ baseUrl: srv.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'demo-key' } });
  const cursorPages = [];
  for await (const p of paginate(pim, { path: '/feed/items/2', query: { filter: 'ItemSetCode=NDK' } }, { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' }, { itemsPath: 'Items' })) cursorPages.push(p.items.length);
  assert.deepEqual(cursorPages, [2, 1]);

  const odata = [];
  for await (const p of paginate(shop(), { path: '/odata/Customers' }, { type: 'nextLink', path: '"@odata.nextLink"' }, { itemsPath: 'value' })) odata.push(p.items.length);
  assert.deepEqual(odata, [3, 2]);

  const link = [];
  for await (const p of paginate(shop(), { path: '/customers', query: { per_page: 2 } }, { type: 'linkHeader' }, { itemsPath: '@' })) link.push(p.items.length);
  assert.deepEqual(link, [2, 2, 1]);

  const byNumber = [];
  for await (const p of paginate(shop(), { path: '/customers' }, { type: 'page', param: 'page', sizeParam: 'per_page', size: 2, totalPagesHeader: 'X-WP-TotalPages' }, { itemsPath: '@' })) byNumber.push(p.items.length);
  assert.deepEqual(byNumber, [2, 2, 1]);
});

test('paging: maxPages stops the run and says so', async () => {
  const pages = [];
  for await (const p of paginate(shop(), { path: '/customers', query: { per_page: 1 } }, { type: 'linkHeader' }, { itemsPath: '@', maxPages: 2 })) pages.push(p);
  assert.equal(pages.length, 2);
  assert.equal(pages[1].stoppedEarly, true);
});

// ---------- placeholders ----------
test('placeholders: types kept, text joined, nested braces, missing path explained', () => {
  const d = { Code: { Value: '1' }, n: 5, flag: false, list: [{ a: 1 }, { a: 2 }] };
  assert.equal(resolve('&{n}', d), 5);
  assert.equal(resolve('&{flag}', d), false);
  assert.equal(resolve('X-&{Code.Value}-&{n}', d), 'X-1-5');
  assert.deepEqual(resolve('&{ {code: Code.Value, count: length(list)} }', d), { code: '1', count: 2 });
  assert.deepEqual(resolve('&{list[?a == `2`]}', d), [{ a: 2 }]);
  assert.equal(resolve("&{Missing.Value || ''}", d), '');
  assert.throws(() => resolve('&{Missing.Value}', d), /found nothing in the data/);
  assert.throws(() => resolve('&{Items.0}', d), /not valid JMESPath/);
});

// ---------- blocks ----------
test('blocks: getBranches, forEach, filter, script and the "as" rule for lookups', async () => {
  const data = { Items: [{ c: 'a' }, { c: 'b' }], meta: { cursor: 'x' }, Payload: { key: 'k' } };
  let r = await runChain([{ type: 'getBranches', path: 'Items.*' }], data);
  assert.deepEqual(r.records, [{ c: 'a' }, { c: 'b' }]);
  r = await runChain([{ type: 'getBranches', path: 'Payload' }], data);
  assert.deepEqual(r.records, [{ key: 'k' }]);

  r = await runChain([{ type: 'forEach', path: 'Items', transformers: [{ type: 'setValues', values: { 'Payload.key': '&{c}' } }, { type: 'filter', condition: "c != 'b'" }] }], data);
  assert.deepEqual(r.records[0].Items, [{ c: 'a', Payload: { key: 'a' } }]);

  r = await runChain([{ type: 'filter', condition: 'nope', onFalse: 'fail', message: 'needs nope' }], data);
  assert.match(r.error.message, /needs nope/);

  r = await runChain([{ type: 'script', code: 'return data.Items.length * 10;', destination: 'n' }], data);
  assert.equal(r.records[0].n, 20);
  r = await runChain([{ type: 'script', code: 'while (true) {}', timeoutMs: 50, destination: 'x' }], data);
  assert.match(r.error.message, /Script failed/);

  r = await runChain([{ type: 'mergeLookup', connector: 'pim', request: { path: '/x' } }], data, { connector: () => null });
  assert.match(r.error.message, /needs "as"/);
});

// ---------- whole flow ----------
test('dry run: reads and transforms everything, sends nothing', async () => {
  const before = Object.keys(srv.state.put).length;
  const res = await runFlow(exampleFlow(), { dryRun: true, idPath: 'Code.Value' });
  assert.equal(res.summary.records, 3);
  assert.equal(res.summary.ready, 3);
  assert.equal(Object.keys(srv.state.put).length, before, 'nothing was written');
  const first = res.results[0].outputs[0];
  assert.equal(first._response.dryRun, true);
  assert.equal(first._response.path, '/product/87110923');
  assert.deepEqual(first.Payload.translations, [{ lang: 'en', value: 'Wire marker sleeve (example)' }, { lang: 'nl', value: 'Draadmarkering (voorbeeld)' }]);
  assert.ok(res.results[0].trace.length >= 5, 'every step is in the trace');
});

test('real run: two products sent (one after a 429), one fails with the shop\'s own message', async () => {
  srv.state.failedOnce.clear();
  const res = await runFlow(exampleFlow(), { idPath: 'Code.Value' });
  assert.equal(res.summary.pages, 2);
  assert.equal(res.summary.sent, 2);
  assert.equal(res.summary.failed, 1);
  const failed = res.results.find((r) => r.outcome === 'failed');
  assert.equal(failed.record, '30720140');
  assert.equal(failed.error.step, 'Send to the webshop');
  assert.deepEqual(failed.error.details.body, { uom: ['This field is required.'] });
  assert.equal(srv.state.put['87110923'].brand, 'Brady');
  assert.deepEqual(srv.state.put['93100428'].translations, [{ lang: 'en', value: 'Lockout hasp (example)' }], 'empty language left out');
  const logged = JSON.stringify(res.calls);
  assert.ok(!logged.includes('demo-key') && !logged.includes('tok-'), 'no secrets in the call log');
});

test('flow check catches a lookup without "as" and an unknown connector', async () => {
  const f = exampleFlow();
  delete f.transformers[0].as;
  f.transformers[5].connector = 'webshop';
  const res = await runFlow(f);
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => /give the lookup an "as" name/.test(p)));
  assert.ok(res.problems.some((p) => /"webshop" is not defined/.test(p)));
});
