'use strict';
/**
 * Connect a system (the popup on the Integrate tab).
 *
 * The developer gives the base URI and the credentials. The values go straight into the
 * server's in-memory secret store; the connection only holds "secret:NAME". Then the
 * sign-in is found by trying, one reading call each:
 *   1. without signing in (to see how the check path answers when the sign-in is missing)
 *   2. the way the library documents for this system, when it knows it
 *   3. for a token: as a query parameter, then in the common headers, then the other usual ways
 *      for a user name and password: basic authentication
 *      for OAuth: the token request with the client id and secret in the body or in a header, as a form or as JSON
 * A try works when the call answers 2xx, or when the call without sign-in answered 401/403 and
 * this one answers something else below 500 (signed in; the check path itself may not exist).
 */
const { HttpConnector, setSecret } = require('../http');
const { fillIns, isReadOnly } = require('./project');

const KINDS = ['token', 'basic', 'oauth', 'oauthPassword', 'oauthRefresh'];
const NEEDS = {
  token: ['token'], basic: ['username', 'password'], oauth: ['clientId', 'clientSecret'],
  oauthPassword: ['clientId', 'clientSecret', 'username', 'password'], oauthRefresh: ['clientId', 'clientSecret', 'refreshToken']
};
const LABEL = { token: 'token or API key', username: 'user name', password: 'password', clientId: 'client id', clientSecret: 'client secret', refreshToken: 'refresh token' };
const OAUTH_TYPE = { oauth: 'oauthClientCredentials', oauthPassword: 'oauthPassword', oauthRefresh: 'oauthRefreshToken' };

function kindOf(auth) {
  switch (auth && auth.type) {
    case 'basic': return 'basic';
    case 'oauthClientCredentials': return 'oauth';
    case 'oauthPassword': return 'oauthPassword';
    case 'oauthRefreshToken': return 'oauthRefresh';
    default: return 'token';
  }
}

/** A sign-in in plain words, for the popup and the activity log. */
function describeAuth(a) {
  if (!a) return 'Not set';
  const where = (x) => (x.credentialsIn === 'header' ? 'client id and secret in a Basic header' : 'client id and secret in the body') + (x.bodyFormat === 'json' ? ', JSON' : ', form');
  switch (a.type) {
    case 'none': return 'No sign-in';
    case 'apiKeyQuery': return `Query parameter ${a.param}`;
    case 'apiKeyHeader': return `Header ${a.header}${a.prefix ? `: ${a.prefix.trim()} <token>` : ''}`;
    case 'bearer': return 'Header Authorization: Bearer <token>';
    case 'basic': return a.password === '' ? 'Basic authentication with the token as user name' : 'Basic authentication';
    case 'oauthClientCredentials': return `OAuth 2.0 client credentials (${where(a)})`;
    case 'oauthPassword': return `OAuth 2.0 password (${where(a)})`;
    case 'oauthRefreshToken': return `OAuth 2.0 refresh token (${where(a)})`;
    default: return a.type;
  }
}

/** Secret names: the library's names when the developer signs in the documented way, else NAME_TOKEN and so on. */
function secretNames(prefix, documented, kind) {
  const ref = (v) => (typeof v === 'string' && v.startsWith('secret:') ? v.slice(7) : null);
  const d = documented && documented.type !== 'none' && kindOf(documented) === kind ? documented : {};
  return {
    token: ref(d.value || d.token) || `${prefix}_TOKEN`,
    username: ref(d.username) || `${prefix}_USER`,
    password: ref(d.password) || `${prefix}_PASSWORD`,
    clientId: ref(d.clientId) || `${prefix}_CLIENT_ID`,
    clientSecret: ref(d.clientSecret) || `${prefix}_CLIENT_SECRET`,
    refreshToken: ref(d.refreshToken) || `${prefix}_REFRESH_TOKEN`
  };
}

