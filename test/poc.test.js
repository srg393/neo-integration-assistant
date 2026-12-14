'use strict';
/**
 * End-to-end test of the POC dashboard server with a scripted "bot" in
 * place of Claude: the scripted replies call the same tools Claude would.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-server');
const { createServer } = require('../src/poc/server');
const { looksLikeSecret } = require('../src/poc/agent');
const { clearSecrets } = require('../src/http');

let sys, app, base, script, seen;
let id = 0;
const call = (name, input) => ({ type: 'tool_use', id: 'tu_' + (++id), name, input });
const say = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
const use = (...calls) => ({ content: calls, stop_reason: 'tool_use' });

function scriptedBrain() {
  return async ({ messages }) => {
    seen.push(JSON.stringify(messages));
    const next = script.shift();
    if (!next) return say('(script finished)');
    return typeof next === 'function' ? next(messages) : next;
  };
}
async function post(p, body) {
  const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
function lastToolResults(messages) {
  const last = messages[messages.length - 1];
  return Array.isArray(last.content) ? last.content.map((c) => JSON.parse(c.content)) : [];
}

test.before(async () => {
  clearSecrets();
  sys = await mock.start();
  seen = [];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poc-')), 'project.json');
  app = createServer({ projectFile: file, brain: scriptedBrain() });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
test.after(async () => { await new Promise((r) => app.server.close(r)); await sys.close(); });

test('secret guard: keys pasted in the chat never reach the bot', async () => {
  for (const s of ['my token: shpat_abcdefghijklmnop1234', 'password=Hunter2Hunter2', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'])
    assert.equal(looksLikeSecret(s), true, s);
  for (const s of ['Send products from Akeneo to Shopware', 'The base URL is https://shop.example.com/api', 'Use Code.Value as the key'])
    assert.equal(looksLikeSecret(s), false, s);
  const before = seen.length;
  const r = await post('/api/chat', { message: 'the api key = demo-key-1234567' });
  assert.equal(seen.length, before, 'the bot was not called');
  assert.match(r.body.chat.at(-1).text, /secure input/);
});

test('full POC: secrets, connectors, sample, mapping, dry run, approved send, happy flow', async () => {
  // Turn 1: the bot asks for secrets and saves both connectors.
  script = [
    use(call('list_templates', {})),
    use(
      call('request_secret', { name: 'PIM_API_KEY', label: 'PIM API key' }),
      call('set_connector', { role: 'source', system: 'Mock PIM', baseUrl: sys.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:PIM_API_KEY' } }),
      call('request_secret', { name: 'SHOP_CLIENT_ID', label: 'Webshop client id' }),
      call('request_secret', { name: 'SHOP_CLIENT_SECRET', label: 'Webshop client secret' }),
      call('set_connector', { role: 'target', system: 'Mock webshop', baseUrl: sys.url + '/shop', auth: { type: 'oauthClientCredentials', tokenUrl: sys.url + '/oauth/token', clientId: 'secret:SHOP_CLIENT_ID', clientSecret: 'secret:SHOP_CLIENT_SECRET' } })
    ),
    say('Please enter the three secrets in the boxes below.')
  ];
  let r = await post('/api/chat', { message: 'I want to send products from our PIM to the webshop' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.pendingSecrets.map((p) => p.name), ['PIM_API_KEY', 'SHOP_CLIENT_ID', 'SHOP_CLIENT_SECRET']);
  assert.deepEqual(r.body.missingSecrets.source, ['PIM_API_KEY']);

  // A raw secret in a connector is refused.
  const { runTool } = require('../src/poc/tools');
  const bad = await runTool(app.project, 'set_connector', { role: 'source', baseUrl: sys.url, auth: { type: 'bearer', token: 'abc123' } });
  assert.match(bad.error, /must be a secret reference/);

  // The developer enters the secrets in the secure inputs.
  for (const [name, value] of [['PIM_API_KEY', 'demo-key'], ['SHOP_CLIENT_ID', 'demo-client'], ['SHOP_CLIENT_SECRET', 'demo-secret']]) {
    r = await post('/api/secret', { name, value });
    assert.equal(r.status, 200);
  }
  assert.equal(r.body.pendingSecrets.length, 0);
  assert.ok(!JSON.stringify(r.body).includes('demo-secret'), 'no secret value in the dashboard state');

  // Turn 2: tests, list call and sample.
  script = [
    use(call('test_connection', { role: 'source', path: '/feed/products/1', query: { filter: 'Code=110923' } }), call('test_connection', { role: 'target', path: '/odata/Customers' })),
    (m) => { const [a, b] = lastToolResults(m); assert.equal(a.status, 200); assert.equal(b.status, 200); return use(call('set_incoming', { request: { path: '/feed/items/2', query: { filter: 'ItemSetCode=NDK' } }, paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' }, itemsPath: 'Items', recordId: 'Code.Value' }), call('fetch_sample', { count: 2 })); },
    (m) => { const res = lastToolResults(m)[1]; assert.equal(res.records, 2); assert.ok(res.fields.some((f) => f.startsWith('Code.Value'))); return say('Both systems answer. Here is the proposed mapping...'); }
  ];
  r = await post('/api/chat', { message: 'Done, all three are entered.' });
  assert.deepEqual(r.body.steps.slice(0, 3).map((s) => s.done), [true, true, true]);

  // Turn 3: mapping and dry run.
  const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '../examples/pim-items-to-webshop.json'), 'utf8'));
  const chain = JSON.parse(JSON.stringify(flow.transformers).replace(/"pim"/g, '"source"').replace(/"shop"/g, '"target"'));
  script = [
    use(call('set_transformers', { transformers: chain })),
    (m) => { assert.deepEqual(lastToolResults(m)[0].problems, []); return use(call('dry_run', { records: 3 })); },
    (m) => { const d = lastToolResults(m)[0]; assert.equal(d.summary.ready, 3); return say('The dry run is clean for 3 products.'); }
  ];
  r = await post('/api/chat', { message: 'Looks good, use it.' });
  assert.equal(r.body.lastDryRun.summary.ready, 3);
  assert.equal(Object.keys(sys.state.put).length, 0, 'nothing sent during the dry run');
  assert.ok(r.body.lastDryRun.results[0].trace.length >= 5);

  // Turn 4: the bot asks for approval; it cannot send by itself.
  script = [use(call('request_send_approval', { records: 1, note: 'Sends item 87110923' })), say('Click Approve to send one product.')];
  r = await post('/api/chat', { message: 'Send one.' });
  assert.equal(r.body.pendingApproval.records, 1);
  assert.equal(Object.keys(sys.state.put).length, 0);

  // The developer approves in the dashboard.
  r = await post('/api/approve', { approve: true });
  assert.equal(r.body.lastSend.summary.sent, 1);
  assert.equal(sys.state.put['87110923'].brand, 'Brady');
  assert.ok(r.body.steps.every((s) => s.done), 'all POC steps done');

  // Happy flow on more products: one fails with the shop's own message.
  sys.state.failedOnce.clear();
  r = await post('/api/happy', { records: 10 });
  assert.equal(r.body.lastHappy.summary.sent, 2);
  assert.equal(r.body.lastHappy.summary.failed, 1);
  assert.deepEqual(r.body.lastHappy.results.find((x) => x.outcome === 'failed').error.details.body, { uom: ['This field is required.'] });

  // Exported flow has no secret values.
  const exported = await (await fetch(base + '/api/flow')).text();
  assert.ok(exported.includes('secret:PIM_API_KEY') && !exported.includes('demo-key'));

  // Nothing the bot saw contained a secret value.
  const all = seen.join('\n');
  for (const v of ['demo-key', 'demo-client', 'demo-secret', 'tok-']) assert.ok(!all.includes(v), `bot never saw ${v}`);
});

test('thoughts on the mapping: Claude corrects the rows with update_mapping', async () => {
  script = [
    use(call('update_mapping', { changes: [{ target: 'oem', source: 'product.Products[0].Type.Value' }] })),
    (m) => { assert.equal(lastToolResults(m)[0].saved, true); return say('I mapped oem to the manufacturer type number.'); }
  ];
  const r = await post('/api/mapping/refine', { thoughts: 'oem should be the manufacturer type number, not the product code' });
  assert.equal(r.status, 200);
  assert.equal(r.body.plan.mapping.find((m) => m.target === 'oem').source, 'product.Products[0].Type.Value');
  assert.equal(r.body.plan.mapping.find((m) => m.target === 'oem').preview, 'EXAMPLE-TYPE-01');
  assert.match(r.body.chat.at(-1).text, /type number/);
  assert.equal((await post('/api/mapping/refine', { thoughts: ' ' })).status, 400);
});

test('cross-origin POSTs are refused', async () => {
  const r = await fetch(base + '/api/reset', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('browser assistant mode: tools run from the page without an API key; chat is off; secrets and send stay manual', async () => {
  clearSecrets();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poc-b-')), 'project.json');
  const b = createServer({ projectFile: file, mode: 'browser' });
  await new Promise((r) => b.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${b.server.address().port}`;
  const p = async (pth, body) => (await fetch(url + pth, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const tool = async (name, input) => (await p('/api/tool', { name, input })).toolResult;
  try {
    const tools = await (await fetch(url + '/api/tools')).json();
    assert.equal(tools.mode, 'browser');
    assert.ok(tools.tools.some((t) => t.name === 'set_transformers'));
    assert.match((await p('/api/chat', { message: 'hello' })).error, /Claude in Chrome/);
    assert.match((await p('/api/mapping/refine', { thoughts: 'use the Dutch name' })).error, /ANTHROPIC_API_KEY/);

    await tool('request_secret', { name: 'PIM_API_KEY', label: 'PIM API key' });
    await tool('set_connector', { role: 'source', system: 'Mock PIM', baseUrl: sys.url + '/pim', auth: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:PIM_API_KEY' } });
    await tool('set_connector', { role: 'target', system: 'Mock webshop', baseUrl: sys.url + '/shop', auth: { type: 'oauthClientCredentials', tokenUrl: sys.url + '/oauth/token', clientId: 'secret:SHOP_CLIENT_ID', clientSecret: 'secret:SHOP_CLIENT_SECRET' } });
    const early = await tool('test_connection', { role: 'source', path: '/feed/products/1' });
    assert.match(early.error, /PIM_API_KEY has not been entered/);

    for (const [name, value] of [['PIM_API_KEY', 'demo-key'], ['SHOP_CLIENT_ID', 'demo-client'], ['SHOP_CLIENT_SECRET', 'demo-secret']]) await p('/api/secret', { name, value });
    assert.equal((await tool('test_connection', { role: 'source', path: '/feed/products/1', query: { filter: 'Code=110923' } })).status, 200);
    assert.equal((await tool('test_connection', { role: 'target', path: '/odata/Customers' })).status, 200);
    await tool('set_incoming', { request: { path: '/feed/items/2', query: { filter: 'ItemSetCode=NDK' } }, paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' }, itemsPath: 'Items', recordId: 'Code.Value' });
    assert.equal((await tool('fetch_sample', { count: 1 })).records, 1);
    const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '../examples/pim-items-to-webshop.json'), 'utf8'));
    const chain = JSON.parse(JSON.stringify(flow.transformers).replace(/"pim"/g, '"source"').replace(/"shop"/g, '"target"'));
    assert.deepEqual((await tool('set_transformers', { transformers: chain })).problems, []);
    const before = Object.keys(sys.state.put).length;
    assert.equal((await tool('dry_run', { records: 2 })).summary.ready, 2);
    await tool('request_send_approval', { records: 1 });
    assert.equal(Object.keys(sys.state.put).length, before, 'no tool can send; only the Approve button does');
    assert.equal((await p('/api/tool', { name: 'approve_send', input: {} })).error, 'Unknown tool approve_send');

    const st = await p('/api/note', { text: 'Dry run is clean. Please click Approve.' });
    assert.equal(st.chat.at(-1).text, 'Dry run is clean. Please click Approve.');
    assert.ok(st.chat.some((m) => m.role === 'tool' && /set_transformers done/.test(m.text)));
    assert.ok(!JSON.stringify(st).includes('demo-secret') && !JSON.stringify(st).includes('demo-key'));
  } finally { await new Promise((r) => b.server.close(r)); }
});
