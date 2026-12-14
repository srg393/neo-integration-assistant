'use strict';
/**
 * A local stand-in for a PIM feed and a webshop API, used by the tests and
 * the example. Nothing here is a real system.
 *
 * PIM (API key in header "apikey"):
 *   GET /pim/feed/items/2?filter=ItemSetCode=NDK[&cursor=..]   cursor paging, 3 items over 2 pages
 *   GET /pim/feed/products/1?filter=Code=..,ManufacturerCode=..  product lookup ({ Products: [] } when unknown)
 * Shop (OAuth client credentials):
 *   POST /oauth/token                    form body, client_id demo-client, client_secret demo-secret
 *   PUT  /shop/product/{key}             needs Bearer token; 400 when uom is missing; 429 once for key 93100428
 *   GET  /shop/odata/Customers           OData style, 2 pages via "@odata.nextLink"
 *   GET  /shop/customers?page=&per_page= page-number paging with X-WP-TotalPages and a Link header
 */
const http = require('node:http');

const ITEMS = [
  { Code: { Value: '87110923' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' }, GTIN: { Value: '0123456789012' }, ProductCode: { Value: '110923' }, ProductManufacturerCode: { Value: '8714598002200' } },
  { Code: { Value: '93100428' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' }, GTIN: { Value: '0123456789029' }, ProductCode: { Value: '100428' }, ProductManufacturerCode: { Value: '8714598002200' } },
  { Code: { Value: '30720140' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: null, GTIN: { Value: '0123456789036' }, ProductCode: { Value: '720140' }, ProductManufacturerCode: { Value: '8714598002200' } }
];
const PRODUCTS = {
  '110923': { Code: { Value: '110923' }, Brand: { Value: 'Brady' }, Type: { Value: 'TYPE-A' }, ShortDescription: { Value: { 'en-GB': 'Wire marker sleeve (example)', 'nl-NL': 'Draadmarkering (voorbeeld)' } } },
  '100428': { Code: { Value: '100428' }, Brand: { Value: 'Brady' }, Type: { Value: 'TYPE-B' }, ShortDescription: { Value: { 'en-GB': 'Lockout hasp (example)', 'nl-NL': '' } } },
  '720140': { Code: { Value: '720140' }, Brand: { Value: 'Brady' }, Type: { Value: 'TYPE-C' }, ShortDescription: { Value: { 'en-GB': 'Ferrule 1.5 mm (example)' } } }
};
const CUSTOMERS = Array.from({ length: 5 }, (_, i) => ({ No: String(10000 + i), Name: `Customer ${i + 1}` }));

/* The webshop's own customers and orders (read by the ERP routes), and the demo ERP's stock, prices and invoices. */
const SHOP_CUSTOMERS = [
  { id: 101, customer_number: '10001', email: 'anna@example.com', first_name: 'Anna', last_name: 'de Vries', company: 'Example BV', billing: { address_1: 'Damrak 1', city: 'Amsterdam', postcode: '1012 LG', country: 'NL', phone: '+31201234567' }, created_at: '2026-10-01T09:12:44Z' },
  { id: 102, customer_number: '10002', email: 'jan@voorbeeld.nl', first_name: 'Jan', last_name: 'Jansen', company: 'Voorbeeld Techniek', billing: { address_1: 'Coolsingel 40', city: 'Rotterdam', postcode: '3011 AD', country: 'NL', phone: '+31104567890' }, created_at: '2026-10-12T08:00:00Z' },
  { id: 103, customer_number: null, email: 'guest@example.com', first_name: 'Guest', last_name: 'Buyer', company: '', billing: { address_1: 'Rue Neuve 12', city: 'Brussels', postcode: '1000', country: 'BE', phone: '' }, created_at: '2026-11-01T17:30:00Z' }
];
const SHOP_ORDERS = [
  { id: 5001, number: 'WEB-1001', created_at: '2026-11-02T14:03:10Z', status: 'paid', currency: 'EUR', total: '62.40', customer: { id: 101, email: 'anna@example.com', customer_number: '10001' },
    shipping: { first_name: 'Anna', last_name: 'de Vries', address_1: 'Damrak 1', city: 'Amsterdam', postcode: '1012 LG', country: 'NL' },
    line_items: [{ sku: '87110923', name: 'Wire marker sleeve', quantity: 2, price: '12.50' }, { sku: '93100428', name: 'Lockout hasp', quantity: 1, price: '37.40' }] },
  { id: 5002, number: 'WEB-1002', created_at: '2026-11-04T09:20:00Z', status: 'paid', currency: 'EUR', total: '8.50', customer: { id: 102, email: 'jan@voorbeeld.nl', customer_number: '10002' },
    shipping: { first_name: 'Jan', last_name: 'Jansen', address_1: 'Coolsingel 40', city: 'Rotterdam', postcode: '3011 AD', country: 'NL' },
    line_items: [{ sku: '30720140', name: 'Ferrule 1.5 mm', quantity: 10, price: '0.85' }] },
  { id: 5003, number: 'WEB-1003', created_at: '2026-11-05T19:45:00Z', status: 'paid', currency: 'EUR', total: '25.00', customer: { id: null, email: 'guest@example.com', customer_number: null },
    shipping: { first_name: 'Guest', last_name: 'Buyer', address_1: 'Rue Neuve 12', city: 'Brussels', postcode: '1000', country: 'BE' },
    line_items: [{ sku: '87110923', name: 'Wire marker sleeve', quantity: 2, price: '12.50' }] }
];
const ERP_STOCK = [
  { itemNo: '87110923', location: 'MAIN', quantity: 120, lastModified: '2026-12-09T22:00:00Z' },
  { itemNo: '93100428', location: 'MAIN', quantity: 0, lastModified: '2026-12-09T22:00:00Z' },
  { itemNo: '30720140', location: 'MAIN', quantity: 15, lastModified: '2026-12-09T22:00:00Z' }
];
const ERP_PRICES = [
  { itemNo: '87110923', currency: 'EUR', unitPrice: 12.5, priceGroup: 'RETAIL', validFrom: '2026-01-01' },
  { itemNo: '93100428', currency: 'EUR', unitPrice: 37.4, priceGroup: 'RETAIL', validFrom: '2026-01-01' },
  { itemNo: '30720140', currency: 'EUR', unitPrice: 0.85, priceGroup: 'RETAIL', validFrom: '2026-01-01' }
];
const ERP_INVOICES = [
  { invoiceNo: 'INV-2026-0001', invoiceDate: '2026-11-03', dueDate: '2026-12-03', customerNo: '10001', orderNo: 'SO-1', externalOrderNo: 'WEB-1001', amountInclVat: 75.5, currency: 'EUR', status: 'open' },
  { invoiceNo: 'INV-2026-0002', invoiceDate: '2026-11-05', dueDate: '2026-12-05', customerNo: '10002', orderNo: 'SO-2', externalOrderNo: 'WEB-1002', amountInclVat: 10.29, currency: 'EUR', status: 'paid' }
];
/** One page of a list, the way the demo systems answer. */
function pageOf(list, url, sizeParam, wrap) {
  const page = Math.max(1, Number(url.searchParams.get('page') || 1)), size = Math.max(1, Number(url.searchParams.get(sizeParam) || 2));
  const total = Math.max(1, Math.ceil(list.length / size));
  return wrap(list.slice((page - 1) * size, page * size), page, total, size);
}

function start(port = 0) {
  const state = { calls: [], put: {}, tokenCalls: 0, failedOnce: new Set(), stock: {}, prices: {}, invoices: {},
    erp: { customers: { '10001': { number: '10001', name: 'Example BV' }, '10002': { number: '10002', name: 'Voorbeeld Techniek' } }, orders: {} } };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      state.calls.push({ method: req.method, path: url.pathname, query: url.search });
      const send = (status, body, headers = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      const filter = Object.fromEntries((url.searchParams.get('filter') || '').split(',').filter(Boolean).map((p) => p.split('=')));

      if (url.pathname.startsWith('/pim/')) {
        if (req.headers.apikey !== 'demo-key') return send(401, { error: 'API key missing or wrong' });
        if (url.pathname === '/pim/feed/items/2') {
          const list = ITEMS.filter((it) => !filter.ItemSetCode || it.ItemSetCode.Value === filter.ItemSetCode);
          const from = url.searchParams.get('cursor') === 'c2' ? 2 : 0;
          const page = list.slice(from, from + 2);
          const hasNext = from + 2 < list.length;
          return send(200, { Items: page, meta: { cursor: hasNext ? 'c2' : null, hasNext } });
        }
        if (url.pathname === '/pim/feed/products/1') {
          const p = PRODUCTS[filter.Code];
          return send(200, { Products: p ? [p] : [] });
        }
        return send(404, { error: 'not found' });
      }

      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        const form = new URLSearchParams(raw);
        state.tokenCalls++;
        if (form.get('client_id') !== 'demo-client' || form.get('client_secret') !== 'demo-secret') return send(401, { error: 'invalid_client' });
        return send(200, { access_token: 'tok-' + state.tokenCalls, token_type: 'Bearer', expires_in: 600 });
      }

      if (url.pathname.startsWith('/shop/')) {
        if (!/^Bearer tok-\d+$/.test(req.headers.authorization || '')) return send(401, { error: 'token missing' });
        const m = url.pathname.match(/^\/shop\/product\/([^/]+)$/);
        if (m && req.method === 'PUT') {
          if (req.headers['content-type'] !== 'application/json') return send(415, { error: 'send JSON' });
          let body; try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); }
          if (m[1] === '93100428' && !state.failedOnce.has(m[1])) { state.failedOnce.add(m[1]); return send(429, { error: 'slow down' }, { 'Retry-After': '0' }); }
          if (!body.uom) return send(400, { uom: ['This field is required.'] });
          state.put[m[1]] = body;
          return send(200, { key: m[1], updated: true });
        }
        if (url.pathname === '/shop/odata/Customers') {
          const skip = Number((url.searchParams.get('$skiptoken') || "'0'").replace(/'/g, ''));
          const page = CUSTOMERS.slice(skip, skip + 3);
          const body = { value: page };
          if (skip + 3 < CUSTOMERS.length) body['@odata.nextLink'] = `http://localhost:${server.address().port}/shop/odata/Customers?$skiptoken='${skip + 3}'`;
          return send(200, body);
        }
        // The webshop's customers and orders, read page by page; stock, prices and invoices written per item.
        const listWrap = (data, page, total, size) => ({ data, meta: { page, per_page: size, total_pages: total } });
        if (url.pathname === '/shop/api/customers' && req.method === 'GET') return send(200, pageOf(SHOP_CUSTOMERS, url, 'per_page', listWrap));
        if (url.pathname === '/shop/api/orders' && req.method === 'GET') return send(200, pageOf(SHOP_ORDERS, url, 'per_page', listWrap));
        const w = url.pathname.match(/^\/shop\/(stock|prices|invoices)\/([^/]+)$/);
        if (w && req.method === 'PUT') {
          let body; try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); }
          const need = { stock: 'quantity', prices: 'price', invoices: 'total' }[w[1]];
          if (typeof body[need] !== 'number') return send(400, { [need]: ['A number is required.'] });
          state[w[1]][decodeURIComponent(w[2])] = body;
          return send(200, { [w[1] === 'invoices' ? 'number' : 'sku']: decodeURIComponent(w[2]), updated: true });
        }
        if (url.pathname === '/shop/customers') {
          const page = Number(url.searchParams.get('page') || 1), per = Number(url.searchParams.get('per_page') || 2);
          const total = Math.ceil(CUSTOMERS.length / per);
          const headers = { 'X-WP-TotalPages': String(total) };
          if (page < total) headers.Link = `<http://localhost:${server.address().port}/shop/customers?page=${page + 1}&per_page=${per}>; rel="next"`;
          return send(200, CUSTOMERS.slice((page - 1) * per, page * per), headers);
        }
      }

      // Demo ERP: basic authentication demo-user / demo-pass.
      if (url.pathname.startsWith('/erp/')) {
        if (req.headers.authorization !== 'Basic ' + Buffer.from('demo-user:demo-pass').toString('base64')) return send(401, { error: 'Sign in with the ERP user' });
        const listWrap = (items, page, total) => ({ items, page, totalPages: total });
        if (url.pathname === '/erp/ping') return send(200, { ok: true, system: 'Demo ERP' });
        if (url.pathname === '/erp/stock' && req.method === 'GET') return send(200, pageOf(ERP_STOCK, url, 'pageSize', listWrap));
        if (url.pathname === '/erp/prices' && req.method === 'GET') return send(200, pageOf(ERP_PRICES, url, 'pageSize', listWrap));
        if (url.pathname === '/erp/invoices' && req.method === 'GET') return send(200, pageOf(ERP_INVOICES, url, 'pageSize', listWrap));
        let body = null;
        if (req.method === 'PUT' || req.method === 'POST') { try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); } }
        const c = url.pathname.match(/^\/erp\/customers\/([^/]+)$/);
        if (c && req.method === 'PUT') {
          if (!body.name) return send(400, { name: ['The customer name is required.'] });
          state.erp.customers[decodeURIComponent(c[1])] = body;
          return send(200, { number: decodeURIComponent(c[1]), updated: true });
        }
        if (url.pathname === '/erp/sales-orders' && req.method === 'POST') {
          if (!body.customerNumber) return send(400, { customerNumber: ['A customer number is required.'] });
          if (!state.erp.customers[body.customerNumber]) return send(422, { customerNumber: [`Customer ${body.customerNumber} does not exist in the ERP.`] });
          if (!Array.isArray(body.lines) || !body.lines.length || body.lines.some((l) => !l.itemNo || !(l.quantity > 0))) return send(400, { lines: ['Every line needs an itemNo and a quantity above 0.'] });
          const ext = body.externalOrderNo;
          const known = ext && Object.values(state.erp.orders).find((o) => o.externalOrderNo === ext);
          if (known) return send(200, { orderNo: known.orderNo, duplicate: true });
          const orderNo = 'SO-' + (Object.keys(state.erp.orders).length + 1);
          state.erp.orders[orderNo] = { ...body, orderNo };
          return send(201, { orderNo });
        }
        return send(404, { error: 'not found' });
      }
      send(404, { error: 'not found' });
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((c) => server.close(c)) })));
}

module.exports = { start, ITEMS, PRODUCTS };