/** The sign-ins to try, in order. */
function candidates(kind, n, documented, { tokenUrl, scope } = {}) {
  const list = [];
  const add = (auth) => { const k = JSON.stringify(auth); if (!list.some((x) => x.k === k)) list.push({ k, auth, label: describeAuth(auth) }); };
  const ref = (name) => 'secret:' + name;
  if (kind === 'token') {
    const t = ref(n.token);
    if (documented && ['apiKeyHeader', 'apiKeyQuery', 'bearer'].includes(documented.type)) {
      const d = { ...documented };
      if (d.type === 'bearer') d.token = t; else d.value = t;
      add(d);
    }
    for (const p of ['api_key', 'apikey', 'key', 'access_token', 'token']) add({ type: 'apiKeyQuery', param: p, value: t });
    add({ type: 'bearer', token: t });
    for (const h of ['X-API-Key', 'apikey', 'api-key', 'X-Auth-Token', 'Authorization']) add({ type: 'apiKeyHeader', header: h, value: t });
    add({ type: 'apiKeyHeader', header: 'Authorization', prefix: 'Token ', value: t });
    add({ type: 'apiKeyHeader', header: 'X-Shopify-Access-Token', value: t });
    add({ type: 'apiKeyHeader', header: 'Ocp-Apim-Subscription-Key', value: t });
    add({ type: 'basic', username: t, password: '' });
  } else if (kind === 'basic') {
    add({ type: 'basic', username: ref(n.username), password: ref(n.password) });
  } else {
    const type = OAUTH_TYPE[kind];
    const base = { type, tokenUrl, clientId: ref(n.clientId), clientSecret: ref(n.clientSecret) };
    if (scope) base.scope = scope;
    if (kind === 'oauthPassword') Object.assign(base, { username: ref(n.username), password: ref(n.password) });
    if (kind === 'oauthRefresh') base.refreshToken = ref(n.refreshToken);
    const variants = [];
    if (documented && documented.type === type) variants.push({ credentialsIn: documented.credentialsIn, bodyFormat: documented.bodyFormat });
    // A refresh token may only be good once, so it is only tried the documented way.
    if (kind !== 'oauthRefresh' || !variants.length) for (const ci of [undefined, 'header']) for (const bf of [undefined, 'json']) variants.push({ credentialsIn: ci, bodyFormat: bf });
    for (const v of kind === 'oauthRefresh' ? variants.slice(0, 1) : variants) {
      const a = { ...base };
      if (v.credentialsIn) a.credentialsIn = v.credentialsIn;
      if (v.bodyFormat) a.bodyFormat = v.bodyFormat;
      add(a);
    }
  }
  return list;
}

function pathWithQuery(t) {
  const q = t && t.query && Object.keys(t.query).length ? '?' + new URLSearchParams(Object.entries(t.query).map(([k, v]) => [k, String(v)])).toString() : '';
  return ((t && t.path) || '/') + q;
}

