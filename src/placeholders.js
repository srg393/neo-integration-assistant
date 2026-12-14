'use strict';
/**
 * Placeholders: &{expression} with a JMESPath expression, as in Alumio.
 *
 *   resolve('&{Code.Value}', data)              -> "87110923"   (a single placeholder keeps its type)
 *   resolve('NDK-&{Code.Value}', data)          -> "NDK-87110923"
 *   resolve({ key: '&{Code.Value}', active: true }, data)   -> objects and lists are resolved deeply
 *
 * Differences from Alumio, on purpose:
 * - The expression ends at the matching "}", not the first one, so
 *   &{ {key: Code.Value} } and &{ Items[?a == `1`] } work.
 * - A path that finds nothing is an error by default (like Alumio's
 *   "Key X not found"). Add a fallback to allow empty: &{Description.Value || ''}.
 *   The error names the expression, so it is easy to find.
 */
const jmespath = require('jmespath');

class PlaceholderError extends Error {
  constructor(message, expression) { super(message); this.name = 'PlaceholderError'; this.expression = expression; }
}

/** Split a string into literal text and &{...} expressions, honouring nested braces and quotes. */
function parse(str) {
  const parts = [];
  let i = 0, text = '';
  while (i < str.length) {
    if (str[i] === '&' && str[i + 1] === '{') {
      let depth = 1, j = i + 2, quote = null;
      for (; j < str.length; j++) {
        const c = str[j];
        if (quote) { if (c === '\\') { j++; continue; } if (c === quote) quote = null; continue; }
        if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) break;
      }
      if (depth !== 0) throw new PlaceholderError(`Placeholder is not closed: ${str.slice(i, i + 60)}`, str.slice(i + 2));
      if (text) { parts.push({ text }); text = ''; }
      parts.push({ expr: str.slice(i + 2, j).trim() });
      i = j + 1;
    } else { text += str[i++]; }
  }
  if (text) parts.push({ text });
  return parts;
}

function evaluate(expr, data, { strict = true } = {}) {
  if (expr === '@' || expr === '') return data;
  let v;
  try { v = jmespath.search(data, expr); }
  catch (e) { throw new PlaceholderError(`Placeholder &{${expr}} is not valid JMESPath: ${e.message}`, expr); }
  if (v === null && strict) throw new PlaceholderError(`Placeholder &{${expr}} found nothing in the data. Add a fallback such as &{${expr} || ''} if it may be empty.`, expr);
  return v;
}

function resolveString(str, data, opts) {
  if (!str.includes('&{')) return str;
  const parts = parse(str);
  if (parts.length === 1 && parts[0].expr !== undefined) return evaluate(parts[0].expr, data, opts);
  return parts.map((p) => {
    if (p.text !== undefined) return p.text;
    const v = evaluate(p.expr, data, opts);
    return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }).join('');
}

function resolve(template, data, opts) {
  if (typeof template === 'string') return resolveString(template, data, opts);
  if (Array.isArray(template)) return template.map((t) => resolve(t, data, opts));
  if (template && typeof template === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(template)) out[resolveString(k, data, opts)] = resolve(v, data, opts);
    return out;
  }
  return template;
}

module.exports = { resolve, evaluate, parse, PlaceholderError };
