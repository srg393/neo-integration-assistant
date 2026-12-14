'use strict';
/**
 * Paging: read every page of a list endpoint.
 *
 *   for await (const page of paginate(connector, request, paging)) { ... page.items ... }
 *
 * paging.type
 *   none      one call.
 *   page      page number in the query:  { param: 'page', start: 1, sizeParam: 'per_page', size: 100 }
 *             Stops on an empty page, a page smaller than size, or totalPagesPath / totalPagesHeader /
 *             totalCountPath (a record count, for APIs such as Adobe Commerce that repeat the last page) reached.
 *             in: 'body' puts the page number and size in the JSON body instead (search APIs such as Shopware).
 *   offset    offset in the query:       { param: 'offset', sizeParam: 'limit', size: 100 }   (in: 'body' works too)
 *   cursor    cursor from the body:      { param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' }
 *             in: 'query' (default) or 'body' (for GraphQL: bodyPath: 'variables.after')
 *   nextLink  full or relative URL in the body: { path: '"@odata.nextLink"' }
 *   linkHeader  RFC 8288 Link header with rel="next" (Shopify REST, GitHub, WooCommerce)
 *
 * itemsPath (JMESPath) picks the list out of each page, for example "value" or "Items".
 * maxPages stops the run; the result then says it stopped early, so a cut-off is never silent.
 */
const jmespath = require('jmespath');

function get(data, path) {
  if (!path) return data;
  try { return jmespath.search(data, path); } catch (e) { throw new Error(`Paging path "${path}" is not valid: ${e.message}`); }
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] && typeof o[parts[i]] === 'object' ? o[parts[i]] : {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
}

function nextFromLinkHeader(link) {
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
    if (m) return m[1];
  }
  return null;
}

async function* paginate(connector, request, paging = {}, { itemsPath, maxPages = 100 } = {}) {
  const type = paging.type || 'none';
  let req = { ...request, query: { ...(request.query || {}) }, body: request.body === undefined ? undefined : structuredClone(request.body) };
  let pageNo = paging.start ?? 1, offset = paging.start ?? 0, count = 0;
  // Page and offset paging put their numbers in the query, or in the body for search APIs (in: 'body').
  const put = (name, value) => {
    if (paging.in === 'body') { req.body = req.body && typeof req.body === 'object' ? req.body : {}; setPath(req.body, name, value); }
    else req.query[name] = value;
  };
  if ((type === 'page' || type === 'offset') && paging.sizeParam) put(paging.sizeParam, paging.size);

  for (;;) {
    if (type === 'page') put(paging.param || 'page', pageNo);
    if (type === 'offset') put(paging.param || 'offset', offset);

    const res = await connector.request(req);
    count++;
    const items = itemsPath ? get(res.body, itemsPath) : res.body;
    const list = itemsPath ? (Array.isArray(items) ? items : items == null ? [] : [items]) : null;
    let next = null; // describes how to get the next page; null = last page

    switch (type) {
      case 'none': break;
      case 'page': {
        const total = paging.totalPagesPath ? Number(get(res.body, paging.totalPagesPath)) : null;
        const totalHdr = paging.totalPagesHeader ? Number(res.headers[paging.totalPagesHeader.toLowerCase()]) : null;
        const totalCount = paging.totalCountPath && paging.size ? Number(get(res.body, paging.totalCountPath)) : null;
        const lastByTotal = (total && pageNo >= total) || (totalHdr && pageNo >= totalHdr)
          || (totalCount !== null && !Number.isNaN(totalCount) && (pageNo - (paging.start ?? 1) + 1) * paging.size >= totalCount);
        const lastBySize = list && (list.length === 0 || (paging.size && list.length < paging.size));
        if (!lastByTotal && !lastBySize) next = { page: pageNo + 1 };
        break;
      }
      case 'offset': {
        const n = list ? list.length : 0;
        if (n > 0 && (!paging.size || n >= paging.size)) next = { offset: offset + n };
        break;
      }
      case 'cursor': {
        const cursor = get(res.body, paging.cursorPath);
        const more = paging.hasMorePath ? Boolean(get(res.body, paging.hasMorePath)) : Boolean(cursor);
        if (more && cursor) next = { cursor };
        break;
      }
      case 'nextLink': {
        const link = get(res.body, paging.path);
        if (link) next = { url: link };
        break;
      }
      case 'linkHeader': {
        const link = nextFromLinkHeader(res.headers.link);
        if (link) next = { url: link };
        break;
      }
      default: throw new Error(`Unknown paging type "${type}"`);
    }

    const stoppedEarly = Boolean(next) && count >= maxPages;
    yield { number: count, body: res.body, items: list, hasMore: Boolean(next), stoppedEarly };
    if (!next || stoppedEarly) return;

    if (next.page) pageNo = next.page;
    if (next.offset !== undefined) offset = next.offset;
    if (next.cursor) {
      if (paging.in === 'body') { req.body = req.body || {}; setPath(req.body, paging.bodyPath || paging.param || 'cursor', next.cursor); }
      else req.query[paging.param || 'cursor'] = next.cursor;
    }
    if (next.url) {
      // The next link already carries the filters and the paging token.
      req = { ...req, path: next.url, query: {} };
    }
  }
}

module.exports = { paginate, nextFromLinkHeader };