async function connectSystem(project, input = {}) {
  const role = input.role;
  if (!['source', 'target'].includes(role)) throw new Error('role must be "source" or "target"');
  const lib = project.library.connector(input.libraryId || project.state.route[role]);
  if (lib && !lib.can.includes(role)) throw new Error(`${lib.name} cannot be used as a ${role}.`);
  const setup = (lib && lib.setup) || {};
  const documented = setup.authentication || null;

  // {fill-ins} the developer typed, applied to every call of this system.
  const fills = {};
  for (const [k, v] of Object.entries(input.fills || {})) if (typeof v === 'string' && v.trim()) fills[k] = v.trim();
  const apply = (s) => (typeof s === 'string' ? s.replace(/(?<!&)\{([A-Za-z][\w.-]*)\}/g, (m, k) => (fills[k] !== undefined ? fills[k] : m)) : s);
  const applyDeep = (o) => (typeof o === 'string' ? apply(o) : Array.isArray(o) ? o.map(applyDeep) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, applyDeep(v)])) : o);

  const baseUrl = apply(String(input.baseUrl || setup.baseUrl || '')).trim().replace(/\/+$/, '');
  const baseMiss = fillIns(baseUrl);
  if (baseMiss.length) throw new Error(`Fill in ${baseMiss.join(', ')} in the base URI.`);
  if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error('The base URI must start with http:// or https://');

  const t = input.test || {};
  const test = {
    method: String(t.method || (setup.test && setup.test.method) || 'GET').toUpperCase(),
    path: apply(t.path !== undefined ? String(t.path) : pathWithQuery(setup.test)),
    body: t.body !== undefined ? t.body : (setup.test && setup.test.body)
  };
  if (test.method === 'GET') delete test.body;
  if (!test.path.startsWith('/')) test.path = '/' + test.path;
  const pathMiss = fillIns(test.path);
  if (pathMiss.length) throw new Error(`Fill in ${pathMiss.join(', ')} in the check path.`);
  if (!isReadOnly(test)) throw new Error('The check call may only read: GET, a GraphQL query or a search call.');

  const kind = KINDS.includes(input.kind) ? input.kind : kindOf(documented);
  const values = input.values || {};
  for (const f of NEEDS[kind]) if (typeof values[f] !== 'string' || !values[f]) throw new Error(`Enter the ${LABEL[f]}.`);
  let tokenUrl;
  if (kind !== 'token' && kind !== 'basic') {
    tokenUrl = apply(String(input.tokenUrl || (documented && documented.tokenUrl) || '')).replace('{baseUrl}', baseUrl).trim();
    const miss = fillIns(tokenUrl);
    if (miss.length) throw new Error(`Fill in ${miss.join(', ')} in the token URL.`);
    if (!/^https?:\/\/\S+$/.test(tokenUrl)) throw new Error('Enter the token URL; it starts with https://.');
  }
  const scope = typeof input.scope === 'string' ? input.scope.trim() : (documented && documented.scope) || '';

  // The values go to the in-memory store only.
  let prefix = String((lib && lib.id) || role).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[A-Z]/.test(prefix) || prefix.length < 2) prefix = 'SYS_' + prefix;
  const names = secretNames(prefix, documented, kind);
  for (const f of NEEDS[kind]) setSecret(names[f], values[f]);

  // Keep the name, headers and description of an earlier connection to the same system only.
  const prevAny = project.state.connectors[role];
  const prev = prevAny && (!lib || prevAny.libraryId === lib.id) ? prevAny : null;
  const name = String(input.name || (prev && prev.name) || setup.connectionName || (role === 'source' ? 'SourceConnect' : 'TargetConnect')).slice(0, 80);
  const headers = { ...((prev && prev.headers) || setup.headers || {}) };
  const minIntervalMs = (prev && prev.minIntervalMs) || setup.minIntervalMs || 0;
  const call = async (auth) => {
    const c = new HttpConnector({ name, baseUrl, auth, headers, retries: 0, timeoutMs: 15000 });
    try { const r = await c.request({ method: test.method, path: test.path, body: test.body }); return { status: r.status }; }
    catch (e) { return { status: e.status || 0, error: String(e.message || e).replace(new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':? ?'), '').slice(0, 300) }; }
  };

  const attempts = [];
  const baseline = await call({ type: 'none' });
  attempts.push({ label: 'Without signing in', status: baseline.status, error: baseline.error });
  if (!baseline.status) {
    return { ok: false, unreachable: true, message: `Cannot reach ${baseUrl}${test.path}: ${baseline.error}. Check the base URI.`, attempts };
  }
  const list = candidates(kind, names, documented, { tokenUrl, scope });
  let winner = null, warning = null, stopped = null;
  if (baseline.status >= 200 && baseline.status < 300) {
    winner = { ...list[0], status: baseline.status };
    warning = 'The check path answers without signing in, so NEO could not test the sign-in. It saved the first method; use a check path that needs a sign-in to test it.';
  } else {
    const blocked = baseline.status === 401 || baseline.status === 403;
    for (const cand of list) {
      const r = await call(cand.auth);
      attempts.push({ label: cand.label, status: r.status, error: r.error });
      if (r.status >= 200 && r.status < 300) { winner = { ...cand, status: r.status }; break; }
      if (blocked && r.status && r.status < 500 && ![401, 403, 429].includes(r.status)) {
        winner = { ...cand, status: r.status };
        warning = `Signed in: the check path answered ${r.status} instead of ${baseline.status}. Check the path later if it should exist.`;
        break;
      }
      if (r.status === 429) { stopped = 'The system answered 429 (too many requests). Wait a minute and try again.'; break; }
    }
  }

  // Save the connection: the method that worked, or the first one so the base URI is kept.
  const auth = winner ? winner.auth : list[0].auth;
  project.setConnector(role, {
    name, system: lib ? lib.name : undefined, libraryId: lib ? lib.id : undefined,
    description: prev && prev.description ? prev.description : lib ? `${lib.name} (${lib.role}, ${lib.style}).` : '',
    baseUrl, auth, headers, minIntervalMs
  });
  const last = attempts[attempts.length - 1];
  project.recordTest(role, {
    status: winner ? winner.status : last.status, method: test.method, path: test.path, signedIn: Boolean(winner),
    via: winner ? winner.label : undefined, error: winner ? undefined : stopped || 'No sign-in method worked with these credentials.'
  });

  // The incoming (source) or outgoing (target) call for the record type, with the fill-ins applied.
  const switched = Boolean(prevAny && !prev);
  const entity = project.state.route.entity;
  if (role === 'source') {
    const inc = project.state.incoming, tpl = lib ? project.library.incomingFor(lib.id, entity) : null;
    if ((!inc || switched || (inc.entity && inc.entity !== entity)) && tpl) project.setIncoming({ ...applyDeep(structuredClone(tpl)), entity, description: lib ? `Reads ${entity} from ${lib.name} page by page.` : '' });
    else if (inc && fillIns(inc.request.path).length) project.setIncoming({ ...inc, request: applyDeep(inc.request) });
  } else {
    const out = project.state.outgoing, tpl = lib ? project.library.outgoingFor(lib.id, entity) : null;
    if ((!out || switched || (out.entity && out.entity !== entity)) && tpl) project.setOutgoing({ name: tpl.name, entity, description: lib ? `Writes ${entity} to ${lib.name}.` : '', label: lib ? `Send to ${lib.name}` : undefined, request: applyDeep(structuredClone(tpl.request)) });
    else if (out && fillIns(out.request.path).length) project.setOutgoing({ ...out, request: applyDeep(out.request) });
  }
  // The fill-ins also go into the lookups of the mapping and of the route (e.g. a product feed layout name).
  if (role === 'source' && Object.keys(fills).length) {
    const plan = project.state.plan;
    if (plan && Array.isArray(plan.lookups)) plan.lookups = plan.lookups.map((l) => ({ ...l, path: apply(l.path) }));
    const steps = project.state.transformers || [];
    if (steps.some((st) => st.type === 'mergeLookup' && fillIns(st.request && st.request.path).length)) {
      project.setTransformers(steps.map((st) => (st.type === 'mergeLookup' && st.connector !== 'target' ? { ...st, request: { ...st.request, path: apply(st.request.path) } } : st)));
    }
  }
  project.prunePendingSecrets();

  return {
    ok: Boolean(winner), name, system: lib ? lib.name : null, baseUrl, check: `${test.method} ${test.path}`,
    method: winner ? winner.label : null, status: winner ? winner.status : last.status, warning, stopped,
    message: winner ? null : stopped || 'None of the sign-in methods worked. Check the credentials, the base URI and the check path.',
    secrets: NEEDS[kind].map((f) => names[f]), attempts
  };
}

module.exports = { connectSystem, candidates, describeAuth, kindOf, KINDS, NEEDS };
