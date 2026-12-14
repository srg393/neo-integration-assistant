'use strict';
/**
 * Transformer blocks. Each block takes one record (an "entity") and returns
 * a list of records: usually one, none when it filters the record out, and
 * several when it splits a list.
 *
 *   setValues     { type: 'setValues', values: { 'Payload.key': '&{Code.Value}', 'Payload.active': true } }
 *   getBranches   { type: 'getBranches', path: 'Items.*' }            one record per item; 'Payload' keeps only that part
 *   forEach       { type: 'forEach', path: 'Items', transformers: [...] }   changes every item inside the record
 *   mergeLookup   { type: 'mergeLookup', connector: 'pim', request: {...}, as: 'product' }   call an API, keep the answer under "as"
 *   filter        { type: 'filter', condition: "ItemSetCode.Value == 'NDK'", onFalse: 'skip' | 'fail' }
 *   script        { type: 'script', code: 'return data.Items.length', destination: 'count' }
 *   send          { type: 'send', connector: 'shop', request: { method: 'PUT', path: '/product/&{Payload.key}', body: '&{Payload}' } }
 *   when          { type: 'when', condition: '...', transformers: [...] }   run blocks only when the condition holds
 *
 * Every block can carry a label (shown in the trace) and "enabled: false".
 */
const vm = require('node:vm');
const jmespath = require('jmespath');
const { resolve, evaluate } = require('./placeholders');

class SkipRecord extends Error { constructor(reason) { super(reason); this.name = 'SkipRecord'; } }
class StepError extends Error { constructor(message, details) { super(message); this.name = 'StepError'; this.details = details; } }

// ---- path helpers (dotted paths for writing) ----
function splitPath(path) { return String(path).split('.').filter(Boolean); }
function getPath(obj, path) { return splitPath(path).reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setPath(obj, path, value) {
  const parts = splitPath(path);
  if (!parts.length) return value;
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
  return obj;
}
/** Alumio-style pattern to JMESPath: Items.* -> Items[], Products.*.Features.* -> Products[].Features[] */
function patternToJmes(path) { return String(path).trim().replace(/\.\*(?=\.|$)/g, '[]').replace(/^\*(?=\.|$)/, '[]'); }
function truthy(v) { return !(v === null || v === undefined || v === false || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)); }
function condition(expr, data) {
  try { return truthy(jmespath.search(data, expr)); }
  catch (e) { throw new StepError(`Condition "${expr}" is not valid JMESPath: ${e.message}`); }
}

