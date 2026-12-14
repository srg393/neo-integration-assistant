'use strict';
/**
 * Automatic field mapping between any source and target in the library. No AI and no token.
 *
 * The source side is a record: the sample on the Plan tab, the record read from the source,
 * or the library's example record of the system. The target side is the library's field list
 * for the target's write call. Every target field gets the source field that means the same
 * thing, found by
 *   1. the meaning the library gives a field (its concept), on both sides;
 *   2. the field's name, matched against the names that concept goes by in other systems;
 *   3. the value in the record (13 digits look like a GTIN, a@b.c like an e-mail address).
 * Then it picks how to convert the value (one language from a text per language, a number from
 * text, true/false from a status, ...) and says how sure it is: sure, likely or check.
 *
 * buildChain turns a mapping into route steps the engine runs: the lookups, scripts for
 * translations and ids, one Set values step (required fields stop the record when they are
 * empty, optional ones are left out) and a last step that removes empty values.
 */
const jmespath = require('jmespath');
const { resolve } = require('../placeholders');
const { setPath } = require('../transformers');
const { CONCEPTS, SCHEMAS, ACTIVE_VALUES } = require('./library/schemas');

const LANGS = new Set('en nl de fr es it pt sv da no nb nn fi pl cs sk hu ro bg el tr ru uk ja zh ko ar he et lv lt sl hr sr ga is mt ca eu gl cy lb th vi ms hi fa'.split(' '));
const WRAPPERS = new Set(['value', 'values', 'data', 'nodes', 'node', 'edges', 'properties', 'fields', 'd', 'results', 'shop money', 'shopmoney']);
const NOISE = new Set(['hs', 'x', 'c', 'cf', 'custom', 'sys', 'v']);
const INVERSE = /^(blocked|block|archived|archive|is archived|discontinued|inactive|disabled|hidden|deleted|retired|is marked for deletion)$/;
const ONE = { products: 'product', customers: 'customer', orders: 'order', invoices: 'invoice', stock: 'stock record', prices: 'price' };

