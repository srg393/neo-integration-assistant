'use strict';
/**
 * HTTP connector.
 *
 * One connector = one system: a base URL, how to sign in, default headers,
 * how fast it may be called and how often a failed call is retried.
 *
 *   const shop = new HttpConnector({
 *     name: 'shop',
 *     baseUrl: 'https://api.example.com/v1',
 *     auth: { type: 'bearer', token: 'env:SHOP_TOKEN' },
 *     minIntervalMs: 1000,          // at most one call per second
 *     retries: 3                    // on 429, 502, 503, 504 and network errors
 *   });
 *   const res = await shop.request({ method: 'GET', path: '/products', query: { limit: 50 } });
 *
 * Secrets: any string value written as "env:NAME" is read from the
 * environment variable NAME when the call is made, so flow files never
 * hold passwords, keys or tokens. Logged requests never show them.
 */

const SECRET_HEADERS = /^(authorization|x-api-key|apikey|api-key|x-auth-token|x-shopify-access-token|cookie|ocp-apim-subscription-key)$/i;
const RETRY_STATUS = new Set([429, 502, 503, 504]);

class HttpError extends Error {
  constructor(message, { status, body, request } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.request = request;
  }
}

/**
 * Secret references.
 *   "env:NAME"     read from the environment variable NAME
 *   "secret:NAME"  read from the in-memory secret store (filled by the dashboard's secure input)
 * The values never go into flow files, logs or the chat bot.
 */
const SECRET_STORE = new Map();
function setSecret(name, value) {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) throw new Error('Secret names use capitals, digits and _, for example SHOP_TOKEN');
  if (typeof value !== 'string' || !value) throw new Error('A secret needs a value');
  SECRET_STORE.set(name, value);
}
function hasSecret(name) { return SECRET_STORE.has(name); }
function secretNames() { return [...SECRET_STORE.keys()]; }
function clearSecrets() { SECRET_STORE.clear(); }
function isSecretRef(v) { return typeof v === 'string' && /^(env|secret):[A-Za-z0-9_]+$/.test(v); }

function secret(value, label) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('secret:')) {
    const name = value.slice(7);
    if (!SECRET_STORE.has(name)) throw new Error(`${label}: secret ${name} has not been entered yet`);
    return SECRET_STORE.get(name);
  }
  if (!value.startsWith('env:')) return value;
  const name = value.slice(4);
  const v = process.env[name];
  if (v == null || v === '') throw new Error(`${label}: environment variable ${name} is not set`);
  return v;
}

function redactHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) out[k] = SECRET_HEADERS.test(k) ? '***' : v;
  return out;
}