// ---- blocks ----
const blocks = {
  async setValues(step, data) {
    if (!step.values || typeof step.values !== 'object') throw new StepError('setValues needs "values"');
    const out = structuredClone(data);
    for (const [path, template] of Object.entries(step.values)) {
      setPath(out, path, resolve(template, out, { strict: step.strict !== false }));
    }
    return [out];
  },

  async getBranches(step, data) {
    if (!step.path) throw new StepError('getBranches needs "path"');
    let v;
    try { v = jmespath.search(data, patternToJmes(step.path)); }
    catch (e) { throw new StepError(`Path "${step.path}" is not valid: ${e.message}`); }
    const many = /\*/.test(step.path);
    const list = many ? (Array.isArray(v) ? v : v == null ? [] : [v]) : (v == null ? [] : [v]);
    return list.filter((x) => x !== null && x !== undefined).map((x) => structuredClone(x));
  },

  async forEach(step, data, ctx) {
    if (!step.path) throw new StepError('forEach needs "path"');
    const path = String(step.path).replace(/\.\*$/, '');
    const out = structuredClone(data);
    const list = getPath(out, path);
    if (list == null && step.allowMissing) return [out];
    if (!Array.isArray(list)) throw new StepError(`forEach: "${path}" is not a list`);
    const result = [];
    for (let i = 0; i < list.length; i++) {
      const sub = await runChain(step.transformers || [], list[i], { ...ctx, trace: null, prefix: `${ctx.prefix || ''}${step.label || 'forEach'}[${i}] > ` });
      if (sub.error) throw sub.error;
      result.push(...sub.records);
    }
    setPath(out, path, result);
    return [out];
  },

  async mergeLookup(step, data, ctx) {
    if (!step.as) throw new StepError('mergeLookup needs "as": the key the answer is stored under. Without it the answer could overwrite the record\'s own fields.');
    const conn = ctx.connector(step.connector);
    const req = resolve(step.request || {}, data);
    let res;
    try { res = await conn.request(req); }
    catch (e) {
      if (step.onError === 'empty') res = { body: null };
      else throw new StepError(`Lookup failed: ${e.message}`, { status: e.status, body: e.body });
    }
    const value = step.pick ? jmespath.search(res.body, step.pick) : res.body;
    const out = structuredClone(data);
    setPath(out, step.as, value);
    return [out];
  },

  async filter(step, data) {
    if (!step.condition) throw new StepError('filter needs "condition"');
    if (condition(step.condition, data)) return [data];
    const msg = step.message || `Condition not met: ${step.condition}`;
    if (step.onFalse === 'fail') throw new StepError(msg);
    if (step.onFalse === 'skip') throw new SkipRecord(msg);
    return []; // drop quietly, counted as filtered
  },

  async when(step, data, ctx) {
    if (!condition(step.condition, data)) return [data];
    const sub = await runChain(step.transformers || [], data, { ...ctx, trace: null });
    if (sub.error) throw sub.error;
    return sub.records;
  },

  async script(step, data) {
    if (typeof step.code !== 'string') throw new StepError('script needs "code"');
    const input = step.source ? resolve(step.source, data) : data;
    const sandbox = { data: structuredClone(input), result: undefined };
    try {
      vm.runInNewContext(`result = (function (data) {\n${step.code}\n})(data);`, sandbox, { timeout: step.timeoutMs || 1000 });
    } catch (e) { throw new StepError(`Script failed: ${e.message}`); }
    const value = sandbox.result === undefined ? null : JSON.parse(JSON.stringify(sandbox.result));
    if (!step.destination) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new StepError('script without "destination" must return an object (the new record)');
      return [value];
    }
    const out = structuredClone(data);
    setPath(out, step.destination, value);
    return [out];
  },

  async send(step, data, ctx) {
    const req = resolve(step.request || {}, data);
    const as = step.as || '_response';
    if (ctx.dryRun) {
      const out = structuredClone(data);
      setPath(out, as, { dryRun: true, method: (req.method || 'GET').toUpperCase(), path: req.path, body: req.body });
      return [out];
    }
    const conn = ctx.connector(step.connector);
    try {
      const res = await conn.request(req);
      const out = structuredClone(data);
      setPath(out, as, { status: res.status, body: res.body });
      return [out];
    } catch (e) {
      throw new StepError(`Send failed: ${e.message}`, { status: e.status, body: e.body });
    }
  }
};

const MAX_SNAPSHOT = 4000;
function snapshot(v) {
  const s = JSON.stringify(v);
  if (s === undefined) return null;
  return s.length <= MAX_SNAPSHOT ? JSON.parse(s) : { truncated: true, preview: s.slice(0, MAX_SNAPSHOT) };
}

/**
 * Run a chain of blocks on one record. Returns { records, error, skipped }.
 * When ctx.trace is a list, one entry per step is added: input, output, status, time.
 */
async function runChain(steps, record, ctx = {}) {
  let records = [record];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.enabled === false) continue;
    const fn = blocks[step.type];
    const label = `${ctx.prefix || ''}${step.label || step.type}`;
    if (!fn) return { records: [], error: new StepError(`Unknown block type "${step.type}" in step ${i + 1}`) };
    const next = [];
    for (const r of records) {
      const t0 = Date.now();
      const entry = ctx.trace ? { step: label, type: step.type, input: snapshot(r) } : null;
      try {
        const out = await fn(step, r, ctx);
        next.push(...out);
        if (entry) { entry.status = out.length ? 'ok' : 'filtered'; entry.output = out.length === 1 ? snapshot(out[0]) : out.map(snapshot); entry.ms = Date.now() - t0; ctx.trace.push(entry); }
      } catch (e) {
        if (entry) { entry.status = e instanceof SkipRecord ? 'skipped' : 'failed'; entry.error = e.message; if (e.details) entry.details = e.details; entry.ms = Date.now() - t0; ctx.trace.push(entry); }
        if (e instanceof SkipRecord) return { records: [], skipped: e.message };
        const err = e instanceof StepError ? e : new StepError(e.message);
        err.step = err.step || label;
        return { records: [], error: err };
      }
    }
    records = next;
    if (!records.length) break;
  }
  return { records };
}

module.exports = { blocks, runChain, patternToJmes, getPath, setPath, SkipRecord, StepError, evaluate };