/* ---------- small helpers ---------- */
function tokens(s) {
  return String(s == null ? '' : s)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
const quoteKey = (k) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : JSON.stringify(String(k)));
const joinPath = (base, k) => (base ? base + '.' + quoteKey(k) : quoteKey(k));
/** A JMESPath literal: a raw string for text, a JSON literal for anything else. */
function lit(v) {
  if (typeof v === 'string') return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  return '`' + JSON.stringify(v).replace(/`/g, '\\`') + '`';
}
/** Wrap an expression in brackets when it is more than a plain path. */
const paren = (e) => (/^[\w."@:\-[\]]+$/.test(e) && !/^\d/.test(e) ? e : '(' + e + ')');
const two = (l) => String(l || '').slice(0, 2).toLowerCase();
const short = (v) => { if (v === undefined) return undefined; const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > 90 ? s.slice(0, 87) + '...' : s; };
const plural = (n, a, b) => `${n} ${n === 1 ? a : b || a + 's'}`;

function scoreNames(ft, names) {
  if (!ft.length) return 0;
  const f = ft.join(''), fl = ft.filter((t) => !NOISE.has(t)), fj = fl.join('');
  let best = 0;
  for (const n of names) {
    const at = tokens(n), a = at.join('');
    if (!a) continue;
    if (f === a) return 1;
    if (fj === a) best = Math.max(best, 0.97);
    else if (at.every((t) => fl.includes(t))) best = Math.max(best, Math.max(0.6, 0.85 - 0.07 * (fl.length - at.length)));
    else if (fl.length && fl.every((t) => at.includes(t))) best = Math.max(best, 0.5);
  }
  return best;
}

/* ---------- reading a record into fields ---------- */
function isLangKey(k) { const m = /^([a-z]{2,3})(?:[-_][A-Za-z0-9]{2,4})?$/i.exec(k); return Boolean(m) && LANGS.has(m[1].toLowerCase()); }
function isLangObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every(isLangKey) && keys.every((k) => v[k] === null || typeof v[k] === 'string');
}
const LANG_KEYS = ['locale', 'lang', 'language', 'languageCode', 'Language', 'LanguageCode', 'culture'];
const TEXT_KEYS = ['data', 'value', 'text', 'ProductDescription', 'description', 'Description', 'name', 'label', 'translation'];
function langList(arr) {
  if (!arr.length || !arr.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return null;
  const langKey = LANG_KEYS.find((k) => arr.every((x) => k in x));
  if (!langKey) return null;
  const valueKey = TEXT_KEYS.find((k) => arr.every((x) => k in x) && arr.some((x) => typeof x[k] === 'string'));
  const langs = arr.map((x) => x[langKey]).filter((l) => typeof l === 'string' && l);
  if (!valueKey || !langs.length) return null;
  return { format: langKey === 'locale' && valueKey === 'data' ? 'akeneo' : 'pairs', langKey, valueKey, langs };
}
const isAkeneoValue = (x) => x && typeof x === 'object' && !Array.isArray(x) && 'data' in x && Object.keys(x).every((k) => ['locale', 'scope', 'data'].includes(k));
const PAIR_KEYS = ['attribute_code', 'key', 'code', 'name', 'fieldTypeId', 'attribute', 'number'];
const PAIR_VALUES = ['value', 'values', 'data', 'options', 'text'];
function pairList(arr) {
  if (!arr.length || !arr.every((x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= 5)) return null;
  for (const keyField of PAIR_KEYS) {
    if (!arr.every((x) => typeof x[keyField] === 'string' && x[keyField])) continue;
    if (new Set(arr.map((x) => x[keyField])).size !== arr.length) continue;
    const valueField = PAIR_VALUES.find((v) => v !== keyField && arr.every((x) => v in x));
    if (valueField) return { keyField, valueField };
  }
  return null;
}

/** Every field of a record: path, the key names on the way, an example value and its kind. */
function recordFields(record) {
  const out = [];
  const add = (f) => { if (out.length < 300) out.push(f); };
  const walk = (v, path, names, ctx) => {
    if (out.length >= 300 || names.length > 9) return;
    if (Array.isArray(v)) {
      if (!v.length) return add({ path, names, example: [], kind: 'list', ...ctx });
      const ll = langList(v);
      if (ll) return add({ path, names, example: v, kind: 'multilingual', ...ll, ...ctx });
      if (v.every(isAkeneoValue)) return walk(v[0].data, path + '[0].data', names, ctx);
      const pl = pairList(v);
      if (pl) {
        for (const x of v) walk(x[pl.valueField], `${path}[?${pl.keyField}==${lit(x[pl.keyField])}].${quoteKey(pl.valueField)} | [0]`, names.concat(x[pl.keyField]), ctx);
        return;
      }
      if (v.every((x) => x === null || typeof x !== 'object')) return add({ path, names, example: v, kind: 'list', ...ctx });
      return walk(v[0], path + '[0]', names, { ...ctx, list: ctx.list || { path, name: meaningful(names).pop() || names[names.length - 1] || '' } });
    }
    if (v && typeof v === 'object') {
      if (isLangObject(v)) return add({ path, names, example: v, kind: 'multilingual', format: 'object', langs: Object.keys(v), ...ctx });
      const entries = Object.entries(v);
      if (!entries.length && path) return add({ path, names, example: v, kind: 'value', ...ctx });
      for (const [k, x] of entries) walk(x, joinPath(path, k), names.concat(k), ctx);
      return;
    }
    add({ path, names, example: v, kind: 'value', ...ctx });
  };
  walk(record, '', [], {});
  return out.filter((f) => f.path);
}

/* ---------- what a field means ---------- */
function meaningful(names) { return names.filter((n) => !WRAPPERS.has(tokens(n).join(' '))); }
function guessConcepts(f, entity) {
  const dict = CONCEPTS[entity] || {};
  const m = meaningful(f.names);
  const leaf = m[m.length - 1] || f.names[f.names.length - 1] || '';
  const parent = m[m.length - 2] || '';
  const lt = tokens(leaf), both = tokens(parent + ' ' + leaf);
  const inLines = entity === 'orders' && f.list && scoreNames(tokens(f.list.name), dict.lines ? dict.lines.names : []) >= 0.6;
  const ancestors = tokens(m.slice(0, -1).join(' '));
  const part = entity !== 'orders' ? null : ancestors.some((t) => ['shipping', 'ship', 'delivery'].includes(t)) ? 'ship' : ancestors.some((t) => ['billing', 'bill', 'invoice'].includes(t)) ? 'bill' : null;
  if (INVERSE.test(lt.join(' ')) && dict.active) return [{ id: 'active', strength: 0.8, inverse: true }];
  let best = null;
  for (const [id, c] of Object.entries(dict)) {
    if (Boolean(c.inLines) !== Boolean(inLines)) continue;
    if (c.part && c.part !== part) continue;
    if (id === 'lines') continue;
    let s = scoreNames(lt, c.names);
    const sb = scoreNames(both, c.names);
    if (sb === 1) s = Math.max(s, 1.02); else s = Math.max(s, sb * 0.9);
    if (s > (best ? best.s : 0)) best = { id, s };
  }
  if (best && best.s >= 0.5) return [{ id: best.id, strength: Math.min(best.s, 1) * 0.9 }];
  // Nothing in the name: look at the value.
  const ex = f.example;
  if (typeof ex === 'string') {
    if (/^\d{8}$|^\d{12,14}$/.test(ex) && dict.gtin) return [{ id: 'gtin', strength: 0.55 }];
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(ex) && dict.email) return [{ id: 'email', strength: 0.6 }];
    if (/^https?:\/\/\S+\.(jpe?g|png|gif|webp)(\?|$)/i.test(ex) && dict.images) return [{ id: 'images', strength: 0.6 }];
  }
  return [];
}
function conceptsOf(f, entity, given) {
  if (given === undefined) return guessConcepts(f, entity);
  if (given === null) return [];
  if (typeof given === 'string') return [{ id: given, strength: 1 }];
  if (Array.isArray(given)) return given.map((id, i) => ({ id, strength: i === 0 ? 1 : 0.9 }));
  const { concept, ...rest } = given;
  return [{ id: concept, strength: 1, ...rest }];
}

/** The source fields to map from: the record's own fields plus what the lookups add. */
function sourceFields({ record, schema, entity }) {
  const read = schema && schema.read;
  const given = (read && read.concepts) || {};
  const ignore = new Set((read && read.ignore) || []);
  const lookups = (read && read.lookups) || [];
  const fields = record && typeof record === 'object' ? recordFields(record) : [];
  const have = new Set(fields.map((f) => f.path));
  if (read && read.example && lookups.length) {
    for (const f of recordFields(read.example)) if (!have.has(f.path) && lookups.some((l) => f.path.startsWith(l.as + '.'))) fields.push(f);
  }
  return fields.filter((f) => !ignore.has(f.path)).map((f) => {
    const lk = lookups.find((l) => f.path.startsWith(l.as + '.'));
    const concepts = conceptsOf(f, entity, Object.prototype.hasOwnProperty.call(given, f.path) ? given[f.path] : undefined);
    return { ...f, lookup: lk ? lk.as : undefined, concepts, depth: f.names.length };
  });
}

/** The target fields to map to: the library's field list, or the usual fields when there is none. */
function targetFields({ schema, entity, connector, required }) {
  if (schema && schema.write) {
    return schema.write.map(([path, concept, type, o]) => ({ path, concept: concept || null, type: type || 'text', ...(o || {}), required: Boolean(o && o.required) }));
  }
  const dict = CONCEPTS[entity] || {};
  const skip = new Set(['id', 'created', 'updated', 'lines', 'family', 'product_code', 'manufacturer_code']);
  const typeOf = (id) => (/price|cost|stock|total|weight|qty/.test(id) ? 'number' : id === 'active' ? 'boolean' : 'text');
  const out = Object.entries(dict).filter(([id, c]) => !skip.has(id) && !c.inLines && !c.part).map(([id]) => ({ path: id, concept: id, type: typeOf(id), required: false, generic: true }));
  // The required fields of this record type's write call (a product call's fields do not apply to stock).
  const req = required || (entity === 'products' && connector && connector.setup && connector.setup.outgoing && connector.setup.outgoing.required) || [];
  for (const r of req) {
    const hit = out.find((x) => x.path === r);
    if (hit) hit.required = true;
    else {
      const g = guessConcepts({ names: [r.split('.').pop()], example: null }, entity)[0];
      out.unshift({ path: r, concept: g ? g.id : null, type: 'text', required: true, generic: true });
    }
  }
  return out;
}

/* ---------- matching ---------- */
function compat(f, t) {
  const ex = f.example, kind = f.kind;
  switch (t.type) {
    case 'number': case 'cents':
      if (kind !== 'value') return 0.2;
      if (typeof ex === 'number' || ex === null) return 1;
      return typeof ex === 'string' && /^-?\d+([.,]\d+)?$/.test(ex.trim()) ? 0.97 : 0.3;
    case 'boolean': case 'status':
      if (kind !== 'value') return 0.2;
      return typeof ex === 'boolean' ? 1 : 0.92;
    case 'list': return kind === 'list' ? 1 : kind === 'value' ? 0.95 : 0.6;
    case 'translations': case 'localized': case 'akeneoLocalized': return kind === 'multilingual' ? 1 : kind === 'value' ? 0.93 : 0.4;
    case 'json': return 0.5;
    default:
      if (kind === 'multilingual') return 0.95;
      if (kind === 'list') return 0.85;
      return ex !== null && typeof ex === 'object' ? 0.3 : 1;
  }
}
const isLine = (t) => t.path.includes('[]');
function scoreFor(f, t) {
  let s = 0, hit = null, byLookup = false;
  for (const c of f.concepts) {
    let v = 0, lk = false;
    if (t.concept && c.id === t.concept) v = c.strength;
    else if (t.lookupOf && c.id === t.lookupOf) { v = c.strength * 0.9; lk = true; }
    else if (t.also && t.also.includes(c.id)) v = c.strength * 0.75;
    if (v > s) { s = v; hit = c; byLookup = lk; }
  }
  if (!f.concepts.some((c) => c.id === 'id')) {
    const tn = tokens(t.path.replace(/\[[^\]]*\]/g, '').split('.').pop());
    const m = meaningful(f.names);
    const ns = scoreNames(tokens(m[m.length - 1] || ''), [tn.join(' ')]) * 0.8;
    if (ns > s) { s = ns; hit = null; }
  }
  if (!s) return { score: 0 };
  if (isLine(t) && !f.list) s *= 0.4;
  if (!isLine(t) && f.list && f.concepts.some((c) => c.id.startsWith('line_'))) s *= 0.3;
  // A field that wants an id is filled from a name or code by a lookup: judge the source as text.
  s *= compat(f, byLookup ? { ...t, type: 'text' } : t);
  if (f.lookup) s *= 0.99;
  s -= Math.min(0.02, 0.003 * (f.depth || 0));
  return { score: s, concept: hit };
}
function bestSource(t, fields) {
  let best = null;
  for (const f of fields) {
    if (f.kind === 'list' && !f.example.length) continue;
    const r = scoreFor(f, t);
    if (r.score > (best ? best.score : 0)) best = { f, ...r };
  }
  return best && best.score >= 0.5 ? best : null;
}
const confidenceOf = (score) => (score >= 0.86 ? 'sure' : score >= 0.66 ? 'likely' : 'check');

function pickLang(f, pref) {
  const langs = (f && f.langs) || [];
  if (!langs.length) return pref || 'en';
  const p = String(pref || 'en').toLowerCase();
  return langs.find((l) => l.toLowerCase() === p) || langs.find((l) => l.toLowerCase().startsWith(p.slice(0, 2) + '-') || l.toLowerCase().startsWith(p.slice(0, 2) + '_') || l.toLowerCase() === p.slice(0, 2)) || langs[0];
}
function trueValuesFor(ex) {
  if (typeof ex === 'number') return [1];
  if (typeof ex === 'string' && /^(0|1)$/.test(ex)) return ['1'];
  return ACTIVE_VALUES;
}
/** How to convert the source value for this target. */
function chooseHow(f, t, c, lang) {
  if (t.type === 'id32') return { type: 'hexId' };
  if (t.type === 'uuid') return { type: 'uuid' };
  if (['translations', 'localized', 'akeneoLocalized'].includes(t.type)) return f.kind === 'multilingual' ? { type: 'translations' } : { type: 'copy' };
  if (f.kind === 'multilingual') return { type: 'language', lang: pickLang(f, lang) };
  if (t.type === 'cents') return c && c.cents ? { type: 'copy' } : { type: 'cents' };
  if (c && c.cents) return { type: 'fromCents' };
  if (t.type === 'number') return typeof f.example === 'number' ? { type: 'copy' } : { type: 'number' };
  if (t.type === 'boolean' || t.type === 'status') {
    const how = { type: t.type };
    if (typeof f.example !== 'boolean') how.trueValues = (c && c.activeValues) || trueValuesFor(f.example);
    if (Boolean(c && c.inverse) !== Boolean(t.inverse)) how.invert = true;
    if (how.type === 'status') how.values = t.values;
    if (how.type === 'boolean' && !how.trueValues && !how.invert) return { type: 'copy' };
    return how;
  }
  if (t.type === 'list') return { type: f.kind === 'list' ? 'copy' : 'wrap' };
  if (f.kind === 'list') return { type: t.concept === 'tags' || t.concept === 'description' ? 'join' : 'first' };
  if (t.type === 'text' && typeof f.example === 'number') return { type: 'text' };
  return { type: 'copy' };
}
function howLabel(how) {
  if (!how) return '';
  switch (how.type) {
    case 'copy': return 'Copy';
    case 'text': return 'Copy as text';
    case 'number': return 'Convert to a number';
    case 'boolean': return how.invert ? 'True when not blocked' : 'Convert to true/false';
    case 'status': return 'Turn into ' + (how.values ? `${JSON.stringify(how.values.true)} or ${JSON.stringify(how.values.false)}` : 'a status');
    case 'language': return 'Text in ' + how.lang;
    case 'translations': return 'All languages';
    case 'first': return 'First item';
    case 'join': return 'Join into one text';
    case 'wrap': return 'Put in a list';
    case 'fixed': return 'Fixed value ' + JSON.stringify(how.value);
    case 'hexId': return 'Stable id made from it';
    case 'uuid': return 'Stable UUID made from it';
    case 'cents': return 'Amount in cents';
    case 'fromCents': return 'From cents to an amount';
    default: return how.type;
  }
}
/** The conversions offered in the mapping table, per target type. */
function howOptions(t) {
  const base = ['copy', 'text', 'number', 'first', 'join', 'wrap'];
  const by = {
    text: ['copy', 'text', 'language', 'first', 'join'], number: ['copy', 'number', 'fromCents'], boolean: ['copy', 'boolean'], status: ['status'],
    list: ['wrap', 'copy'], translations: ['translations', 'copy'], localized: ['translations', 'copy'], akeneoLocalized: ['translations', 'copy'],
    akeneo: ['copy', 'language', 'first'], akeneoPrice: ['copy', 'number'], id32: ['hexId', 'copy'], uuid: ['uuid', 'copy'], cents: ['cents', 'copy'], json: ['copy']
  };
  return by[t && t.type] || base;
}

/* ---------- the mapping ---------- */
function parseRecord(text) {
  if (!text || typeof text !== 'string' || !text.trim()) return null;
  try { const v = JSON.parse(text); return v && typeof v === 'object' ? (Array.isArray(v) ? v[0] || null : v) : null; } catch { return null; }
}
function exampleRecord(library, id, entity) {
  const s = schemaOf(library, id, entity);
  return s && s.read && s.read.example ? structuredClone(s.read.example) : null;
}
function requiredOf(library, route) {
  const o = library && typeof library.outgoingFor === 'function' ? library.outgoingFor(route.target, route.entity) : null;
  return o ? o.required || [] : [];
}
function schemaOf(library, id, entity) {
  const own = library && typeof library.schema === 'function' ? library.schema(id, entity) : null;
  return own || (SCHEMAS[id] && SCHEMAS[id][entity]) || null;
}

/**
 * Fill in the mapping for a route.
 *   record    the source record to map from (default: the library's example of the source)
 *   language  the language for targets that take one text ('en' finds en-GB, en_US, ...)
 *   keep      rows to keep as they are (the developer's own changes), by target path
 */
function autoMap({ library, route, record, language, keep, recordFrom } = {}) {
  const entity = route.entity;
  const src = library.connector(route.source), tgt = library.connector(route.target);
  const sSchema = schemaOf(library, route.source, entity), tSchema = schemaOf(library, route.target, entity);
  const rec = record || (sSchema && sSchema.read && sSchema.read.example) || null;
  const fields = sourceFields({ record: rec, schema: sSchema, entity });
  const targets = targetFields({ schema: tSchema, entity, connector: tgt, required: requiredOf(library, route) });
  const langs = [...new Set(fields.filter((f) => f.kind === 'multilingual').flatMap((f) => f.langs))];
  const lang = language || (langs.find((l) => /^en/i.test(l)) ? 'en' : langs[0] ? langs[0] : 'en');
  const kept = new Map((keep || []).map((r) => [r.target, r]));

  const rows = [];
  for (const t of targets) {
    if (kept.has(t.path)) { rows.push(kept.get(t.path)); continue; }
    const m = (t.concept || t.lookupOf || !t.default) ? bestSource(t, fields) : null;
    const base = { target: t.path, required: t.required, type: t.type };
    if (m && t.lookupOf) {
      rows.push({ ...base, source: m.f.path, how: { type: 'copy' }, needsLookup: true, status: 'decision', confidence: 'check', from: fromOf(m.f), note: t.note || `This field wants an id: add a lookup that finds it by ${m.f.path}.` });
      continue;
    }
    if (m) {
      const how = chooseHow(m.f, t, m.concept, lang);
      // Some target fields always need a person's eye (an id from another system, a status with its own values).
      const confidence = t.check ? 'check' : confidenceOf(m.score);
      rows.push({ ...base, source: m.f.path, how, status: confidence === 'check' ? 'decision' : 'mapped', confidence, from: fromOf(m.f),
        note: [t.note, confidence === 'check' && !t.check ? 'Check this match: the names are only alike.' : '', m.f.lookup ? `From the lookup ${m.f.lookup}.` : ''].filter(Boolean).join(' ') });
      continue;
    }
    if (t.default !== undefined) {
      rows.push({ ...base, source: '', how: { type: 'fixed', value: t.default }, status: 'mapped', confidence: 'default', note: t.note || 'A default value; change it if needed.' });
      continue;
    }
    if (t.required) rows.push({ ...base, source: '', how: null, status: 'gap', confidence: '', note: t.note || 'Required: choose a source field or a fixed value.' });
  }
  for (const r of keep || []) if (!rows.some((x) => x.target === r.target)) rows.push(r);
  rows.forEach((r) => { r.transform = r.how ? howLabel(r.how) : ''; });

  const usedLookups = new Set(rows.filter((r) => r.source && r.status !== 'gap').map((r) => (fields.find((f) => f.path === r.source) || {}).lookup).filter(Boolean));
  const lookups = ((sSchema && sSchema.read && sSchema.read.lookups) || []).filter((l) => usedLookups.has(l.as)).map((l) => structuredClone(l));
  const plan = {
    ...texts({ library, route, rows, lookups, langs, lang, fields, src, tgt, sSchema, tSchema }),
    mapping: rows,
    lookups,
    auto: {
      origin: 'library', at: new Date().toISOString(), language: lang, languages: langs,
      recordFrom: recordFrom || (record ? 'sample' : 'example'),
      sourceFields: fields.map((f) => ({ path: f.path, name: (meaningful(f.names).pop() || f.names[f.names.length - 1] || f.path), example: short(f.example), kind: f.kind, lookup: f.lookup, concept: f.concepts[0] ? f.concepts[0].id : null })),
      targetFields: targets.map((t) => ({ path: t.path, type: t.type, required: t.required, label: t.label || ((CONCEPTS[entity] || {})[t.concept] || {}).label || null, note: t.note || null, ref: Boolean(t.ref), default: t.default, lookupOf: t.lookupOf || null, options: howOptions(t) })),
      genericSource: !(sSchema && sSchema.read), genericTarget: !(tSchema && tSchema.write),
      sourceNote: (sSchema && sSchema.read && sSchema.read.note) || null
    }
  };
  addPreviews(plan, rec, { library, route });
  return plan;
}
function fromOf(f) {
  const o = { kind: f.kind };
  if (f.kind === 'multilingual') Object.assign(o, { format: f.format, langKey: f.langKey, valueKey: f.valueKey, langs: f.langs });
  if (f.list) o.list = f.list.path;
  return o;
}

/* ---------- the functional answer, the build steps, the questions ---------- */
function texts({ library, route, rows, lookups, langs, lang, src, tgt, sSchema, tSchema }) {
  const entity = route.entity, one = ONE[entity] || 'record', many = entity;
  const sName = src ? src.name : route.source, tName = tgt ? tgt.name : route.target;
  const platform = library.platform ? library.platform(route.platform) : { id: 'any' };
  const counts = { mapped: rows.filter((r) => r.status === 'mapped').length, decision: rows.filter((r) => r.status === 'decision').length, gap: rows.filter((r) => r.status === 'gap').length };
  const keyLike = (r) => r.source && r.status !== 'gap' && !r.needsLookup && /(^|\.)(key|sku|code|number|id|productNumber|ExternalId|customer_number|order_number|No|Product ID)$/i.test(r.target.replace(/\[[^\]]*\]/g, ''));
  const keyRow = rows.find((r) => r.required && keyLike(r)) || rows.find(keyLike) || rows.find((r) => r.required && r.source && r.status !== 'gap');
  const single = rows.filter((r) => r.how && r.how.type === 'language');
  const multi = rows.filter((r) => r.how && r.how.type === 'translations');
  const refs = rows.filter((r) => { const t = (tSchema && tSchema.write || []).find((w) => w[0] === r.target); return t && t[3] && t[3].ref; }).map((r) => r.target);
  const inc = library.incomingFor ? library.incomingFor(route.source, entity) : src && src.setup && src.setup.incoming;
  const out = library.outgoingFor ? library.outgoingFor(route.target, entity) : tgt && tgt.setup && tgt.setup.outgoing;
  const pagingText = inc ? ({ cursor: 'following the cursor', nextLink: 'following the next link', page: 'page by page', offset: 'page by page', linkHeader: 'following the Link header', none: 'in one call' }[inc.paging && inc.paging.type] || 'page by page') : '';
  const summary = `Every ${one} in ${sName} becomes one ${one} in ${tName}` + (keyRow ? `, with ${keyRow.source} as its key (${keyRow.target}).` : '.') +
    ` The library filled ${counts.mapped} of ${rows.length} target fields` + (counts.decision ? `; ${plural(counts.decision, 'row needs', 'rows need')} a check` : '') +
    (counts.gap ? `, and ${plural(counts.gap, 'required field has', 'required fields have')} no source yet.` : '.');
  const functional = [
    { topic: 'What is synced', answer: `${many[0].toUpperCase() + many.slice(1)} are read from ${sName}` + (inc ? ` ${pagingText}` : '') + '.' + (lookups.length ? ' ' + lookups.map((l) => l.note || `Each record is completed with a lookup (${l.as}).`).join(' ') : '') },
    { topic: 'Key', answer: keyRow ? `${tName} gets ${keyRow.source} in ${keyRow.target}, so the same ${one} is found again on the next run instead of being created twice.` : `Choose the field that identifies a ${one} in both systems.` },
    langs.length ? { topic: 'Languages', answer: (single.length ? `${single.map((r) => r.target).join(', ')} take${single.length === 1 ? 's' : ''} the ${single[0].how.lang} text${langs.length > 1 ? ', or the first language that has text' : ''}. ` : '') + (multi.length ? `${multi.map((r) => r.target).join(', ')} get${multi.length === 1 ? 's' : ''} every language that has text. ` : '') + 'Empty languages are left out.' } : null,
    { topic: 'When data is missing', answer: 'A required field without a value stops that record with a message that names the field. Optional fields without a value are left out, so the target keeps what it has.' },
    refs.length ? { topic: 'Reference data', answer: `${refs.join(', ')} must already exist in ${tName}: the mapping sends their codes, it does not create them.` } : null
  ].filter(Boolean);
  const alumio = platform.id === 'alumio';
  const steps = [
    { title: `Read ${many} from ${sName}`, detail: inc ? `${inc.request.method} ${inc.request.path}, ${pagingText}${inc.itemsPath ? `, items at ${inc.itemsPath}` : ''}.` + (alumio ? ' In Alumio: an HTTP Subscriber on the source connection.' : '') : `The library has no list call for ${sName}: set it on the Incoming tab.` },
    ...lookups.map((l) => ({ title: `Look up ${l.as}`, detail: `GET ${l.path}${l.query && Object.keys(l.query).length ? '?' + Object.entries(l.query).map(([k, v]) => `${k}=${v}`).join('&') : ''}, kept under "${l.as}".` + (alumio ? ' In Alumio: Merge transformer output with an HTTP request.' : '') })),
    { title: 'Build the payload', detail: `Set values with ${plural(rows.filter((r) => r.status !== 'gap' && !r.needsLookup).length, 'field')} from the mapping` + (multi.length ? ', and a script per text that has translations' : '') + '. Required fields stop the record when they are empty; optional ones are left out.' },
    { title: `Send to ${tName}`, detail: out ? `${out.request.method} ${out.request.path}.` + (alumio ? ' In Alumio: an HTTP Publisher with &{Payload} as the request parameters.' : '') : `The library has no write call for ${tName}: set it on the Outgoing tab.` },
    { title: 'Test', detail: 'Run the transformer tester on one record, a dry run on three, then send one record for real.' }
  ];
  const prerequisites = [
    ...refs.map((r) => `The values of ${r} must exist in ${tName} first.`),
    ...lookups.filter((l) => /\{[A-Za-z]/.test(l.path.replace(/&\{[^}]*\}/g, ''))).map((l) => `Fill in ${(l.path.match(/(?<!&)\{[A-Za-z][\w.-]*\}/g) || []).join(', ')} in the lookup ${l.as} on the Route tab.`),
    sSchema && sSchema.read && sSchema.read.note ? `${sName}: ${sSchema.read.note}` : null
  ].filter(Boolean);
  const questions = [
    ...rows.filter((r) => r.status === 'gap').map((r) => `Which source field or fixed value fills ${r.target}?`),
    ...rows.filter((r) => r.needsLookup).map((r) => `How is ${r.target} found: a lookup by ${r.source}, or a stored table of ids?`),
    ...rows.filter((r) => r.confidence === 'check' && !r.needsLookup).map((r) => `Is ${r.source} the right source for ${r.target}?`),
    langs.length > 1 && single.length ? `Which language should ${single.map((r) => r.target).join(', ')} use? Now: ${lang}.` : null
  ].filter(Boolean).slice(0, 12);
  if (!rows.length) questions.unshift(`The library has no field list for ${tName} ${many}: add the target fields or paste a sample.`);
  return { summary, functional, steps, prerequisites, questions };
}

/* ---------- from the mapping to route steps ---------- */
function parseTarget(path) {
  const out = [];
  for (const part of String(path).split('.')) {
    const m = /^([^[\]]+)(?:\[([^\]]*)\])?$/.exec(part);
    if (!m) return null;
    out.push({ key: m[1] });
    if (m[2] === undefined) continue;
    if (m[2] === '') out.push({ proj: true });
    else if (/^\d+$/.test(m[2])) out.push({ index: Number(m[2]) });
    else { const kv = /^([A-Za-z_]\w*)=(.+)$/.exec(m[2]); if (!kv) return null; out.push({ keyed: kv[1], value: kv[2] }); }
  }
  return out;
}

/* Scripts the route uses: plain functions, so the dashboard's preview runs the same code. */
function translationsScript(data, o) {
  var pairs = [];
  if (Array.isArray(data)) {
    for (var i = 0; i < data.length; i++) { var e = data[i] || {}; if (e[o.valueKey]) pairs.push([String(e[o.langKey] || ''), e[o.valueKey]]); }
  } else if (data && typeof data === 'object') {
    for (var k in data) if (data[k]) pairs.push([k, data[k]]);
  } else if (typeof data === 'string' && data) pairs.push([o.lang || 'en', data]);
  var AK = { en: 'en_US', nl: 'nl_NL', de: 'de_DE', fr: 'fr_FR', es: 'es_ES', it: 'it_IT', sv: 'sv_SE', da: 'da_DK', fi: 'fi_FI', pl: 'pl_PL', pt: 'pt_PT', cs: 'cs_CZ' };
  var two = function (l) { return String(l).slice(0, 2).toLowerCase(); };
  var akeneo = function (l) { var m = /^([a-z]{2})[-_]([a-z]{2})$/i.exec(l); return m ? m[1].toLowerCase() + '_' + m[2].toUpperCase() : (AK[two(l)] || l); };
  var seen = {}, list = [], obj = {};
  for (var j = 0; j < pairs.length; j++) {
    var l = pairs[j][0], v = pairs[j][1];
    var key = o.format === 'lang2' || o.format === 'object' ? two(l) : o.format === 'akeneo' ? akeneo(l) : l;
    if (seen[key]) continue;
    seen[key] = true;
    if (o.format === 'object') obj[key] = v;
    else if (o.format === 'akeneo') list.push({ locale: key, scope: null, data: v });
    else list.push({ lang: key, value: v });
  }
  if (o.format === 'object') return Object.keys(obj).length ? obj : null;
  return list.length ? list : null;
}
function hexIdScript(data) {
  if (data === null || data === undefined || data === '') return null;
  var s = String(data), out = '';
  for (var seed = 0; seed < 4; seed++) {
    var h = (0x811c9dc5 ^ Math.imul(seed + 1, 0x9e3779b1)) >>> 0;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    out += ('00000000' + h.toString(16)).slice(-8);
  }
  return out;
}
function uuidScript(data) {
  if (data === null || data === undefined || data === '') return null;
  var s = String(data), x = '';
  for (var seed = 0; seed < 4; seed++) {
    var h = (0x811c9dc5 ^ Math.imul(seed + 1, 0x9e3779b1)) >>> 0;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    x += ('00000000' + h.toString(16)).slice(-8);
  }
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-4' + x.slice(13, 16) + '-' + ((parseInt(x[16], 16) & 3) | 8).toString(16) + x.slice(17, 20) + '-' + x.slice(20, 32);
}
function centsScript(data) { return data === null || data === undefined || data === '' || isNaN(Number(data)) ? null : Math.round(Number(data) * 100); }
function fromCentsScript(data) { return data === null || data === undefined || data === '' || isNaN(Number(data)) ? null : Number(data) / 100; }
function cleanupScript(data) {
  var KEEP = { locale: true, scope: true };
  function clean(v) {
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length; i++) { var c = clean(v[i]); if (c !== undefined) out.push(c); }
      return out.length ? out : undefined;
    }
    if (v && typeof v === 'object') {
      var o = {}, had = ('value' in v) || ('data' in v);
      for (var k in v) { var x = clean(v[k]); if (x !== undefined) o[k] = x; else if (KEEP[k] && v[k] === null) o[k] = null; }
      if (had && !('value' in o) && !('data' in o)) return undefined;
      return Object.keys(o).length ? o : undefined;
    }
    return v === null || v === undefined || v === '' ? undefined : v;
  }
  if (data.Payload !== undefined) data.Payload = clean(data.Payload) || {};
  delete data._map;
  return data;
}
const SCRIPTS = { translations: translationsScript, hexId: hexIdScript, uuid: uuidScript, cents: centsScript, fromCents: fromCentsScript };
const SCRIPT_LABEL = { translations: 'Translations for', hexId: 'Stable id for', uuid: 'Stable UUID for', cents: 'Amount in cents for', fromCents: 'Amount from cents for' };

/** The JMESPath expression for a row whose value is not a script. */
function rowExpr(src, how, from) {
  const w = paren(src);
  switch (how.type) {
    case 'copy': case 'wrap': return src;
    case 'text': return `${w} && to_string(${w})`;
    case 'number': return `to_number(${w})`;
    case 'first': return `${w}[0]`;
    case 'join': return `${w} && join(', ', ${w})`;
    case 'language': {
      const f = from || {};
      if (f.format === 'akeneo') return `(${w}[?locale==${lit(how.lang)}].data | [0]) || ${w}[0].data`;
      if (f.format === 'pairs') return `(${w}[?${quoteKey(f.langKey)}==${lit(how.lang)}].${quoteKey(f.valueKey)} | [0]) || ${w}[0].${quoteKey(f.valueKey)}`;
      return `${w}.${JSON.stringify(String(how.lang))} || ${w} && values(${w})[0]`;
    }
    case 'boolean': {
      const b = how.trueValues ? `${w} && contains(${lit(how.trueValues)}, ${w})` : w;
      return how.invert ? `!(${b})` : b;
    }
    case 'status': {
      const b = how.trueValues ? `${w} && contains(${lit(how.trueValues)}, ${w})` : w;
      const v = how.values || { true: true, false: false };
      const [yes, no] = how.invert ? [v.false, v.true] : [v.true, v.false];
      return `(${b}) && ${lit(yes)} || ${lit(no)}`;
    }
    default: return src;
  }
}
/** Put a value in the shape the target type needs. */
function pack(v, t, how, lang, from) {
  const scripted = how.type === 'translations';
  switch (t.type) {
    case 'list':
      if (how.type === 'fixed') return Array.isArray(v) ? v : [v];
      return how.type === 'copy' && from && from.kind === 'list' ? v : [v];
    case 'akeneo': return [{ locale: null, scope: null, data: v }];
    case 'akeneoPrice': return [{ locale: null, scope: null, data: [{ amount: v, currency: t.currency || 'EUR' }] }];
    case 'akeneoLocalized': return scripted ? v : [{ locale: translationsScript({ [lang]: 'x' }, { format: 'akeneo' })[0].locale, scope: null, data: v }];
    case 'localized': return scripted ? v : { [two(lang)]: v };
    case 'translations': return scripted ? v : [{ lang: t.format === 'lang2' || !t.format ? two(lang) : lang, value: v }];
    default: return v;
  }
}
/** A row written by the assistant has a text such as "Copy per language" instead of a conversion. */
function inferHow(m, t) {
  const tr = String(m.transform || '').trim();
  const fixed = /^fixed value\s+(.+)$/i.exec(tr);
  if (!m.source) {
    if (!fixed) return null;
    const x = fixed[1].trim();
    try { return { type: 'fixed', value: JSON.parse(x) }; } catch { return { type: 'fixed', value: x }; }
  }
  if (/wrap in a list|put in a list/i.test(tr)) return { type: 'wrap' };
  if (/per language|translat|all languages/i.test(tr)) return t && ['translations', 'localized', 'akeneoLocalized'].includes(t.type) ? { type: 'translations' } : { type: 'copy' };
  if (/as text/i.test(tr)) return { type: 'text' };
  if (/to a number|as a number/i.test(tr)) return { type: 'number' };
  return { type: 'copy' };
}
function targetIndex(library, route) {
  const s = schemaOf(library, route.target, route.entity);
  const list = s && s.write ? targetFields({ schema: s }) : [];
  return Object.fromEntries(list.map((t) => [t.path, t]));
}

/**
 * The route steps for a mapping: lookups (with a check that they found something), scripts,
 * one Set values step and a cleanup. Returns the steps and what could not be built.
 * With preview: true every value is optional, so a missing value never stops the run.
 */
function buildChain(plan, { library, route, preview = false } = {}) {
  const targets = targetIndex(library, route);
  const lang = (plan.auto && plan.auto.language) || 'en';
  const steps = [], scripts = [], notAutomatic = [];
  const payload = { children: new Map() }, root = { children: new Map() }, projections = new Map();
  let n = 0;

  for (const l of plan.lookups || []) {
    const step = { type: 'mergeLookup', label: `Look up ${l.as} (from the mapping)`, connector: l.connector || 'source', request: { method: 'GET', path: l.path }, as: l.as };
    if (l.query && Object.keys(l.query).length) step.request.query = l.query;
    if (l.pick) step.pick = l.pick;
    steps.push(step);
    if (l.ensure) steps.push({ type: 'filter', label: `Stop when the lookup ${l.as} found nothing (from the mapping)`, condition: l.ensure.condition, onFalse: 'fail', message: l.ensure.message });
  }

  for (const m of plan.mapping || []) {
    if (m.status === 'gap') { notAutomatic.push(`${m.target}: no source`); continue; }
    if (m.needsLookup) { notAutomatic.push(`${m.target}: needs a lookup that turns ${m.source} into an id`); continue; }
    const t = targets[m.target] || { path: m.target, type: m.type || 'text' };
    const segs = parseTarget(m.target);
    if (!segs) { notAutomatic.push(`${m.target}: not a field path, add it by hand`); continue; }
    const how = m.how || inferHow(m, t);
    if (!how || (how.type === 'fixed' && (how.value === '' || how.value === undefined))) { notAutomatic.push(`${m.target}: the fixed value is still to choose`); continue; }
    if (how.type !== 'fixed' && !m.source) { notAutomatic.push(`${m.target}: no source`); continue; }
    const required = Boolean(m.required) && !preview;
    const opt = (e) => (required ? e : `not_null(${paren(e)}, '')`);

    // One entry per item of a source list (order lines).
    const pi = segs.findIndex((s) => s.proj);
    if (pi >= 0) {
      const listPath = segs.slice(0, pi).map((s) => s.key).join('.');
      const rel = segs.slice(pi + 1).map((s) => s.key);
      const g = projections.get(listPath) || { rows: [], required: false };
      g.required = g.required || required;
      if (how.type === 'fixed') g.rows.push({ rel, value: lit(how.value) });
      else {
        const list = (m.from && m.from.list) || (/^(.*?)\[0\]\./.exec(m.source) || [])[1];
        if (!list || !m.source.startsWith(list + '[0].') || SCRIPTS[how.type]) { notAutomatic.push(`${m.target}: the source is not a field of a list item, add it by hand`); continue; }
        if (g.list && g.list !== list) { notAutomatic.push(`${m.target}: comes from another list (${list}) than the other lines (${g.list})`); continue; }
        g.list = list;
        g.rows.push({ rel, value: rowExpr(m.source.slice(list.length + 4), how, m.from) });
      }
      projections.set(listPath, g);
      continue;
    }

    let value;
    if (how.type === 'fixed') value = how.value;
    else if (SCRIPTS[how.type]) {
      const id = 'f' + (++n);
      const opts = how.type === 'translations' ? { format: t.type === 'localized' ? 'object' : t.type === 'akeneoLocalized' ? 'akeneo' : t.format || 'lang2', langKey: (m.from && m.from.langKey) || 'lang', valueKey: (m.from && m.from.valueKey) || 'value', lang } : null;
      const fn = SCRIPTS[how.type];
      scripts.push({
        type: 'script', label: `${SCRIPT_LABEL[how.type]} ${m.target} (from the mapping)`, source: '&{' + opt(m.source) + '}',
        code: `return (${fn.toString()})(data${opts ? ', ' + JSON.stringify(opts) : ''});`, destination: '_map.' + id,
        ...(preview ? { _fn: (d) => fn(d, opts) } : {})
      });
      value = '&{' + opt('_map.' + id) + '}';
    } else value = '&{' + opt(rowExpr(m.source, how, m.from)) + '}';
    insert(t.root ? root : payload, segs, pack(value, t, how, lang, m.from), t.with);
  }

  for (const [listPath, g] of projections) {
    if (!g.list) continue;
    const hash = (rows) => {
      const tree = {};
      for (const r of rows) { let o = tree; r.rel.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; }); o[r.rel[r.rel.length - 1]] = r.value; }
      const ser = (o) => '{' + Object.entries(o).map(([k, v]) => `${quoteKey(k)}: ${typeof v === 'string' ? v : ser(v)}`).join(', ') + '}';
      return ser(tree);
    };
    const e = `${paren(g.list)}[].${hash(g.rows)}`;
    insert(payload, parseTarget(listPath), '&{' + (g.required ? e : `not_null(${e}, \`[]\`)`) + '}');
  }

  const values = {};
  emit(payload, 'Payload.', values);
  emit(root, '', values);
  steps.push(...scripts);
  steps.push({ type: 'setValues', label: 'Build the payload (from the mapping)', values });
  steps.push({ type: 'script', label: 'Leave out empty values (from the mapping)', code: `return (${cleanupScript.toString()})(data);`, ...(preview ? { _fn: cleanupScript } : {}) });
  return { steps, notAutomatic, fields: Object.keys(values).length };
}
function insert(tree, segs, value, withKeys) {
  let node = tree;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], last = i === segs.length - 1;
    if (s.key !== undefined) {
      const next = segs[i + 1];
      if (last) { node.children.set(s.key, { leaf: true, value }); return; }
      let child = node.children.get(s.key);
      if (next && (next.index !== undefined || next.keyed !== undefined)) {
        if (!child || !child.items) { child = { items: [] }; node.children.set(s.key, child); }
      } else if (!child || !child.children) { child = { children: new Map() }; node.children.set(s.key, child); }
      node = child;
    } else if (s.index !== undefined || s.keyed !== undefined) {
      let item = node.items.find((x) => (s.index !== undefined ? x.index === s.index : x.keyed === s.keyed && x.value === s.value));
      if (!item) { item = { index: s.index, keyed: s.keyed, value: s.value, with: withKeys, node: { children: new Map() } }; node.items.push(item); }
      node = item.node;
      if (last) return;
    }
  }
}
function materialize(n) {
  if (n.leaf) return n.value;
  if (n.items) return n.items.sort((a, b) => (a.index || 0) - (b.index || 0)).map((it) => ({ ...(it.keyed ? { [it.keyed]: it.value } : {}), ...(it.with || {}), ...materialize(it.node) }));
  const o = {};
  for (const [k, c] of n.children) o[k] = materialize(c);
  return o;
}
function emit(tree, prefix, out) {
  for (const [k, c] of tree.children) {
    if (c.children && !c.leaf) emit(c, prefix + k + '.', out);
    else out[prefix + k] = materialize(c);
  }
}