function redactUrl(url) {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (/key|token|secret|password|signature/i.test(k)) u.searchParams.set(k, '***');
    }
    if (u.password) u.password = '***';
    return u.toString();
  } catch { return url; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Join a base URL and a path. A full URL in path wins (used for "next page" links). */
function buildUrl(baseUrl, path, query) {
  let url;
  if (/^https?:\/\//i.test(path || '')) url = new URL(path);
  else if (path && path.startsWith('/') && baseUrl) {
    const base = new URL(baseUrl);
    // keep the base path: https://x/api + /items -> https://x/api/items
    url = new URL(base.origin + base.pathname.replace(/\/$/, '') + path);
    base.searchParams.forEach((v, k) => { if (!url.searchParams.has(k)) url.searchParams.set(k, v); });
  } else if (baseUrl) url = new URL(path || '', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  else url = new URL(path);
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return url.toString();
}

function parseBody(text, contentType) {
  if (text === '') return null;
  if (/json/i.test(contentType || '') || /^[\s]*[\[{]/.test(text)) {
    try { return JSON.parse(text); } catch { /* fall through: return text */ }
  }
  return text;
}

class HttpConnector {
  constructor(config) {
    if (!config || !config.baseUrl) throw new Error('Connector needs a baseUrl');
    this.name = config.name || 'connector';
    this.baseUrl = config.baseUrl;
    this.auth = config.auth || { type: 'none' };
    this.headers = config.headers || {};
    this.timeoutMs = config.timeoutMs ?? 30000;
    this.retries = config.retries ?? 3;
    this.minIntervalMs = config.minIntervalMs ?? 0;
    this.fetch = config.fetch || globalThis.fetch;
    this._token = null;      // cached OAuth token
    this._queue = Promise.resolve(); // one call at a time per connector
    this._last = 0;
    this.log = [];           // redacted request log, newest last
  }

  /** Headers (and query) needed to sign in, per auth type. */
  async _authParts() {
    const a = this.auth || { type: 'none' };
    const label = `${this.name} sign-in`;
    switch (a.type) {
      case 'none': return { headers: {} };
      case 'apiKeyHeader':   // optional prefix, e.g. "Token " for "Authorization: Token <key>"
        return { headers: { [a.header || 'x-api-key']: (a.prefix || '') + secret(a.value, label) } };
      case 'apiKeyQuery':
        return { headers: {}, query: { [a.param || 'api_key']: secret(a.value, label) } };
      case 'bearer':
        return { headers: { Authorization: `Bearer ${secret(a.token, label)}` } };
      case 'basic': {
        const user = secret(a.username, label), pass = secret(a.password, label);
        return { headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') } };
      }
      case 'oauthClientCredentials': {
        const token = await this._clientCredentialsToken(a, label);
        return { headers: { Authorization: `Bearer ${token}` } };
      }
      case 'oauthPassword': {
        const token = await this._clientCredentialsToken({ ...a, grantType: 'password' }, label);
        return { headers: { Authorization: `Bearer ${token}` } };
      }
      case 'oauthRefreshToken': {
        const token = await this._clientCredentialsToken({ ...a, grantType: 'refresh_token' }, label);
        return { headers: { Authorization: `Bearer ${token}` } };
      }
      default: throw new Error(`${label}: unknown auth type "${a.type}"`);
    }
  }

  /** OAuth 2.0 client credentials. The token is cached until 60 s before it expires. */
  async _clientCredentialsToken(a, label) {
    if (!a.tokenUrl) throw new Error(`${label}: the token URL is missing`);
    if (this._token && Date.now() < this._token.expiresAt) return this._token.value;
    const params = { grant_type: a.grantType || 'client_credentials' };
    const clientId = secret(a.clientId, label), clientSecret = secret(a.clientSecret, label);
    if (params.grant_type === 'password') { params.username = secret(a.username, label); params.password = secret(a.password, label); }
    if (params.grant_type === 'refresh_token') params.refresh_token = secret(a.refreshToken, label);
    if (a.scope) params.scope = a.scope;
    if (a.audience) params.audience = a.audience;
    const headers = { Accept: 'application/json' };
    let body;
    if (a.credentialsIn === 'header') headers.Authorization = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    else { params.client_id = clientId; params.client_secret = clientSecret; }
    if (a.bodyFormat === 'json') { headers['Content-Type'] = 'application/json'; body = JSON.stringify(params); }
    else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(params).toString(); }
    const res = await this.fetch(a.tokenUrl, { method: 'POST', headers, body });
    const text = await res.text();
    const data = parseBody(text, res.headers.get('content-type'));
    if (!res.ok || !data || !data.access_token) {
      throw new HttpError(`${label}: token request failed with ${res.status}`, { status: res.status, body: typeof data === 'string' ? data.slice(0, 500) : data });
    }
    // Some systems (Exact Online) hand out a new refresh token with every access token.
    // Keep it, so the next sign-in works; only possible when the reference is an in-memory secret.
    if (params.grant_type === 'refresh_token' && data.refresh_token && typeof a.refreshToken === 'string' && a.refreshToken.startsWith('secret:')) {
      SECRET_STORE.set(a.refreshToken.slice(7), data.refresh_token);
    }
    const ttl = Number(data.expires_in) || 3600;
    this._token = { value: data.access_token, expiresAt: Date.now() + Math.max(ttl - 60, 10) * 1000 };
    return this._token.value;
  }

  /**
   * Make one call. Calls on the same connector run one at a time, at least
   * minIntervalMs apart. Retries 429, 502, 503, 504 and network errors,
   * honouring Retry-After. Any other non-2xx answer throws an HttpError that
   * carries the status and the response body.
   */
  request(req) {
    const run = () => this._request(req);
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  async _request({ method = 'GET', path = '', query, headers, body, rawBody, contentType } = {}) {
    method = method.toUpperCase();
    let attempt = 0;
    for (;;) {
      const wait = this._last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this._last = Date.now();

      const auth = await this._authParts();
      const url = buildUrl(this.baseUrl, path, { ...(auth.query || {}), ...(query || {}) });
      const h = { Accept: 'application/json', ...this.headers, ...(headers || {}), ...auth.headers };
      for (const k of Object.keys(h)) h[k] = secret(h[k], `${this.name} header ${k}`);
      let payload;
      if (rawBody !== undefined) payload = rawBody;
      else if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        h['Content-Type'] = contentType || h['Content-Type'] || 'application/json';
        payload = typeof body === 'string' ? body : JSON.stringify(body);
      }

      const entry = { at: new Date().toISOString(), method, url: redactUrl(url), headers: redactHeaders(h), body: body === undefined ? undefined : body };
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      let res, text;
      try {
        res = await this.fetch(url, { method, headers: h, body: payload, signal: ctl.signal });
        text = await res.text();
      } catch (e) {
        clearTimeout(timer);
        entry.error = e.name === 'AbortError' ? `timeout after ${this.timeoutMs} ms` : e.message;
        this.log.push(entry);
        if (attempt < this.retries) { attempt++; await sleep(backoff(attempt)); continue; }
        throw new HttpError(`${this.name}: ${method} ${redactUrl(url)} failed: ${entry.error}`, { request: entry });
      }
      clearTimeout(timer);
      const data = parseBody(text, res.headers.get('content-type'));
      entry.status = res.status;
      this.log.push(entry);
      const response = { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: data, request: entry };

      if (res.ok) return response;
      if (RETRY_STATUS.has(res.status) && attempt < this.retries) {
        attempt++;
        await sleep(retryAfterMs(res.headers.get('retry-after')) ?? backoff(attempt));
        continue;
      }
      // Drop a cached OAuth token on 401 and try once more.
      if (res.status === 401 && /^oauth/.test(this.auth.type) && this._token && attempt < this.retries) {
        this._token = null; attempt++; continue;
      }
      throw new HttpError(`${this.name}: ${method} ${redactUrl(url)} answered ${res.status}`, { status: res.status, body: typeof data === 'string' ? data.slice(0, 2000) : data, request: entry });
    }
  }
}

function backoff(attempt) { return Math.min(500 * 2 ** (attempt - 1), 8000) + Math.floor(Math.random() * 200); }
function retryAfterMs(v) {
  if (!v) return null;
  const s = Number(v);
  if (!Number.isNaN(s)) return Math.min(s * 1000, 60000);
  const d = Date.parse(v);
  return Number.isNaN(d) ? null : Math.max(0, Math.min(d - Date.now(), 60000));
}

module.exports = { HttpConnector, HttpError, buildUrl, redactUrl, redactHeaders, secret, setSecret, hasSecret, secretNames, clearSecrets, isSecretRef };
