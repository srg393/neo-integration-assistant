'use strict';
/**
 * One proof-of-concept project, laid out like an Alumio integration:
 *
 *   route      which systems, what moves, the client requirement, the skills (the Plan tab)
 *   plan       the functional answer and field mapping written by the assistant
 *   connectors two HTTP API connections, "source" and "target", each with a name
 *   incoming   the HTTP Subscriber: list call, paging, items, and its input transformers
 *   transformers  the route's transformer chain
 *   outgoing   the HTTP Publisher: the write call on the target
 *
 * Saved to a JSON file without any secret values.
 */
const fs = require('node:fs');
const { HttpConnector, isSecretRef, hasSecret, secretNames } = require('../http');
const { paginate } = require('../paging');
const { runFlow, validateFlow } = require('../flow');
const { runChain, getPath } = require('../transformers');
const { Library } = require('./library');
const automap = require('./automap');
const jmespath = require('jmespath');

const SECRET_FIELDS = ['value', 'token', 'password', 'clientSecret', 'clientId', 'username', 'refreshToken'];
const LITERAL_OK = ['username', 'clientId'];

function emptyState(library) {
  const ex = library.example();
  return {
    name: 'Product integration POC',
    route: {
      source: ex.route.source, target: ex.route.target, entity: ex.route.entity, platform: ex.route.platform,
      skills: library.skills().filter((s) => s.on).map((s) => s.id),
      requirement: ex.requirement, sample: ex.sample
    },
    plan: null,
    planConfirmed: null,
    connectors: { source: null, target: null },
    systems: { source: null, target: null },
    tests: { source: null, target: null },
    incoming: null,
    transformers: [],
    outgoing: null,
    samples: [],
    lastDryRun: null,
    lastSend: null,
    lastHappy: null,
    lastCreate: null,     // the last one-click run: what was sent and what the target answered
    pendingSecrets: [],
    pendingApproval: null,
    plans: {},            // mappings of other routes, kept for when the developer switches back
    sampleBySource: {}    // records the developer pasted, per source and record type
  };
}
const routeKey = (r) => `${r.source}>${r.target}>${r.entity}`;
const ONE = { products: 'product', customers: 'customer', orders: 'order', invoices: 'invoice', stock: 'stock record', prices: 'price' };
const sameRoute = (a, b) => Boolean(a && b && a.source === b.source && a.target === b.target && a.entity === b.entity);

function truncate(v, max = 3000) {
  const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1);
  if (s === undefined) return null;
  return s.length > max ? s.slice(0, max) + `\n... (${s.length - max} more characters)` : s;
}
const str = (v, max = 4000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const list = (v, max = 40) => (Array.isArray(v) ? v.slice(0, max) : []);

/** All leaf paths of a record, for the bot to map from: ["Code.Value", "product.Products[0].Brand.Value", ...] */
function fieldPaths(obj, prefix = '', out = [], depth = 0) {
  if (out.length > 200 || depth > 6) return out;
  if (Array.isArray(obj)) {
    if (obj.length) fieldPaths(obj[0], `${prefix}[0]`, out, depth + 1);
    else out.push(`${prefix} (empty list)`);
  } else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const key = /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : `"${k}"`;
      fieldPaths(v, prefix ? `${prefix}.${key}` : key, out, depth + 1);
    }
  } else out.push(`${prefix} = ${JSON.stringify(obj)?.slice(0, 60)}`);
  return out;
}

/** Fill-ins such as {api-host} that the developer still has to replace. &{...} placeholders do not count. */
function fillIns(s) { return [...new Set(String(s || '').match(/(?<!&)\{[A-Za-z][\w.-]*\}/g) || [])]; }

/**
 * A call that only reads: GET, a GraphQL query (not a mutation) or a search endpoint.
 * The assistant may only make these, and lookups and the incoming call must be these.
 */
function isReadOnly(req) {
  const method = String((req && req.method) || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return true;
  if (method !== 'POST') return false;
  const path = String(req.path || '');
  if (/\/search(\/|\?|$)/i.test(path)) return true;
  const q = req.body && typeof req.body === 'object' ? req.body.query : null;
  return /graphql/i.test(path) && typeof q === 'string' && !/^\s*mutation\b/i.test(q);
}

/** Lookups may only read and nothing may DELETE. Walks nested chains (forEach, when). */
function checkChain(chain, where = 'step') {
  (chain || []).forEach((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`${where} ${i + 1} is not an object`);
    const at = `${where} ${i + 1} (${s.label || s.type})`;
    const method = String((s.request && s.request.method) || 'GET').toUpperCase();
    if (method === 'DELETE') throw new Error(`${at}: DELETE calls are not allowed in a POC flow.`);
    if (s.type === 'mergeLookup' && !isReadOnly(s.request || {})) throw new Error(`${at}: a lookup may only read (GET, a GraphQL query or a search call).`);
    if (s.transformers) checkChain(s.transformers, `${at} > step`);
  });
}

/** Resolve "{baseUrl}" in a token URL at use time, so a later base URI change still applies. */
function resolveConnector(c) {
  if (!c) return c;
  const out = structuredClone(c);
  if (out.auth && typeof out.auth.tokenUrl === 'string') out.auth.tokenUrl = out.auth.tokenUrl.replace('{baseUrl}', String(out.baseUrl || '').replace(/\/$/, ''));
  return out;
}

