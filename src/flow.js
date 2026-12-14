'use strict';
/**
 * Flow runner.
 *
 * A flow is plain JSON:
 * {
 *   "name": "PIM items to webshop",
 *   "connectors": { "pim": { ...HttpConnector config }, "shop": { ... } },
 *   "incoming": {
 *     "connector": "pim",
 *     "request": { "method": "GET", "path": "/items", "query": { ... } },
 *     "paging": { "type": "cursor", "param": "cursor", "cursorPath": "meta.cursor", "hasMorePath": "meta.hasNext" },
 *     "itemsPath": "Items",        // optional: one record per item; without it one record per page
 *     "maxPages": 20,
 *     "maxRecords": 50             // optional: stop after this many records (handy for a first test)
 *   },
 *   "transformers": [ ...blocks, ending with a "send" block ]
 * }
 *
 * runFlow(flow, { dryRun: true }) runs everything except "send": it shows what
 * would be sent. The result lists every record with its outcome and, per step,
 * the record before and after.
 */
const { HttpConnector } = require('./http');
const { paginate } = require('./paging');
const { runChain } = require('./transformers');

function validateFlow(flow) {
  const problems = [];
  if (!flow || typeof flow !== 'object') return ['The flow must be a JSON object.'];
  const names = Object.keys(flow.connectors || {});
  if (!names.length) problems.push('Add at least one connector under "connectors".');
  for (const [n, c] of Object.entries(flow.connectors || {})) if (!c.baseUrl) problems.push(`Connector "${n}" needs a baseUrl.`);
  if (!flow.incoming) problems.push('Add an "incoming" section that says where the records come from.');
  else if (!names.includes(flow.incoming.connector)) problems.push(`incoming.connector "${flow.incoming.connector}" is not one of: ${names.join(', ')}.`);
  const walk = (steps, where) => (steps || []).forEach((s, i) => {
    const at = `${where} step ${i + 1} (${s.label || s.type})`;
    if (['mergeLookup', 'send'].includes(s.type) && !names.includes(s.connector)) problems.push(`${at}: connector "${s.connector}" is not defined.`);
    if (s.type === 'mergeLookup' && !s.as) problems.push(`${at}: give the lookup an "as" name so its answer cannot overwrite the record.`);
    if (s.transformers) walk(s.transformers, at);
  });
  walk(flow.transformers, 'transformers');
  if (!JSON.stringify(flow.transformers || []).includes('"send"')) problems.push('No "send" step: nothing will be written to the target.');
  return problems;
}

async function runFlow(flow, opts = {}) {
  const problems = validateFlow(flow);
  const blocking = problems.filter((p) => !p.startsWith('No "send"'));
  if (blocking.length) return { ok: false, problems };

  const connectors = {};
  for (const [name, cfg] of Object.entries(flow.connectors)) connectors[name] = opts.connectors?.[name] || new HttpConnector({ name, ...cfg, fetch: opts.fetch });
  const connector = (name) => { const c = connectors[name]; if (!c) throw new Error(`Connector "${name}" is not defined`); return c; };

  const started = Date.now();
  const inc = flow.incoming;
  const summary = { pages: 0, records: 0, sent: 0, failed: 0, skipped: 0, filtered: 0, stoppedEarly: false };
  const results = [];
  let incomingError = null;

  try {
    for await (const page of paginate(connector(inc.connector), inc.request || {}, inc.paging || {}, { itemsPath: inc.itemsPath, maxPages: inc.maxPages ?? 100 })) {
      summary.pages++;
      if (page.stoppedEarly) summary.stoppedEarly = true;
      const records = inc.itemsPath ? page.items : [page.body];
      for (const rec of records) {
        if (inc.maxRecords && summary.records >= inc.maxRecords) { summary.stoppedEarly = true; break; }
        summary.records++;
        const trace = [];
        const r = await runChain(flow.transformers || [], rec, { connector, dryRun: Boolean(opts.dryRun), trace });
        const id = opts.idPath ? safeId(rec, opts.idPath) : summary.records;
        const outcome = r.error ? 'failed' : r.skipped ? 'skipped' : r.records.length ? (opts.dryRun ? 'ready' : 'sent') : 'filtered';
        if (outcome === 'failed') summary.failed++;
        else if (outcome === 'skipped') summary.skipped++;
        else if (outcome === 'filtered') summary.filtered++;
        else summary.sent += r.records.length;
        results.push({
          record: id, outcome,
          error: r.error ? { step: r.error.step, message: r.error.message, details: r.error.details } : undefined,
          reason: r.skipped, outputs: r.records, trace: opts.trace === false ? undefined : trace
        });
        if (opts.onRecord) opts.onRecord(results[results.length - 1]);
      }
      if (inc.maxRecords && summary.records >= inc.maxRecords) break;
    }
  } catch (e) {
    incomingError = { message: e.message, status: e.status, body: e.body };
  }

  if (opts.dryRun) { summary.ready = summary.sent; delete summary.sent; }
  return {
    ok: !incomingError && summary.failed === 0,
    flow: flow.name, dryRun: Boolean(opts.dryRun), ms: Date.now() - started,
    warnings: problems.filter((p) => !blocking.includes(p)).concat(summary.stoppedEarly ? ['The run stopped at maxPages or maxRecords, so not every record was read.'] : []),
    incomingError, summary, results,
    calls: Object.fromEntries(Object.entries(connectors).map(([n, c]) => [n, c.log]))
  };
}

function safeId(rec, path) { try { return require('jmespath').search(rec, path) ?? null; } catch { return null; } }

module.exports = { runFlow, validateFlow };