/* ---------- previews: the result of every row on the record, computed here without the engine ---------- */
function readTarget(data, path, isRoot) {
  const segs = parseTarget(path);
  if (!segs) return undefined;
  let cur = isRoot ? data : data && data.Payload;
  const walk = (v, i) => {
    if (v === undefined || v === null || i >= segs.length) return v;
    const s = segs[i];
    if (s.key !== undefined) return walk(v[s.key], i + 1);
    if (!Array.isArray(v)) return undefined;
    if (s.index !== undefined) return walk(v[s.index], i + 1);
    if (s.keyed !== undefined) return walk(v.find((x) => x && String(x[s.keyed]) === s.value), i + 1);
    if (s.proj) return v.map((x) => walk(x, i + 1));
    return undefined;
  };
  return walk(cur, 0);
}
/** Run the mapping's scripts and Set values on a record, without the engine and without lookups. */
function runPreview(plan, record, ctx) {
  const errors = {};
  let data = structuredClone(record);
  let chain;
  try { chain = buildChain(plan, { ...ctx, preview: true }); } catch (e) { chain = { steps: [] }; }
  for (const s of chain.steps) {
    try {
      if (s.type === 'script' && s._fn) {
        if (s.destination) setPath(data, s.destination, s._fn(s.source ? resolve(s.source, data, { strict: false }) : data));
        else data = s._fn(data);
      } else if (s.type === 'setValues') {
        for (const [p, tpl] of Object.entries(s.values)) {
          try { setPath(data, p, resolve(tpl, data, { strict: false })); } catch (e) { errors[p] = e.message; }
        }
      }
    } catch (e) { errors[s.label] = e.message; }
  }
  return { data, errors };
}
/** The request the target would get for a record: method, path and body. Nothing is sent. */
function requestPreview(plan, record, ctx, outgoing) {
  if (!record || typeof record !== 'object' || !outgoing || !outgoing.request) return null;
  const { data, errors } = runPreview(plan, record, ctx);
  try {
    const req = resolve({ method: outgoing.request.method, path: outgoing.request.path, body: outgoing.request.body === undefined ? '&{Payload}' : outgoing.request.body }, data, { strict: false });
    return { method: req.method || 'POST', path: req.path, body: req.body, errors: Object.values(errors) };
  } catch (e) { return { error: e.message }; }
}
function addPreviews(plan, record, ctx) {
  if (!record || typeof record !== 'object') { (plan.mapping || []).forEach((r) => { r.example = undefined; r.preview = undefined; }); return plan; }
  const { data, errors } = runPreview(plan, record, ctx);
  const targets = targetIndex(ctx.library, ctx.route);
  for (const r of plan.mapping || []) {
    r.example = r.source ? short(safeSearch(record, r.source)) : undefined;
    const t = targets[r.target];
    const v = readTarget(data, r.target, t && t.root);
    r.preview = v === undefined ? null : short(v);
    const err = Object.entries(errors).find(([p]) => p.endsWith(r.target.split(/[.[]/)[0]));
    r.previewError = err ? err[1] : undefined;
  }
  return plan;
}
function safeSearch(data, expr) { try { return jmespath.search(data, expr); } catch { return undefined; } }

/**
 * Change rows of a saved mapping (the developer's edits in the table, or the assistant's).
 *   { target, source }        another source field; the conversion is chosen again
 *   { target, how }           another conversion, e.g. {type: 'language', lang: 'nl-NL'}
 *   { target, value }         a fixed value
 *   { target, add: true }     add a target field from the target's field list
 *   { target, remove: true }  leave the target field out (required fields become "no source")
 *   language                  the language for every row that takes one language
 */
function editRows(plan, changes, { library, route, record, language }) {
  const entity = route.entity;
  const sSchema = schemaOf(library, route.source, entity), tSchema = schemaOf(library, route.target, entity);
  const fields = sourceFields({ record, schema: sSchema, entity });
  const targets = targetFields({ schema: tSchema, entity, connector: library.connector(route.target), required: requiredOf(library, route) });
  const tOf = (p) => targets.find((t) => t.path === p) || { path: p, type: 'text', required: false };
  const rows = plan.mapping.map((r) => ({ ...r }));
  for (const c of changes || []) {
    if (!c || typeof c.target !== 'string' || !c.target.trim()) throw new Error('Each change needs the target field.');
    const target = c.target.trim();
    if (!parseTarget(target)) throw new Error(`"${target}" is not a field path.`);
    const t = tOf(target);
    let i = rows.findIndex((r) => r.target === target);
    if (c.remove) {
      if (i < 0) continue;
      if (rows[i].required) rows[i] = { target, required: true, type: t.type, source: '', how: null, status: 'gap', confidence: '', note: 'Required: choose a source field or a fixed value.', edited: true };
      else rows.splice(i, 1);
      continue;
    }
    if (i < 0) {
      rows.push({ target, required: t.required, type: t.type, source: '', how: null, status: 'gap', confidence: '', note: t.note || '' });
      i = rows.length - 1;
      if (c.add && c.source === undefined && c.value === undefined && c.how === undefined) {
        const m = bestSource(t, fields);
        if (m) Object.assign(rows[i], { source: m.f.path, how: chooseHow(m.f, t, m.concept, language), status: 'mapped', confidence: confidenceOf(m.score), from: fromOf(m.f) });
        else if (t.default !== undefined) Object.assign(rows[i], { how: { type: 'fixed', value: t.default }, status: 'mapped', confidence: 'default' });
      }
    }
    const r = rows[i];
    if (c.value !== undefined) Object.assign(r, { source: '', how: { type: 'fixed', value: c.value }, status: 'mapped', confidence: 'set', needsLookup: false, from: undefined });
    if (c.source !== undefined) {
      const src = String(c.source || '').trim();
      if (!src) Object.assign(r, { source: '', how: null, status: r.required ? 'gap' : 'gap', confidence: '', from: undefined });
      else {
        try { jmespath.compile(src); } catch (e) { throw new Error(`"${src}" is not a valid JMESPath path: ${e.message}`); }
        const f = fields.find((x) => x.path === src) || { path: src, names: src.split('.'), example: record ? safeSearch(record, src) : null, kind: 'value', concepts: [] };
        if (f.kind === 'value' && f.example && typeof f.example === 'object') f.kind = isLangObject(f.example) ? 'multilingual' : Array.isArray(f.example) ? 'list' : 'value';
        if (f.kind === 'multilingual' && !f.format) Object.assign(f, { format: 'object', langs: Object.keys(f.example) });
        const c0 = f.concepts && f.concepts[0];
        Object.assign(r, { source: src, how: c.how || chooseHow(f, t, c0, language || (plan.auto && plan.auto.language)), status: 'mapped', confidence: 'set', needsLookup: false, from: fromOf(f) });
      }
    } else if (c.how !== undefined) {
      if (!c.how || typeof c.how.type !== 'string') throw new Error('how needs a type, e.g. {"type": "copy"}.');
      r.how = c.how;
      if (c.how.type === 'fixed') r.source = '';
      r.status = r.source || c.how.type === 'fixed' ? 'mapped' : 'gap';
      r.confidence = 'set';
    }
    r.edited = true;
  }
  if (language) {
    for (const r of rows) if (r.how && r.how.type === 'language') { const f = fields.find((x) => x.path === r.source); r.how = { ...r.how, lang: pickLang(f, language) }; }
  }
  rows.forEach((r) => { r.transform = r.how ? howLabel(r.how) : ''; if (r.how && r.how.type === 'status' && !r.how.values) r.how.values = tOf(r.target).values; });
  return rows;
}

/* ---------- every route at once ---------- */
function catalog(library, entity) {
  const all = library.connectors();
  const sources = all.filter((c) => c.can.includes('source')), targets = all.filter((c) => c.can.includes('target'));
  const cells = [];
  for (const s of sources) {
    for (const t of targets) {
      if (s.id === t.id) continue;
      const plan = autoMapFor(library, { source: s.id, target: t.id, entity, platform: 'alumio' });
      const rows = plan.mapping;
      cells.push({
        source: s.id, target: t.id, origin: plan.auto.origin,
        mapped: rows.filter((r) => r.status === 'mapped').length, decision: rows.filter((r) => r.status === 'decision').length, gap: rows.filter((r) => r.status === 'gap').length,
        required: rows.filter((r) => r.required).length, requiredFilled: rows.filter((r) => r.required && r.status !== 'gap').length,
        genericSource: plan.auto.genericSource, genericTarget: plan.auto.genericTarget
      });
    }
  }
  return { entity, sources: sources.map((c) => ({ id: c.id, name: c.name, role: c.role })), targets: targets.map((c) => ({ id: c.id, name: c.name, role: c.role })), cells };
}
/**
 * Complete a mapping that people wrote (the assistant, a reviewed example, the team's saved one):
 * the conversion of each row, the source and target field lists for the table, and the previews.
 */
function decorate(plan, { library, route, record, language, recordFrom, confidence } = {}) {
  const sSchema = schemaOf(library, route.source, route.entity);
  const rec = record || (sSchema && sSchema.read && sSchema.read.example) || null;
  const targets = targetIndex(library, route);
  const fields = sourceFields({ record: rec, schema: sSchema, entity: route.entity });
  plan.mapping = (plan.mapping || []).map((m) => {
    const t = targets[m.target];
    const f = fields.find((x) => x.path === m.source);
    const how = m.how !== undefined && m.how !== null ? m.how : inferHow(m, t);
    return { ...m, type: m.type || (t && t.type) || 'text', how, from: m.from || (f ? fromOf(f) : undefined), confidence: m.confidence || (m.status === 'gap' ? '' : confidence || 'set'), transform: m.transform || howLabel(how) };
  });
  const sides = autoMap({ library, route, record: rec, language, recordFrom }).auto;
  plan.auto = { ...sides, origin: (plan.auto && plan.auto.origin) || 'assistant', language: language || (plan.auto && plan.auto.language) || sides.language, savedAt: plan.auto && plan.auto.savedAt };
  plan.lookups = plan.lookups || [];
  addPreviews(plan, rec, { library, route });
  return plan;
}
/** The saved mapping for a route: the team's own, then a reviewed example, then the library's automatic one. */
function autoMapFor(library, route, { record, language, recordFrom } = {}) {
  const saved = typeof library.savedMapping === 'function' ? library.savedMapping(route) : null;
  if (saved) {
    const plan = structuredClone(saved.plan);
    plan.auto = { origin: saved.origin, language: plan.auto && plan.auto.language, savedAt: saved.savedAt };
    return decorate(plan, { library, route, record, language, recordFrom, confidence: saved.origin === 'team' ? 'team' : 'reviewed' });
  }
  const sSchema = schemaOf(library, route.source, route.entity);
  return autoMap({ library, route, record: record || (sSchema && sSchema.read && sSchema.read.example) || null, language, recordFrom });
}

module.exports = { autoMap, autoMapFor, decorate, buildChain, editRows, catalog, addPreviews, requestPreview, sourceFields, targetFields, recordFields, exampleRecord, parseRecord, howLabel, howOptions, inferHow, tokens, scoreNames, SCRIPTS };
