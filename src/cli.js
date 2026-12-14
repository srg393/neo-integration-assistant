#!/usr/bin/env node
'use strict';
/**
 * Usage:
 *   node src/cli.js check flow.json            check the flow without calling anything
 *   node src/cli.js run flow.json --dry-run    read and transform, but do not send
 *   node src/cli.js run flow.json              read, transform and send
 * Options: --id <JMESPath> to name records in the report, --out <file> to save the full result as JSON.
 */
const fs = require('node:fs');
const { runFlow, validateFlow } = require('./flow');

function arg(name) { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; }

async function main() {
  const [cmd, file] = process.argv.slice(2);
  if (!cmd || !file) { console.log('Usage: node src/cli.js <check|run> flow.json [--dry-run] [--id <path>] [--out result.json]'); process.exit(2); }
  const flow = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (cmd === 'check') {
    const p = validateFlow(flow);
    console.log(p.length ? p.map((x) => '- ' + x).join('\n') : 'The flow looks complete.');
    process.exit(p.some((x) => !x.startsWith('No "send"')) ? 1 : 0);
  }
  const res = await runFlow(flow, { dryRun: process.argv.includes('--dry-run'), idPath: arg('--id') });
  if (res.problems) { console.log('The flow cannot run:\n' + res.problems.map((x) => '- ' + x).join('\n')); process.exit(1); }
  const s = res.summary;
  console.log(`${res.flow || 'Flow'}${res.dryRun ? ' (dry run, nothing sent)' : ''}: ${s.pages} page(s), ${s.records} record(s) in ${res.ms} ms`);
  console.log(`  ${res.dryRun ? 'ready to send' : 'sent'}: ${res.dryRun ? s.ready : s.sent}   failed: ${s.failed}   skipped: ${s.skipped}   filtered: ${s.filtered}`);
  for (const w of res.warnings) console.log('  note: ' + w);
  if (res.incomingError) console.log(`  reading the source failed: ${res.incomingError.message}`);
  for (const r of res.results.filter((x) => x.outcome === 'failed' || x.outcome === 'skipped')) {
    console.log(`  ${r.outcome} ${r.record}: ${r.error ? `${r.error.step}: ${r.error.message}` : r.reason}`);
    if (r.error && r.error.details && r.error.details.body) console.log('    answer: ' + JSON.stringify(r.error.details.body).slice(0, 300));
  }
  const out = arg('--out');
  if (out) { fs.writeFileSync(out, JSON.stringify(res, null, 2)); console.log(`  full result with every step: ${out}`); }
  process.exit(res.ok ? 0 : 1);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