class Project {
  constructor(file, { library } = {}) {
    this.file = file;
    this.library = library || new Library(null);
    this.state = emptyState(this.library);
    if (file && fs.existsSync(file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        const base = emptyState(this.library);
        this.state = { ...base, ...saved, route: { ...base.route, ...(saved.route || {}) }, plans: saved.plans || {}, sampleBySource: saved.sampleBySource || {} };
        this._splitSend();
      } catch { /* start fresh */ }
    }
    this.ensurePlan();
  }
  save() { if (this.file) fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2)); }
  reset() { this.state = emptyState(this.library); this.ensurePlan(); this.save(); }

  // ---------- the mapping: always there for the route, filled in from the library ----------

  /** The source record the mapping reads from: the Plan tab sample, else the library's example. */
  _record() { return automap.parseRecord(this.state.route.sample) || automap.exampleRecord(this.library, this.state.route.source, this.state.route.entity); }
  _example(id, entity) { const ex = automap.exampleRecord(this.library, id, entity); return ex ? JSON.stringify(ex, null, 2) : ''; }
  /** Whether the Plan tab sample is the developer's own record or still the library's example. */
  _recordFrom() { const t = this.state.route.sample; return !t || !t.trim() || t === this._example(this.state.route.source, this.state.route.entity) ? 'example' : 'sample'; }
  _ctx() { return { library: this.library, route: this.state.route }; }

  /**
   * Another record type: the connections stay, the list and write calls follow the record type, and the
   * samples, route steps and run results of the old record type go.
   */
  _switchCalls() {
    const r = this.state.route, src = this.state.connectors.source, tgt = this.state.connectors.target;
    const inc = src ? this.library.incomingFor(src.libraryId || r.source, r.entity) : null;
    const og = tgt ? this.library.outgoingFor(tgt.libraryId || r.target, r.entity) : null;
    this.state.incoming = null; this.state.outgoing = null;
    if (inc) this.setIncoming({ ...structuredClone(inc), entity: r.entity, description: `Reads ${r.entity} page by page.` });
    if (og) this.setOutgoing({ name: og.name, entity: r.entity, label: `Send to ${(this.library.connector(tgt.libraryId || r.target) || {}).name || 'the target'}`, request: structuredClone(og.request) });
    // The route steps belong to the old record type (a filter on orders would skip every stock record).
    this.state.samples = [];
    this.state.transformers = [];
    this.state.lastDryRun = null; this.state.lastSend = null; this.state.lastHappy = null; this.state.pendingApproval = null; this.state.lastCreate = null;
  }

  /** Load the mapping for the current route: the one kept from earlier, else the saved one from the library. */
  ensurePlan() {
    const r = this.state.route, p = this.state.plan;
    if (p && sameRoute(p.route, r)) return;
    if (p && p.route) {
      this.state.plans[routeKey(p.route)] = p;
      const keys = Object.keys(this.state.plans);
      if (keys.length > 20) delete this.state.plans[keys[0]];
    }
    const kept = this.state.plans[routeKey(r)];
    if (kept) { delete this.state.plans[routeKey(r)]; this.state.plan = kept; return; }
    this.state.plan = this._fresh();
  }
  _fresh(opts = {}) {
    const r = this.state.route;
    const plan = automap.autoMapFor(this.library, r, { record: opts.record || this._record(), recordFrom: opts.recordFrom || this._recordFrom(), language: opts.language });
    return { ...plan, route: { source: r.source, target: r.target, entity: r.entity, platform: r.platform }, at: new Date().toISOString() };
  }

  /**
   * Fill in the mapping again: from the Plan tab sample, the record read from the source or the
   * library's example. The developer's own changes stay unless keepEdits is false.
   */
  autoMap({ from = 'sample', keepEdits = true, language, keepConfirmed = false } = {}) {
    let record, recordFrom = from;
    if (from === 'read') {
      if (!this.state.samples.length) throw new Error('Read a sample from the source first (Integrate tab, Read sample).');
      record = this.state.samples[0];
      this.state.route.sample = JSON.stringify(record, null, 2);
    } else if (from === 'example') {
      record = automap.exampleRecord(this.library, this.state.route.source, this.state.route.entity);
      this.state.route.sample = this._example(this.state.route.source, this.state.route.entity);
    } else {
      record = automap.parseRecord(this.state.route.sample);
      if (this.state.route.sample && this.state.route.sample.trim() && !record) throw new Error('The sample record is not valid JSON. Fix it, or clear it to use the library\'s example.');
      recordFrom = record ? this._recordFrom() : 'example';
    }
    const old = this.state.plan;
    const plan = this._fresh({ record, recordFrom, language: language || (old && old.auto && old.auto.language) });
    const edits = keepEdits && old && sameRoute(old.route, this.state.route) ? old.mapping.filter((m) => m.edited) : [];
    if (edits.length) {
      plan.mapping = plan.mapping.filter((m) => !edits.some((e) => e.target === m.target)).concat(edits);
      automap.addPreviews(plan, record || this._record(), this._ctx());
    }
    this.state.plan = plan;
    if (!keepConfirmed) this.state.planConfirmed = null;
    this.save();
    return { mapped: plan.mapping.filter((m) => m.status === 'mapped').length, check: plan.mapping.filter((m) => m.status === 'decision').length, noSource: plan.mapping.filter((m) => m.status === 'gap').length, kept: edits.length, from: recordFrom, origin: plan.auto.origin };
  }

  /** The developer's (or the assistant's) changes to rows of the mapping. A confirmed mapping stays confirmed. */
  updateMapping({ changes, language } = {}) {
    const p = this.state.plan;
    if (!p || !sameRoute(p.route, this.state.route)) throw new Error('There is no mapping for this route yet.');
    if (!Array.isArray(changes) && !language) throw new Error('Send changes: a list such as [{"target": "name", "source": "title"}].');
    const record = this._record();
    p.mapping = automap.editRows(p, changes || [], { ...this._ctx(), record, language });
    if (language) p.auto = { ...(p.auto || {}), language };
    const lookups = ((this.library.schema(this.state.route.source, this.state.route.entity) || {}).read || {}).lookups || [];
    for (const l of lookups) {
      const used = p.mapping.some((m) => m.source && m.source.startsWith(l.as + '.') && m.status !== 'gap');
      const has = (p.lookups || []).some((x) => x.as === l.as);
      if (used && !has) p.lookups = (p.lookups || []).concat(structuredClone(l));
    }
    automap.addPreviews(p, record, this._ctx());
    p.edited = true;
    p.at = new Date().toISOString();
    this.save();
    return { saved: true, rows: p.mapping.length, noSource: p.mapping.filter((m) => m.status === 'gap').map((m) => m.target) };
  }

  /** Mapped source fields that the record read from the source does not have (lookups excluded). */
  mappingCheck() {
    const p = this.state.plan, rec = this.state.samples[0];
    if (!p || !rec) return { missing: [] };
    const lk = (p.lookups || []).map((l) => l.as + '.');
    const missing = [];
    for (const m of p.mapping) {
      if (!m.source || m.status === 'gap' || lk.some((x) => m.source.startsWith(x))) continue;
      let v; try { v = jmespath.search(rec, m.source); } catch { v = null; }
      if (v === null || v === undefined) missing.push({ target: m.target, source: m.source });
    }
    return { missing };
  }

  saveTeamMapping() {
    const p = this.state.plan;
    if (!p || !sameRoute(p.route, this.state.route)) throw new Error('There is no mapping for this route yet.');
    const out = this.library.saveMapping(this.state.route, p);
    p.auto = { ...(p.auto || {}), origin: 'team', savedAt: new Date().toISOString() };
    this.save();
    return out;
  }
  removeTeamMapping() {
    this.library.removeMapping(this.state.route);
    this.state.plan = this._fresh();
    this.state.planConfirmed = null;
    this.save();
    return { removed: true };
  }

  /** An older project kept the send step at the end of the chain: move it to the outgoing. */
  _splitSend() {
    const t = this.state.transformers || [];
    const last = t[t.length - 1];
    if (last && last.type === 'send') {
      this.state.outgoing = {
        name: (this.state.outgoing && this.state.outgoing.name) || this._defaultName('outgoing'),
        description: (this.state.outgoing && this.state.outgoing.description) || '',
        label: last.label || 'Send to the target', connector: last.connector || 'target', request: last.request || {}, as: last.as
      };
      this.state.transformers = t.slice(0, -1);
    }
  }
  _defaultName(kind) {
    const r = this.state.route;
    const s = kind === 'outgoing' ? this.library.outgoingFor(r.target, r.entity) : this.library.incomingFor(r.source, r.entity);
    return (s && s.name) || (kind === 'outgoing' ? 'Target-PUT' : 'Source-fetch');
  }

  connector(role) {
    const c = this.state.connectors[role];
    if (!c) throw new Error(`The ${role} connection is not set up yet (Connections tab).`);
    const miss = fillIns(c.baseUrl).concat(fillIns(c.auth && c.auth.tokenUrl && c.auth.tokenUrl.replace('{baseUrl}', '')));
    if (miss.length) throw new Error(`Fill in ${miss.join(', ')} in the ${c.name || role} connection first (Connections tab).`);
    return new HttpConnector({ name: c.name || role, ...resolveConnector(c) });
  }

  /** Secret references used by a connector that have no value yet. */
  missingSecrets(role) {
    const c = this.state.connectors[role];
    if (!c) return [];
    const refs = [];
    const scan = (o) => { for (const v of Object.values(o || {})) { if (isSecretRef(v)) refs.push(v); else if (v && typeof v === 'object') scan(v); } };
    scan(c.auth); scan(c.headers);
    return refs.filter((r) => r.startsWith('secret:') && !hasSecret(r.slice(7))).map((r) => r.slice(7))
      .concat(refs.filter((r) => r.startsWith('env:') && !process.env[r.slice(4)]).map((r) => r.slice(4)));
  }

  sendSteps() {
    const o = this.state.outgoing;
    if (!o || !o.request) return [];
    const step = { type: 'send', label: o.label || 'Send to the target', connector: o.connector || 'target', request: o.request };
    if (o.as) step.as = o.as;
    return [step];
  }

  flow() {
    const s = this.state;
    const { transformers: inputSteps = [], name: _n, description: _d, ...incoming } = s.incoming || {};
    const connectors = {};
    for (const role of ['source', 'target']) if (s.connectors[role]) connectors[role] = resolveConnector(s.connectors[role]);
    return {
      name: s.name,
      connectors,
      incoming: { connector: 'source', ...incoming },
      transformers: [...inputSteps, ...s.transformers, ...this.sendSteps()]
    };
  }

  ready() { const s = this.state; return Boolean(s.connectors.source && s.connectors.target && s.incoming); }

  /** What still blocks the flow: engine checks plus fill-ins left in the calls. */
  problems() {
    if (!this.ready()) return [];
    const s = this.state, out = validateFlow(this.flow());
    for (const role of ['source', 'target']) {
      const miss = fillIns(s.connectors[role].baseUrl);
      if (miss.length) out.push(`The ${s.connectors[role].name || role} connection still has ${miss.join(', ')} in its base URI.`);
    }
    const inMiss = fillIns(s.incoming.request && s.incoming.request.path);
    if (inMiss.length) out.push(`The incoming request URI still has ${inMiss.join(', ')} to fill in.`);
    const outMiss = fillIns(s.outgoing && s.outgoing.request && s.outgoing.request.path);
    if (outMiss.length) out.push(`The outgoing request URI still has ${outMiss.join(', ')} to fill in.`);
    for (const st of [...((s.incoming && s.incoming.transformers) || []), ...s.transformers]) {
      const miss = st && st.type === 'mergeLookup' ? fillIns(st.request && st.request.path) : [];
      if (miss.length) out.push(`The lookup ${st.as || st.label} still has ${miss.join(', ')} in its request URI to fill in (Route tab).`);
    }
    return out;
  }

  steps() {
    const s = this.state;
    const problems = this.ready() ? this.problems() : ['not ready'];
    const ok = (t) => Boolean(t && ((t.status >= 200 && t.status < 300) || t.signedIn === true));
    return [
      { id: 'source', label: 'Source connected', done: ok(s.tests.source) },
      { id: 'target', label: 'Target connected', done: ok(s.tests.target) },
      { id: 'sample', label: `Sample ${ONE[s.route.entity] || 'record'} read`, done: s.samples.length > 0 },
      { id: 'mapping', label: 'Mapping built', done: s.transformers.length > 0 && problems.length === 0 },
      { id: 'dryrun', label: 'Dry run without errors', done: Boolean(s.lastDryRun && s.lastDryRun.summary.ready > 0 && s.lastDryRun.summary.failed === 0) },
      { id: 'send', label: `One ${ONE[s.route.entity] || 'record'} sent`, done: Boolean(s.lastSend && s.lastSend.summary.sent > 0 && s.lastSend.summary.failed === 0) }
    ];
  }

  /** Required fields of the target's write call, from the library. */
  requiredFields() {
    const id = (this.state.connectors.target && this.state.connectors.target.libraryId) || this.state.route.target;
    const c = this.library.connector(id);
    const o = this.library.outgoingFor(id, this.state.route.entity);
    return { system: c ? c.name : null, fields: (o && o.required) || [] };
  }

  publicState() {
    const s = this.state;
    return {
      name: s.name,
      route: s.route,
      plan: s.plan,
      planConfirmed: s.planConfirmed,
      systems: s.systems,
      connectors: s.connectors,
      missingSecrets: { source: this.missingSecrets('source'), target: this.missingSecrets('target') },
      secretsEntered: secretNames(),
      tests: s.tests,
      incoming: s.incoming,
      transformers: s.transformers,
      outgoing: s.outgoing,
      required: this.requiredFields(),
      samples: s.samples,
      lastDryRun: s.lastDryRun,
      lastSend: s.lastSend,
      lastHappy: s.lastHappy,
      lastCreate: s.lastCreate,
      pendingSecrets: s.pendingSecrets.filter((p) => !hasSecret(p.name)),
      pendingApproval: s.pendingApproval,
      steps: this.steps(),
      problems: this.problems(),
      mappingCheck: this.mappingCheck(),
      preview: this.requestPreview(),
      teamMapping: Boolean(this.library.team.mappings[routeKey(s.route)])
    };
  }

  // ---------- actions (the bot's tools and the dashboard forms call these) ----------

  /** The Plan tab: which systems, what moves, the platform, the skills, the requirement and a sample. */
  setRoute(input = {}) {
    const r = { ...this.state.route };
    if (input.source !== undefined) {
      const c = this.library.connector(input.source);
      if (!c) throw new Error(`Unknown system "${input.source}". Use an id from list_library.`);
      if (!c.can.includes('source')) throw new Error(`${c.name} cannot be used as a source.`);
      r.source = c.id;
    }
    if (input.target !== undefined) {
      const c = this.library.connector(input.target);
      if (!c) throw new Error(`Unknown system "${input.target}". Use an id from list_library.`);
      if (!c.can.includes('target')) throw new Error(`${c.name} cannot be used as a target.`);
      r.target = c.id;
    }
    if (input.entity !== undefined) {
      if (!this.library.entities().some((e) => e.id === input.entity)) throw new Error(`Unknown record type "${input.entity}".`);
      r.entity = input.entity;
    }
    if (input.platform !== undefined) r.platform = this.library.platform(input.platform).id;
    if (input.skills !== undefined) {
      const known = new Set(this.library.skills().map((s) => s.id));
      r.skills = list(input.skills, 60).filter((x) => typeof x === 'string' && known.has(x));
    }
    if (input.requirement !== undefined) r.requirement = str(input.requirement, 6000);
    if (input.useSample !== undefined) r.useSample = Boolean(input.useSample);
    if (input.sample !== undefined) r.sample = str(input.sample, 20000);
    const old = this.state.route;
    // The sample follows the source: a record the developer pasted is kept for when they come back to that source.
    if ((r.source !== old.source || r.entity !== old.entity) && input.sample === undefined) {
      if (old.sample && old.sample.trim() && old.sample !== this._example(old.source, old.entity)) this.state.sampleBySource[`${old.source}>${old.entity}`] = old.sample;
      r.sample = this.state.sampleBySource[`${r.source}>${r.entity}`] || this._example(r.source, r.entity);
    }
    const moved = r.source !== old.source || r.target !== old.target || r.entity !== old.entity;
    if (moved) { this.state.planConfirmed = null; this.state.lastCreate = null; }
    this.state.route = r;
    if (moved) this.ensurePlan();
    if (r.entity !== old.entity) this._switchCalls();
    this.save();
    const m = this.state.plan ? this.state.plan.mapping : [];
    return { saved: true, route: r, mapping: moved ? { rows: m.length, mapped: m.filter((x) => x.status === 'mapped').length, check: m.filter((x) => x.status === 'decision').length, noSource: m.filter((x) => x.status === 'gap').length } : undefined };
  }

  /** The functional answer and mapping, shown on the Plan tab. */
  savePlan(d = {}) {
    const STATUS = ['mapped', 'decision', 'gap'];
    const plan = {
      summary: str(d.summary, 900),
      functional: list(d.functional, 8).map((f) => ({ topic: str(f && f.topic, 80), answer: str(f && f.answer, 700) })).filter((f) => f.topic && f.answer),
      mapping: list(d.mapping, 60).map((m) => {
        m = m || {};
        const status = STATUS.includes(m.status) ? m.status : (m.source ? 'mapped' : 'gap');
        return { source: str(m.source, 200), target: str(m.target, 200), transform: str(m.transform, 200), note: str(m.note, 400), status, required: m.required === true };
      }).filter((m) => m.target),
      steps: list(d.steps, 12).map((x) => ({ title: str(x && x.title, 120), detail: str(x && x.detail, 500) })).filter((x) => x.title),
      prerequisites: list(d.prerequisites, 12).map((p) => str(p, 300)).filter(Boolean),
      questions: list(d.questions, 12).map((q) => str(q, 300)).filter(Boolean),
      lookups: list(d.lookups, 6).map((l) => {
        l = l || {};
        const query = {};
        for (const [k, v] of Object.entries(l.query && typeof l.query === 'object' ? l.query : {})) query[str(k, 60)] = str(v, 300);
        return { as: str(l.as, 40), connector: l.connector === 'target' ? 'target' : 'source', path: str(l.path, 300), query, pick: str(l.pick, 200), note: str(l.note, 300) };
      }).filter((l) => /^[A-Za-z_]\w*$/.test(l.as) && l.path)
    };
    if (!plan.summary || !plan.mapping.length) throw new Error('A plan needs a summary and at least one mapping row.');
    const r = this.state.route;
    const full = { ...plan, route: { source: r.source, target: r.target, entity: r.entity, platform: r.platform }, at: new Date().toISOString(), auto: { origin: 'assistant' } };
    this.state.plan = automap.decorate(full, { ...this._ctx(), record: this._record() });
    this.state.planConfirmed = null;
    this.save();
    return { saved: true, rows: plan.mapping.length };
  }

  /**
   * The developer confirms the mapping on the Plan tab; this unlocks the Integrate tab.
   * Without a plan for this route, the worked example for the route (if any) is confirmed.
   */
  confirmPlan() {
    const r = this.state.route;
    const same = (x) => x && x.source === r.source && x.target === r.target && x.entity === r.entity;
    if (!same(this.state.plan && this.state.plan.route)) {
      const ex = this.library.exampleFor(r);
      if (!ex) throw new Error(this.state.plan ? 'The mapping is for another route. Build the mapping for this route first.' : 'Build the mapping for this route first.');
      this.state.plan = { ...structuredClone(ex.plan), route: { source: r.source, target: r.target, entity: r.entity, platform: r.platform }, at: new Date().toISOString(), example: true };
    }
    this.state.planConfirmed = { at: new Date().toISOString() };
    this.save();
    return { confirmed: true, rows: this.state.plan.mapping.length };
  }

  /**
   * Turn the mapping into route steps: the lookups (each with a check that it found something),
   * scripts for translations and ids, one Set values step that builds the Payload, and a step that
   * leaves out empty values. Steps made earlier from the mapping are replaced; other steps are kept.
   */
  routeFromPlan() {
    const p = this.state.plan;
    if (!p) throw new Error('Confirm a mapping on the Plan tab first.');
    const { steps, notAutomatic, fields } = automap.buildChain(p, this._ctx());
    const rest = this.state.transformers.filter((s) => !/\(from the (mapping|plan)\)$/.test(s.label || ''));
    const r = this.setTransformers([...steps, ...rest]);
    return { ...r, fields, lookups: (p.lookups || []).length, notAutomatic, missing: this.mappingCheck().missing };
  }

  /** Record the outcome of a sign-in check made outside testConnection (the Connect popup). */
  recordTest(role, t) {
    this.state.tests[role] = { ...t, at: new Date().toISOString() };
    this.save();
  }

  /** Drop secure-box requests for secrets that no connection uses any more. */
  prunePendingSecrets() {
    const used = JSON.stringify([this.state.connectors.source, this.state.connectors.target]);
    this.state.pendingSecrets = this.state.pendingSecrets.filter((p) => used.includes('secret:' + p.name + '"'));
    this.save();
  }

  setConnector(role, cfg) {
    if (!['source', 'target'].includes(role)) throw new Error('role must be "source" or "target"');
    if (!cfg || !/^https?:\/\//.test(cfg.baseUrl || '')) throw new Error('The base URI must start with http:// or https://');
    const auth = cfg.auth || { type: 'none' };
    for (const f of SECRET_FIELDS) {
      if (auth[f] !== undefined && auth[f] !== '' && !LITERAL_OK.includes(f) && !isSecretRef(auth[f])) {
        throw new Error(`auth.${f} must be a secret reference such as "secret:SHOP_TOKEN", never the value itself. Ask for it with request_secret.`);
      }
    }
    for (const [k, v] of Object.entries(cfg.headers || {})) {
      if (/auth|key|token|secret/i.test(k) && !isSecretRef(v)) throw new Error(`Header ${k} looks secret; use a secret reference such as "secret:NAME".`);
    }
    const prev = this.state.connectors[role] || {};
    const lib = cfg.libraryId ? this.library.connector(cfg.libraryId) : null;
    this.state.connectors[role] = {
      name: str(cfg.name, 80) || prev.name || (lib && lib.setup && lib.setup.connectionName) || (role === 'source' ? 'SourceConnect' : 'TargetConnect'),
      description: cfg.description !== undefined ? str(cfg.description, 500) : (prev.description || ''),
      libraryId: cfg.libraryId || prev.libraryId || null,
      baseUrl: cfg.baseUrl, auth, headers: cfg.headers || {},
      minIntervalMs: Number(cfg.minIntervalMs) || 0, retries: cfg.retries ?? 3, timeoutMs: cfg.timeoutMs ?? 30000
    };
    if (cfg.system) this.state.systems[role] = cfg.system;
    else if (lib) this.state.systems[role] = lib.name;
    this.state.tests[role] = null;
    this.save();
    return { saved: true, name: this.state.connectors[role].name, missingSecrets: this.missingSecrets(role), fillIn: fillIns(cfg.baseUrl).concat(fillIns(auth.tokenUrl && auth.tokenUrl.replace('{baseUrl}', ''))) };
  }

  /**
   * Set up the source and/or target from the library templates of the route's systems:
   * the HTTP API connection, the incoming call (source) and the outgoing call (target).
   * Secrets are requested in the dashboard's secure boxes.
   */
  applyTemplate({ role = 'both' } = {}) {
    const roles = role === 'both' ? ['source', 'target'] : [role];
    const out = { connections: [], fillIn: [], secretsRequested: [], notes: [] };
    for (const r of roles) {
      if (!['source', 'target'].includes(r)) throw new Error('role must be "source", "target" or "both"');
      const c = this.library.connector(this.state.route[r]);
      if (!c) throw new Error(`Choose a ${r} system on the Plan tab first.`);
      if (!c.can.includes(r)) throw new Error(`${c.name} cannot be used as a ${r}.`);
      const s = c.setup || {};
      const saved = this.setConnector(r, {
        name: s.connectionName, system: c.name, libraryId: c.id,
        description: `${c.name} (${c.role}, ${c.style}). ${c.auth || ''}`.trim(),
        baseUrl: s.baseUrl || 'https://{host}', auth: structuredClone(s.authentication || { type: 'none' }),
        headers: s.headers ? { ...s.headers } : {}, minIntervalMs: s.minIntervalMs || 0
      });
      out.connections.push({ role: r, name: saved.name, system: c.name, baseUrl: s.baseUrl });
      out.fillIn.push(...saved.fillIn.map((f) => `${saved.name} base URI: ${f}`));
      for (const sec of s.secrets || []) {
        if (!hasSecret(sec.name)) { this.requestSecret(sec); out.secretsRequested.push(sec.name); }
      }
      const entity = this.state.route.entity;
      const inc = r === 'source' ? this.library.incomingFor(c.id, entity) : null, og = r === 'target' ? this.library.outgoingFor(c.id, entity) : null;
      if (inc) {
        this.setIncoming({ ...structuredClone(inc), entity, description: `Reads ${entity} from ${c.name} page by page.` });
        out.fillIn.push(...fillIns(inc.request.path).map((f) => `incoming request URI: ${f}`));
      }
      if (r === 'source' && !inc) out.notes.push(`${c.name} has no ${entity} list call in the library: set the incoming call by hand.`);
      if (og) {
        this.setOutgoing({ name: og.name, entity, description: `Writes ${entity} to ${c.name}.`, label: `Send to ${c.name}`, request: structuredClone(og.request) });
        out.fillIn.push(...fillIns(og.request.path).map((f) => `outgoing request URI: ${f}`));
      }
      if (r === 'target' && !og) out.notes.push(`${c.name} has no ${entity} write call in this engine: ${s.notes || 'set the outgoing call by hand.'}`);
      if (s.notes) out.notes.push(`${c.name}: ${s.notes}`);
    }
    return out;
  }

  requestSecret({ name, label, help }) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name || '')) throw new Error('Secret names use capitals, digits and _, for example SHOP_TOKEN');
    if (hasSecret(name)) return { alreadyEntered: true };
    this.state.pendingSecrets = this.state.pendingSecrets.filter((p) => p.name !== name).concat({ name, label: label || name, help: help || '' });
    this.save();
    return { waitingForDeveloper: true, note: `The developer now sees a secure input for ${name}. Its value is never shown to you. Continue after they say it is entered.` };
  }

  async testConnection(role, { method = 'GET', path = '', query, body } = {}) {
    const req = { method: String(method).toUpperCase(), path, query, body };
    if (!isReadOnly(req)) throw new Error('A connection test may only read: GET, a GraphQL query or a search call.');
    const miss = fillIns(path);
    if (miss.length) throw new Error(`Fill in ${miss.join(', ')} in the test path first.`);
    const res = await this.connector(role).request(req).then(
      (r) => ({ status: r.status, body: r.body }),
      (e) => ({ status: e.status || 0, error: e.message, body: e.body })
    );
    this.state.tests[role] = { status: res.status, method: req.method, path, query: query || undefined, at: new Date().toISOString(), error: res.error };
    this.save();
    const b = res.body;
    return {
      status: res.status, error: res.error,
      topLevelKeys: b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b).slice(0, 40) : undefined,
      isList: Array.isArray(b), body: truncate(b, 2500)
    };
  }

  /** The HTTP Subscriber: list call, paging, items, and the input transformers that run before the route. */
  setIncoming(incoming) {
    if (!incoming || !incoming.request || typeof incoming.request.path !== 'string') throw new Error('The incoming configuration needs a request with a path (the request URI).');
    const prev = this.state.incoming || {};
    const request = { method: String(incoming.request.method || 'GET').toUpperCase(), path: incoming.request.path };
    if (incoming.request.query && Object.keys(incoming.request.query).length) request.query = incoming.request.query;
    if (incoming.request.body !== undefined && request.method !== 'GET') request.body = incoming.request.body;
    if (!isReadOnly(request)) throw new Error('The incoming call may only read: GET, a GraphQL query or a search call (POST .../search).');
    const transformers = incoming.transformers !== undefined ? incoming.transformers : (prev.transformers || []);
    if (!Array.isArray(transformers)) throw new Error('Input transformers must be a list.');
    checkChain(transformers, 'input transformer');
    this.state.incoming = {
      name: str(incoming.name, 80) || prev.name || this._defaultName('incoming'),
      description: incoming.description !== undefined ? str(incoming.description, 500) : (prev.description || ''),
      request, paging: incoming.paging || { type: 'none' }, itemsPath: incoming.itemsPath || undefined,
      maxPages: Number(incoming.maxPages) || 100, recordId: incoming.recordId || undefined, transformers,
      entity: incoming.entity || prev.entity || this.state.route.entity
    };
    this.state.lastDryRun = null;
    this.save();
    return { saved: true, name: this.state.incoming.name, fillIn: fillIns(request.path) };
  }

  async fetchSample(count = 1) {
    if (!this.state.incoming) throw new Error('Set the incoming call first (set_incoming).');
    const inc = this.state.incoming;
    const miss = fillIns(inc.request.path);
    if (miss.length) throw new Error(`Fill in ${miss.join(', ')} in the incoming request URI first.`);
    const items = [];
    for await (const page of paginate(this.connector('source'), inc.request, inc.paging, { itemsPath: inc.itemsPath, maxPages: 1 })) {
      items.push(...(inc.itemsPath ? page.items : [page.body]));
    }
    this.state.samples = items.slice(0, Math.max(1, Math.min(count, 5)));
    this.save();
    if (!this.state.samples.length) return { records: 0, note: 'The call worked but returned no records. Check the pattern to items (itemsPath) and the filters.' };
    return { records: this.state.samples.length, fields: fieldPaths(this.state.samples[0]), first: truncate(this.state.samples[0], 3000) };
  }

  /** The route's transformer chain. A "send" as the last step becomes the outgoing configuration. */
  setTransformers(transformers) {
    if (!Array.isArray(transformers)) throw new Error('transformers must be a list');
    let chain = transformers;
    const last = chain[chain.length - 1];
    let outgoing = this.state.outgoing;
    if (last && last.type === 'send') {
      outgoing = {
        name: (outgoing && outgoing.name) || this._defaultName('outgoing'), description: (outgoing && outgoing.description) || '',
        label: last.label || 'Send to the target', connector: last.connector || 'target', request: last.request || {}, as: last.as
      };
      chain = chain.slice(0, -1);
    }
    checkChain(chain);
    checkChain(outgoing ? [{ type: 'send', request: outgoing.request }] : []);
    this.state.transformers = chain;
    this.state.outgoing = outgoing;
    this.state.lastDryRun = null;
    this.save();
    return { saved: true, steps: chain.length, outgoing: outgoing ? `${outgoing.request.method || 'GET'} ${outgoing.request.path}` : null, problems: this.problems() };
  }

  /** The HTTP Publisher: the write call on the target. */
  setOutgoing(o = {}) {
    if (!o.request || typeof o.request.path !== 'string') throw new Error('The outgoing configuration needs a request with a path (the request URI).');
    const method = String(o.request.method || 'PUT').toUpperCase();
    if (method === 'DELETE') throw new Error('DELETE calls are not allowed in a POC flow.');
    if (!['POST', 'PUT', 'PATCH'].includes(method)) throw new Error('The outgoing call writes: use POST, PUT or PATCH.');
    const prev = this.state.outgoing || {};
    const request = { method, path: o.request.path };
    if (o.request.query && Object.keys(o.request.query).length) request.query = o.request.query;
    if (o.request.headers && Object.keys(o.request.headers).length) request.headers = o.request.headers;
    request.body = o.request.body !== undefined ? o.request.body : '&{Payload}';
    this.state.outgoing = {
      name: str(o.name, 80) || prev.name || this._defaultName('outgoing'),
      description: o.description !== undefined ? str(o.description, 500) : (prev.description || ''),
      label: str(o.label, 120) || prev.label || 'Send to the target',
      connector: o.connector === 'source' ? 'source' : 'target', request, as: o.as || undefined,
      entity: o.entity || prev.entity || this.state.route.entity
    };
    this.state.lastDryRun = null;
    this.save();
    return { saved: true, name: this.state.outgoing.name, fillIn: fillIns(request.path), problems: this.problems() };
  }

  /**
   * The transformer tester: run the input transformers, the route and (as a dry run) the
   * outgoing on one sample record, without saving. Lookups make real reading calls.
   */
  async testTransformers({ inputTransformers, transformers, outgoing, record = 0 } = {}) {
    const sample = this.state.samples[Number(record) || 0];
    if (!sample) throw new Error('Read a sample first (Incoming tab, Read sample).');
    const inputSteps = inputTransformers !== undefined ? inputTransformers : ((this.state.incoming && this.state.incoming.transformers) || []);
    const routeSteps = transformers !== undefined ? transformers : this.state.transformers;
    if (!Array.isArray(inputSteps) || !Array.isArray(routeSteps)) throw new Error('Transformers must be lists.');
    const o = outgoing !== undefined ? outgoing : this.state.outgoing;
    const sendSteps = o && o.request ? [{ type: 'send', label: o.label || 'Send to the target', connector: o.connector || 'target', request: o.request, ...(o.as ? { as: o.as } : {}) }] : [];
    const chain = [...inputSteps, ...routeSteps, ...sendSteps];
    checkChain(chain);
    const trace = [];
    const r = await runChain(chain, structuredClone(sample), { connector: (n) => this.connector(n), dryRun: true, trace });
    const outputs = r.records.slice(0, 3);
    return {
      record: Number(record) || 0,
      outcome: r.error ? 'failed' : r.skipped ? 'skipped' : r.records.length ? 'ready' : 'filtered',
      error: r.error ? { step: r.error.step, message: r.error.message, details: r.error.details } : undefined,
      reason: r.skipped,
      trace: trace.map((t) => ({ step: t.step, type: t.type, status: t.status, ms: t.ms, error: t.error, details: t.details, input: t.input, output: t.output })),
      outputs,
      wouldSend: outputs[0] && outputs[0][(o && o.as) || '_response'],
      fields: outputs[0] ? fieldPaths(outputs[0]) : []
    };
  }

  async dryRun(records = 3) {
    if (!this.state.connectors.source || !this.state.connectors.target) throw new Error('Set up both connections first.');
    if (!this.state.incoming) throw new Error('Set the incoming call first.');
    const fills = this.problems().filter((p) => /fill in|still has/i.test(p));
    if (fills.length) throw new Error(fills.join(' '));
    const flow = this.flow();
    flow.incoming.maxRecords = Math.max(1, Math.min(records, 10));
    const res = await runFlow(flow, { dryRun: true, idPath: this.state.incoming.recordId });
    if (res.problems) return { problems: res.problems };
    this.state.lastDryRun = slim(res);
    this.save();
    return {
      summary: res.summary, warnings: res.warnings, incomingError: res.incomingError,
      records: res.results.map((r) => ({
        outcome: r.outcome, error: r.error, reason: r.reason,
        wouldSend: r.outputs[0] && r.outputs[0]._response ? truncate(r.outputs[0]._response, 1500) : undefined
      }))
    };
  }

  requestSendApproval({ records = 1, note }) {
    const s = this.state.lastDryRun;
    if (!s || s.summary.failed > 0 || !s.summary.ready) throw new Error('Run a dry run without errors first.');
    this.state.pendingApproval = { records: Math.max(1, Math.min(records, 3)), note: note || '', at: new Date().toISOString() };
    this.save();
    return { waitingForDeveloper: true, note: 'The developer now sees an approval button. Nothing is sent until they click it.' };
  }

  /** Called by the dashboard button, never by the bot. */
  async approveSend(approve) {
    const p = this.state.pendingApproval;
    if (!p) throw new Error('Nothing is waiting for approval.');
    this.state.pendingApproval = null;
    if (!approve) { this.save(); return { declined: true }; }
    const flow = this.flow();
    flow.incoming.maxRecords = p.records;
    const res = await runFlow(flow, { idPath: this.state.incoming.recordId });
    this.state.lastSend = slim(res);
    this.save();
    return this.state.lastSend;
  }

  /**
   * One click: build the route from the mapping, read records from the source, test them without
   * sending, and send the first record that passes to the target, for real. Only the developer's
   * click in the dashboard calls this; no tool can, like the Approve button.
   */
  /** The records pasted on the Plan tab: one JSON object, or a list of them. */
  _pastedRecords() {
    const t = this.state.route.sample;
    if (!t || !t.trim()) throw new Error('Paste a record (JSON) first, in the box above the arrows.');
    let v;
    try { v = JSON.parse(t); } catch (e) { throw new Error('The pasted record is not valid JSON: ' + e.message); }
    const list = (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (!list.length) throw new Error('Paste one record (a JSON object), or a list of them.');
    return list;
  }

  /** What the target would get for the record the mapping reads from: method, address and body. Nothing is sent. */
  requestPreview() {
    const s = this.state, r = s.route;
    if (!s.plan || !sameRoute(s.plan.route, r)) return null;
    const tc = s.connectors.target && (!s.connectors.target.libraryId || s.connectors.target.libraryId === r.target) ? s.connectors.target : null;
    const og = tc && s.outgoing && (!s.outgoing.entity || s.outgoing.entity === r.entity) ? s.outgoing : this.library.outgoingFor(r.target, r.entity);
    if (!og) return null;
    let record;
    try { record = r.useSample ? this._pastedRecords()[0] : this._record(); } catch (e) { return { error: e.message }; }
    const req = automap.requestPreview(s.plan, record, this._ctx(), og);
    if (!req || req.error) return req;
    const base = String((tc ? tc.baseUrl : ((this.library.connector(r.target) || {}).setup || {}).baseUrl) || '').replace(/\/+$/, '');
    return { ...req, url: /^https?:\/\//.test(req.path || '') ? req.path : base + (req.path || ''), from: r.useSample ? 'pasted' : this._recordFrom(), connected: Boolean(tc) };
  }

  async createOne({ tries = 10, from = 'source' } = {}) {
    const s = this.state, r = s.route;
    const pasted = from === 'sample';
    if (!s.plan || !sameRoute(s.plan.route, r)) throw new Error('There is no mapping for this route yet.');
    for (const role of pasted ? ['target'] : ['source', 'target']) {
      const c = s.connectors[role], name = (this.library.connector(r[role]) || {}).name || 'the ' + role;
      if (!c || (c.libraryId && c.libraryId !== r[role])) throw new Error(`Connect ${name} first.`);
      const miss = this.missingSecrets(role);
      if (miss.length) throw new Error(`Connect ${name} again: ${miss.join(', ')} is no longer in the server's memory.`);
    }
    // The list and write calls for the record type, when they are not there yet.
    if (!pasted && (!s.incoming || (s.incoming.entity && s.incoming.entity !== r.entity))) {
      const inc = this.library.incomingFor(s.connectors.source.libraryId || r.source, r.entity);
      if (!inc) throw new Error(`The library has no ${r.entity} list call for the source: set it on the Incoming tab.`);
      this.setIncoming({ ...structuredClone(inc), entity: r.entity });
    }
    if (!s.outgoing || (s.outgoing.entity && s.outgoing.entity !== r.entity)) {
      const og = this.library.outgoingFor(s.connectors.target.libraryId || r.target, r.entity);
      if (!og) throw new Error(`The library has no ${r.entity} write call for the target: set it on the Outgoing tab.`);
      this.setOutgoing({ name: og.name, entity: r.entity, request: structuredClone(og.request) });
    }
    const built = this.routeFromPlan();
    const fills = pasted
      ? [...new Set(fillIns(s.connectors.target.baseUrl).concat(fillIns(s.outgoing.request.path)))].map((f) => `Fill in ${f} for the target: connect it again, or set it on the Outgoing tab.`)
      : this.problems().filter((p) => /fill in|still has/i.test(p));
    if (fills.length) throw new Error(fills.join(' '));
    if (!s.planConfirmed) s.planConfirmed = { at: new Date().toISOString() };

    const conns = { target: this.connector('target') };
    const src = s.connectors.source;
    const sourceUp = Boolean(src && (!src.libraryId || src.libraryId === r.source) && !this.missingSecrets('source').length);
    if (sourceUp) { try { conns.source = this.connector('source'); } catch { /* a lookup that needs it says so */ } }
    const inc = s.incoming || this.library.incomingFor(r.source, r.entity) || {};
    let records = [];
    if (pasted) records = this._pastedRecords();
    else {
      for await (const page of paginate(conns.source, inc.request, inc.paging, { itemsPath: inc.itemsPath, maxPages: 5 })) {
        records.push(...(inc.itemsPath ? page.items : [page.body]));
        if (records.length >= tries) break;
      }
      if (!records.length) throw new Error('The source returned no records. Check the list call on the Incoming tab.');
    }
    s.samples = records.slice(0, 5).map((x) => structuredClone(x));
    const chain = this.flow().transformers;
    const as = (s.outgoing && s.outgoing.as) || '_response';
    const idOf = (rec, i) => { let v = null; try { v = inc.recordId ? jmespath.search(rec, inc.recordId) : null; } catch { v = null; } return v === null || v === undefined ? `record ${i + 1}` : String(v); };
    const ctx = (dryRun, trace) => ({ connector: (n) => { if (!conns[n]) throw new Error(`The ${n} is not connected.`); return conns[n]; }, dryRun, trace });
    const tried = [];
    let result = null;
    for (const [i, rec0] of records.slice(0, tries).entries()) {
      const rec = rec0;
      // A pasted record that already holds what a lookup adds needs no call to the source.
      const steps = pasted ? chain.filter((st) => !(st.type === 'mergeLookup' && st.connector !== 'target' && getPath(rec, st.as) !== undefined)) : chain;
      const need = pasted && !conns.source && steps.find((st) => st.type === 'mergeLookup' && st.connector !== 'target');
      if (need) {
        tried.push({ record: idOf(rec, i), outcome: 'failed', reason: `The mapping looks up "${need.as}" in the source, which is not connected. Paste a record that already holds "${need.as}", or connect the source.` });
        continue;
      }
      const dry = await runChain(steps, structuredClone(rec), ctx(true, null));
      if (dry.error || dry.skipped || !dry.records.length) {
        tried.push({ record: idOf(rec, i), outcome: dry.error ? 'failed' : dry.skipped ? 'skipped' : 'filtered', reason: dry.error ? dry.error.message : dry.skipped || 'Dropped by a condition.' });
        continue;
      }
      const trace = [];
      const real = await runChain(steps, structuredClone(rec), ctx(false, trace));
      const d = real.error && real.error.details;
      result = {
        outcome: real.error ? 'failed' : 'sent', record: idOf(rec, i), request: dry.records[0][as],
        answer: real.error ? (d ? { status: d.status, body: d.body } : null) : real.records[0] && real.records[0][as],
        error: real.error ? { step: real.error.step, message: real.error.message } : undefined,
        trace: trace.map((t) => ({ step: t.step, type: t.type, status: t.status, ms: t.ms, error: t.error, details: t.details, input: t.input, output: t.output }))
      };
      break;
    }
    const at = new Date().toISOString();
    const count = (o) => tried.filter((t) => t.outcome === o).length;
    s.lastDryRun = {
      at, dryRun: true, ms: 0, warnings: [],
      summary: { pages: 1, records: tried.length + (result ? 1 : 0), ready: result ? 1 : 0, failed: count('failed'), skipped: count('skipped'), filtered: count('filtered'), stoppedEarly: Boolean(result) },
      results: tried.map((t) => ({ record: t.record, outcome: t.outcome, error: t.outcome === 'failed' ? { message: t.reason } : undefined, reason: t.outcome === 'failed' ? undefined : t.reason, trace: [] }))
    };
    if (result) {
      s.lastSend = {
        at, dryRun: false, ms: 0, warnings: [],
        summary: { pages: 1, records: 1, sent: result.outcome === 'sent' ? 1 : 0, failed: result.outcome === 'failed' ? 1 : 0, skipped: 0, filtered: 0, stoppedEarly: true },
        results: [{ record: result.record, outcome: result.outcome, error: result.error ? { ...result.error, details: result.answer || undefined } : undefined, trace: result.trace }]
      };
    }
    const { trace: _t, ...shown } = result || { outcome: 'none' };
    s.lastCreate = { at, ...shown, tried, from: pasted ? 'pasted' : 'source', notAutomatic: built.notAutomatic, entity: r.entity, targetId: r.target, target: (this.library.connector(r.target) || {}).name || r.target };
    this.save();
    return s.lastCreate;
  }

  /** The happy flow: a bigger real run, started by the developer. */
  async runHappy(maxRecords) {
    if (!this.steps().every((s) => s.done)) throw new Error('Finish the POC steps first.');
    const flow = this.flow();
    flow.incoming.maxRecords = Math.max(1, Math.min(Number(maxRecords) || 25, 1000));
    const res = await runFlow(flow, { idPath: this.state.incoming.recordId });
    this.state.lastHappy = slim(res);
    this.save();
    return this.state.lastHappy;
  }
}

/** Keep run results small enough to store and show. */
function slim(res) {
  return {
    at: new Date().toISOString(), dryRun: res.dryRun, ms: res.ms, summary: res.summary, warnings: res.warnings, incomingError: res.incomingError,
    results: res.results.slice(0, 25).map((r) => ({
      record: r.record, outcome: r.outcome, error: r.error, reason: r.reason,
      trace: (r.trace || []).map((t) => ({ step: t.step, type: t.type, status: t.status, ms: t.ms, error: t.error, details: t.details, input: t.input, output: t.output }))
    }))
  };
}

module.exports = { Project, fieldPaths, truncate, fillIns, isReadOnly };
