'use strict';
/**
 * Built-in connector library.
 *
 * Each entry has two parts:
 *   - the reference card and API documentation summary (same text as the
 *     Integration Assistant), which the assistant always has in its background;
 *   - "setup": a starting point for the HTTP API connection, the incoming
 *     (list) call and the outgoing (write) call. Values written as {name} are
 *     fill-ins the developer completes; secret fields only hold "secret:NAME".
 *
 * Nothing here holds a key, token or password.
 */

const doc = (lines) => lines.join('\n');

const CONNECTORS = [
  {
    id: 'compano', name: 'Compano PIM', role: 'PIM', style: 'JSON feed, read only', can: ['source'],
    auth: 'API key in the request header', paging: 'Cursor: follow meta.cursor until hasNext is false',
    entities: { products: 'full' },
    docs: doc([
      'Compano PIM, JSON Feeds V2 (read only).',
      'URL: {baseUri}/api/feed/v2/{layoutName}/{pageSize}?{params}. The page size is a path segment.',
      'Sign-in: API key in the request header "apikey". Never in the URL.',
      'Paging: add cursor=<meta.cursor> until hasNext is false. A cursor belongs to one feed and one filter.',
      'Filters: filter=Field1=a,Field2=b (comma separated, only "="). Filter field names are database names and can differ from the JSON names.',
      'Changes only: datesince=YYYYMMDD. IsNewForFeed means new in the PIM, not new in the target. It does not work on nested feeds.',
      'Limits: one call at a time for a standard user. Nightly server recycle around 23:00 to 06:00.',
      'Feeds are layouts set up per client, usually one for products, one for items and one for the ETIM features in use.',
      '',
      'Data model:',
      '- Product = the manufacturer\'s article, identified by Code + ManufacturerCode (GLN). Fields: Code, ManufacturerCode, ShortDescription, Description, Brand, Type, ProductFeaturesEDynamic (ETIM features), AllAssetLinks (images and PDFs).',
      '- Item = the commercial record. ItemSetCode "NDK" marks the sales item; purchase items carry the supplier GLN as item set code. Fields: Code, ItemSetCode, OrderUnitCode, GTIN, ProductCode, ProductManufacturerCode, PurchaseItem, PriceInfos (a price history, not reliable).',
      '- An item points to its product with ProductCode + ProductManufacturerCode. One product can have more than one item.',
      'Value shape: every field is wrapped, for example "Code": {"Value": "87110923"}. Text fields are multilingual: Value is an object keyed by language (en-GB, fr-FR, nl-NL, de-DE, cs-CZ, nl-BE).',
      'Features: FeatureCode with a domain. Double (Value + Unit), Enum (Value = ETIM code, ValueDescription = text), Boolean, Range (Value.Min, Value.Max). IsArchived is a plain boolean. The same feature can arrive in different units.',
      'Assets: sort on SequenceNo. PPI and PHI are images, DAT and STR are PDFs, LNK is a deeplink (skip). Check AssetMediaType. Remove duplicates on MD5.'
    ]),
    setup: {
      connectionName: 'CompanoConnect',
      baseUrl: 'https://{compano-host}',
      authentication: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:COMPANO_API_KEY' },
      secrets: [{ name: 'COMPANO_API_KEY', label: 'Compano API key', help: 'The API key of the Compano feed user.' }],
      test: { method: 'GET', path: '/api/feed/v2/{layoutName}/1' },
      incoming: {
        name: 'Compano-Item-Feed-fetch',
        request: { method: 'GET', path: '/api/feed/v2/{layoutName}/50', query: {} },
        paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' },
        itemsPath: 'Items', recordId: 'Code.Value'
      },
      outgoing: null,
      notes: 'Use itemsPath "Products" on a product feed and "Items" on an item feed. Add filter=ItemSetCode=... to read sales items only. Look up the product of an item on the product feed with filter=Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}.'
    }
  },
  {
    id: 'cloudsuite', name: 'CloudSuite', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'Bearer token', paging: 'Not needed for writing',
    entities: { products: 'full', orders: 'partial' },
    docs: doc([
      'CloudSuite webshop, REST API (JSON).',
      'Base: https://{api-host}/api. Products and other catalog data live under /origin/{ORIGIN}/... (the origin of the integration); orders live under /order/... without the origin. The /api segment is required. Some endpoints need a trailing slash.',
      'Sign-in: bearer token. Send Content-Type: application/json.',
      'Writing: PUT creates or replaces the WHOLE object, so fields you do not send are emptied. PATCH changes only the fields you send and cannot create a record. Lists are always replaced, never merged, so send the complete list.',
      'References go by import key and must exist before the product is sent: uom, category, brand, catalogs, trees, attributes. Records made by hand in the back office need Import tab > Origin set, or the API cannot find them.',
      'Product (PUT /origin/{ORIGIN}/product/{key}): key, code, name, description, description2, uom, catalogs [..], brand, ean, oem, category (the tax category, not navigation), active, attributes [{key, value, sequence}] (always the full list), product_codes [{code, type}]. Required for PUT: code, name, active, uom.',
      'To show in the shop a product needs at least one catalog, a brand and a product tree.',
      'Attribute definition (PUT attributeproperty/{key}/): key, name and input_validation are required ("none" = free text). Also group, layered_navigation, visible, searchable, sort_mode ("seq"), list_attributes. Attribute groups: attributegroup with key, name, sequence.',
      'Translations: [{ "lang": "nl", "value": "..." }]. value needs at least 1 character, so leave out empty languages.',
      'Order update: PUT /order/{ID} or PUT /order/ext:<key> replaces an existing order; PATCH /order/{ID} changes only the fields you send. An ID is needed: the CloudSuite ID the order had when the external interface fetched it. This is also how the status of a fetched order is set.',
      'Order fields: id (read only, the CloudSuite ID), key (an external key of the integration partner), reference (read only, the order number the customer sees, e.g. CS26), customer_order_number (the number the customer gave), erp_order_number and state (both only with PATCH; state is draft, quotation, confirmed, processing, done or cancel), order_date (YYYY-MM-DD), description, currency (required for PUT), requested_delivery_date, paid_amount, shipment_address, invoice_address and customer (CloudSuite IDs that are already in the order, not needed when updating), webshop and user (CloudSuite IDs, required for PUT; /api/user/{id} gives more about the user).',
      'Order lines, order_lines [...]: id (read only), product {origin, key} (the origin and import key of the product; required for PUT), product_code (read only), description (required for PUT; extra memo after \\n), type (line, subtotal, title or comment; required for PUT), quantity, erp_line_number (the ERP line number; required for PUT), unit_price (excluding tax, for one sales unit, as text such as "19.99"), note (for example the reason of a change). Lists are replaced as a whole.',
      'Errors: 404 = wrong path, 415 = content type, 400 = field validation (the body names the field), 401 = token expired.',
      'Not in the library yet: product assets API, customer API, the call that fetches orders (orders are fetched with an external interface).'
    ]),
    setup: {
      connectionName: 'CloudSuiteConnect',
      baseUrl: 'https://{api-host}/api',
      authentication: { type: 'bearer', token: 'secret:CLOUDSUITE_TOKEN' },
      headers: { 'Content-Type': 'application/json' },
      secrets: [{ name: 'CLOUDSUITE_TOKEN', label: 'CloudSuite API token', help: 'A bearer token for the CloudSuite API.' }],
      // Any key works for the sign-in check: signed in, an unknown key answers 404 instead of 401.
      test: { method: 'GET', path: '/origin/{ORIGIN}/product/connection-check' },
      incoming: null,
      outgoing: {
        name: 'CloudSuite-Product-PUT',
        request: { method: 'PUT', path: '/origin/{ORIGIN}/product/&{Payload.key}', body: '&{Payload}' },
        required: ['key', 'code', 'name', 'active', 'uom']
      },
      notes: 'PUT replaces the whole product. Unit, brand, catalogs and attributes must exist first. Translations are [{lang, value}] with a non-empty value. Orders: PATCH /order/{ID} with erp_order_number and state sets the status of a fetched order.'
    }
  },
  {
    id: 'navision', name: 'Microsoft Dynamics NAV (Navision)', role: 'ERP', style: 'OData V4 and SOAP', can: ['source', 'target'],
    auth: 'User name and password, kept on the platform connection', paging: 'Follow "@odata.nextLink", 1,000 records per page',
    entities: { customers: 'partial', orders: 'partial', invoices: 'partial', stock: 'partial' },
    docs: doc([
      'Microsoft Dynamics NAV (Navision). OData V4 for reading, SOAP for functions.',
      'OData URL: http://{host}:{port}/{instance}/ODataV4/Company(\'{company}\')/{Service}',
      'Services: CustomerList, OrderList, OrderLines, SalesInvoiceList, ShipmentList, ShipmentLines, PaymentTerms, ShipmentTerms, ShipmentAdressesList, ItemsInventory.',
      'Response: the records are under "value".',
      'Paging: 1,000 records per page. Follow "@odata.nextLink" (it carries $skiptoken with the last record number) until it is missing. Do not set $top yourself.',
      'Count: {Service}/$count where the version supports it.',
      'Changes only: an OData $filter on a modification date, if the service exposes one. To be confirmed per service.',
      'SOAP: codeunit WebPortalFunctions (50071) for web portal functions such as sales order data.',
      'Not in the library yet: the field list per service. Paste a sample response to get exact field names.'
    ]),
    setup: {
      connectionName: 'NavisionConnect',
      baseUrl: 'http://{host}:{port}/{instance}/ODataV4/Company(\'{company}\')',
      authentication: { type: 'basic', username: 'secret:NAV_USER', password: 'secret:NAV_PASSWORD' },
      secrets: [
        { name: 'NAV_USER', label: 'Navision user name', help: 'The web service user.' },
        { name: 'NAV_PASSWORD', label: 'Navision password', help: 'The password or web service access key of that user.' }
      ],
      test: { method: 'GET', path: '/{Service}' },
      incoming: {
        name: 'Navision-OData-fetch',
        request: { method: 'GET', path: '/{Service}', query: {} },
        paging: { type: 'nextLink', path: '"@odata.nextLink"' },
        itemsPath: 'value', recordId: null
      },
      outgoing: {
        name: 'Navision-OData-POST',
        request: { method: 'POST', path: '/{Service}', body: '&{Payload}' },
        required: []
      },
      notes: 'Basic authentication works when the service tier accepts user name and password. Functions such as sales order data go through SOAP, which this engine does not call (JSON only).'
    }
  },
  {
    id: 'shopify', name: 'Shopify', role: 'Webshop', style: 'GraphQL Admin API', can: ['target', 'source'],
    auth: 'Access token in the X-Shopify-Access-Token header', paging: 'Cursor: first and after, until pageInfo.hasNextPage is false',
    entities: { products: 'partial', customers: 'partial', orders: 'partial', stock: 'partial', prices: 'partial' },
    source: 'https://shopify.dev/docs/api/admin-graphql', checked: '13 Nov 2026',
    docs: doc([
      'Shopify, GraphQL Admin API. The REST Admin API is legacy since 1 October 2024, so build new integrations on GraphQL.',
      'Call: POST https://{shop}.myshopify.com/admin/api/{version}/graphql.json with the query or mutation in the body. Versions are dated, for example 2026-10.',
      'Sign-in: header X-Shopify-Access-Token. The app needs the access scopes for the data it touches.',
      'Paging: every list needs first (or last). Read pageInfo.hasNextPage and pageInfo.endCursor and pass the cursor as after.',
      'Limits: by calculated query cost, not by request count. 100 points per second on standard plans, 1,000 on Shopify Plus. List inputs take at most 250 items. For large exports use bulk operations.',
      'Read: products(first, after, query), customers(...), orders(...). The query argument filters, for example updated_at:>2026-11-01. By default only the last 60 days of orders are readable.',
      'Write: productSet (create or update a product with its variants in one call), productCreate, productUpdate, productVariantsBulkUpdate, customerCreate, customerUpdate, orderCreate, inventorySetQuantities.',
      'Main fields. Product: title, descriptionHtml, vendor, productType, tags, status, handle. Variant: sku, barcode, price, inventoryItem. Customer: firstName, lastName, email, phone, addresses. Order: name, email, lineItems, shippingAddress, totalPriceSet.',
      'Extra data goes in metafields (namespace, key, type, value). IDs are global IDs such as gid://shopify/Product/123.',
      'B2B: companies and company locations exist on Shopify Plus.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'ShopifyConnect',
      baseUrl: 'https://{shop}.myshopify.com/admin/api/{version}',
      authentication: { type: 'apiKeyHeader', header: 'X-Shopify-Access-Token', value: 'secret:SHOPIFY_ACCESS_TOKEN' },
      secrets: [{ name: 'SHOPIFY_ACCESS_TOKEN', label: 'Shopify Admin API access token', help: 'From the custom app in the Shopify admin.' }],
      test: { method: 'POST', path: '/graphql.json', body: { query: '{ shop { name } }' } },
      incoming: {
        name: 'Shopify-Products-fetch',
        request: {
          method: 'POST', path: '/graphql.json',
          body: { query: 'query Products($after: String) { products(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { id title handle vendor productType status tags descriptionHtml variants(first: 20) { nodes { sku barcode price } } } } }', variables: { after: null } }
        },
        paging: { type: 'cursor', in: 'body', bodyPath: 'variables.after', cursorPath: 'data.products.pageInfo.endCursor', hasMorePath: 'data.products.pageInfo.hasNextPage' },
        itemsPath: 'data.products.nodes', recordId: 'id'
      },
      outgoing: {
        name: 'Shopify-productSet',
        request: {
          method: 'POST', path: '/graphql.json',
          body: { query: 'mutation productSet($input: ProductSetInput!) { productSet(input: $input) { product { id } userErrors { field message } } }', variables: { input: '&{Payload}' } }
        },
        required: ['title']
      },
      notes: 'GraphQL answers 200 even when the mutation is rejected: read data.productSet.userErrors in the response.'
    }
  },
  {
    id: 'adobe-commerce', name: 'Magento 2 / Adobe Commerce', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'Bearer token of an integration or admin user', paging: 'searchCriteria[pageSize] and searchCriteria[currentPage]',
    entities: { products: 'partial', customers: 'partial', orders: 'partial', invoices: 'partial' },
    source: 'https://developer.adobe.com/commerce/webapi/rest/use-rest/performing-searches', checked: '13 Nov 2026',
    docs: doc([
      'Adobe Commerce (Magento 2), REST API.',
      'Base: https://{host}/rest/{store_code}/V1/... On Adobe Commerce as a Cloud Service: https://{server}.api.commerce.adobe.com/{tenant-id}/V1/...',
      'Sign-in: Authorization: Bearer with an admin or integration token.',
      'Read lists with searchCriteria in the URL: searchCriteria[filter_groups][0][filters][0][field], [value] and [condition_type] (eq, gt, lt, like, in, finset), plus searchCriteria[pageSize] and searchCriteria[currentPage]. Without pageSize all matches come back in one answer. The response has items and total_count.',
      'Calls: GET /V1/products, POST /V1/products, PUT /V1/products/{sku}; GET /V1/customers/search, POST /V1/customers, PUT /V1/customers/{id}; GET /V1/orders, GET /V1/orders/{id}; GET /V1/invoices.',
      'Bulk: asynchronous routes, POST {base}/async/bulk/V1/products (Cloud Service: /V1/async/bulk/products). Check the outcome with GET /V1/bulk/?searchCriteria...',
      'Main fields. Product: sku, name, price, status, visibility, type_id, attribute_set_id, weight, custom_attributes [{attribute_code, value}], extension_attributes.stock_item. Customer: email, firstname, lastname, group_id, website_id, addresses. Order: increment_id, status, customer_email, items, billing_address, grand_total.',
      'The store code in the URL decides the store view, so translations are sent per store view. The store code all writes to every store.',
      'B2B module: companies, shared catalogs and negotiable quotes have their own endpoints.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'AdobeCommerceConnect',
      baseUrl: 'https://{host}/rest/{store_code}',
      authentication: { type: 'bearer', token: 'secret:ADOBE_COMMERCE_TOKEN' },
      secrets: [{ name: 'ADOBE_COMMERCE_TOKEN', label: 'Adobe Commerce access token', help: 'The access token of an integration (System > Integrations).' }],
      test: { method: 'GET', path: '/V1/products', query: { 'searchCriteria[pageSize]': 1 } },
      incoming: {
        name: 'AdobeCommerce-Products-fetch',
        request: { method: 'GET', path: '/V1/products', query: {} },
        paging: { type: 'page', param: 'searchCriteria[currentPage]', start: 1, sizeParam: 'searchCriteria[pageSize]', size: 100, totalCountPath: 'total_count' },
        itemsPath: 'items', recordId: 'sku'
      },
      outgoing: {
        name: 'AdobeCommerce-Product-PUT',
        request: { method: 'PUT', path: '/V1/products/&{Payload.product.sku}', body: '&{Payload}' },
        required: ['product.sku', 'product.name', 'product.attribute_set_id', 'product.price', 'product.type_id']
      },
      notes: 'The body is {"product": {...}}. Use store code "all" to write to every store view; send translations per store view.'
    }
  },
  {
    id: 'bigcommerce', name: 'BigCommerce', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'Access token in the X-Auth-Token header', paging: 'page and limit (at most 250), see meta.pagination',
    entities: { products: 'partial', customers: 'partial', orders: 'partial' },
    source: 'https://developer.bigcommerce.com/docs/start/about/status-codes', checked: '13 Nov 2026',
    docs: doc([
      'BigCommerce, REST API.',
      'Base: https://api.bigcommerce.com/stores/{store_hash}/v3/... Orders use v2: /stores/{store_hash}/v2/orders.',
      'Sign-in: header X-Auth-Token with the access token of an API account.',
      'Paging: page and limit (default 50, at most 250). The response has meta.pagination with total_pages and links.next.',
      'Filtering: field=value, field:min, field:max, field:like, field:in, for example /v3/catalog/products?date_modified:min=2026-11-01.',
      'Limits: read the response headers X-Rate-Limit-Requests-Left and X-Rate-Limit-Time-Reset-Ms. A 429 answer means wait.',
      'Calls: GET and POST /v3/catalog/products; PUT /v3/catalog/products/{product_id}; /v3/catalog/products/{id}/variants, /images and /custom-fields; /v3/catalog/brands; /v3/catalog/categories; GET, POST and PUT /v3/customers; GET and POST /v2/orders; PUT /v2/orders/{order_id}; GET /v2/orders/{order_id}/products.',
      'Main fields. Product: name, type, sku, description, weight, price, categories [ids], brand_id, inventory_level, is_visible, upc, gtin, mpn. Customer: email, first_name, last_name, company, phone, addresses, customer_group_id. Order: status_id, customer_id, billing_address, shipping_addresses, products.',
      'Products are identified by a numeric id, so keep a lookup from your SKU to that id.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'BigCommerceConnect',
      baseUrl: 'https://api.bigcommerce.com/stores/{store_hash}',
      authentication: { type: 'apiKeyHeader', header: 'X-Auth-Token', value: 'secret:BIGCOMMERCE_TOKEN' },
      secrets: [{ name: 'BIGCOMMERCE_TOKEN', label: 'BigCommerce access token', help: 'The access token of a store API account.' }],
      test: { method: 'GET', path: '/v3/catalog/products', query: { limit: 1 } },
      incoming: {
        name: 'BigCommerce-Products-fetch',
        request: { method: 'GET', path: '/v3/catalog/products', query: {} },
        paging: { type: 'page', param: 'page', start: 1, sizeParam: 'limit', size: 250, totalPagesPath: 'meta.pagination.total_pages' },
        itemsPath: 'data', recordId: 'sku'
      },
      outgoing: {
        name: 'BigCommerce-Product-POST',
        request: { method: 'POST', path: '/v3/catalog/products', body: '&{Payload}' },
        required: ['name', 'type', 'weight', 'price']
      },
      notes: 'POST creates a new product every time. For updates, look up the numeric id by SKU (GET /v3/catalog/products?sku=...) and PUT /v3/catalog/products/{id}.'
    }
  },
  {
    id: 'commercetools', name: 'commercetools', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'OAuth 2.0 client credentials, then a bearer token', paging: 'limit (at most 500); sort by id and filter on the last id',
    entities: { products: 'partial', customers: 'partial', orders: 'partial', stock: 'partial', prices: 'partial' },
    source: 'https://docs.commercetools.com/api/general-concepts', checked: '13 Nov 2026',
    docs: doc([
      'commercetools Composable Commerce, HTTP API.',
      'Base: https://api.{region}.commercetools.com/{projectKey}/...',
      'Sign-in: OAuth 2.0 client credentials. Get a token from https://auth.{region}.commercetools.com/oauth/token, then send Authorization: Bearer.',
      'Paging: limit (default 20, at most 500) and offset (at most 10,000). To read everything, sort by id, pass withTotal=false and filter on id greater than the last id of the previous page.',
      'Filtering: the where parameter with a query predicate, for example lastModifiedAt > "2026-11-01T00:00:00.000Z".',
      'Updating: POST to the resource with its current version and a list of actions (at most 500), for example {version: 3, actions: [{action: setDescription, ...}]}. A wrong version returns a ConcurrentModification error. A resource can be addressed by id or by key: /products/key={key}.',
      'Calls: /products, /product-projections (the published view, for reading), /customers, /orders, /orders/order-number={orderNumber}, /inventory, /standalone-prices, /business-units (B2B). For large imports use the Import API.',
      'Main fields. Product draft: key, productType, name, slug, description (each one an object per language), categories, masterVariant {sku, prices, attributes [{name, value}], images}. Customer: email, firstName, lastName, companyName, addresses, customerGroup. Order: orderNumber, customerId, lineItems, totalPrice {currencyCode, centAmount}, orderState, shippingAddress.',
      'Money is in cents (centAmount). Text fields are objects per language such as {en: ..., de: ...}.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'CommercetoolsConnect',
      baseUrl: 'https://api.{region}.commercetools.com/{projectKey}',
      authentication: { type: 'oauthClientCredentials', tokenUrl: 'https://auth.{region}.commercetools.com/oauth/token', clientId: 'secret:CTP_CLIENT_ID', clientSecret: 'secret:CTP_CLIENT_SECRET', credentialsIn: 'header' },
      secrets: [
        { name: 'CTP_CLIENT_ID', label: 'commercetools client id', help: 'From the API client in the Merchant Center.' },
        { name: 'CTP_CLIENT_SECRET', label: 'commercetools client secret', help: 'Shown once when the API client is created.' }
      ],
      test: { method: 'GET', path: '/product-projections', query: { limit: 1 } },
      incoming: {
        name: 'Commercetools-Products-fetch',
        request: { method: 'GET', path: '/product-projections', query: { withTotal: false } },
        paging: { type: 'offset', param: 'offset', sizeParam: 'limit', size: 100 },
        itemsPath: 'results', recordId: 'key'
      },
      outgoing: {
        name: 'Commercetools-Product-POST',
        request: { method: 'POST', path: '/products', body: '&{Payload}' },
        required: ['productType', 'name', 'slug']
      },
      notes: 'POST /products creates. Updates need the current version and a list of update actions. Offset paging stops at 10,000 records.'
    }
  },
  {
    id: 'shopware', name: 'Shopware 6', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'OAuth 2.0 client credentials of an integration', paging: 'page and limit inside the search criteria',
    entities: { products: 'partial', customers: 'partial', orders: 'partial' },
    source: 'https://developer.shopware.com/docs/guides/development/integrations-api/', checked: '13 Nov 2026',
    docs: doc([
      'Shopware 6, Admin API.',
      'Base: https://{shop}/api/...',
      'Sign-in: OAuth 2.0. Create an integration under Settings > System > Integrations, then POST /api/oauth/token with grant_type client_credentials, client_id (the access key ID) and client_secret (the secret access key). The token expires after about 10 minutes, so renew it.',
      'Read: POST /api/search/{entity} with a criteria body: page, limit, filter [{type: equals, field, value}], sort, associations, includes. Entities include product, customer, order, category, product-manufacturer and property-group.',
      'Write one record: POST /api/{entity} and PATCH /api/{entity}/{id}.',
      'Write many: POST /api/_action/sync. Each operation has an entity, an action (upsert or delete) and a payload (a list of records). Upsert creates when the id is new and updates when it exists. The header indexing-behavior: use-queue-indexing speeds up large imports.',
      'Main fields. Product: id, productNumber, name, description, stock, active, taxId, price [{currencyId, gross, net, linked}], manufacturerId, ean, categories, properties, translations. Customer: customerNumber, email, firstName, lastName, groupId. Order: orderNumber, orderDateTime, amountTotal, lineItems, orderCustomer, deliveries, stateId.',
      'IDs are 32-character hex values that you may choose yourself, which makes an upsert repeatable.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'ShopwareConnect',
      baseUrl: 'https://{shop}',
      authentication: { type: 'oauthClientCredentials', tokenUrl: '{baseUrl}/api/oauth/token', clientId: 'secret:SHOPWARE_CLIENT_ID', clientSecret: 'secret:SHOPWARE_CLIENT_SECRET', bodyFormat: 'json' },
      secrets: [
        { name: 'SHOPWARE_CLIENT_ID', label: 'Shopware access key ID', help: 'From Settings > System > Integrations.' },
        { name: 'SHOPWARE_CLIENT_SECRET', label: 'Shopware secret access key', help: 'Shown once when the integration is created.' }
      ],
      test: { method: 'POST', path: '/api/search/product', body: { limit: 1 } },
      incoming: {
        name: 'Shopware-Products-fetch',
        request: { method: 'POST', path: '/api/search/product', body: {} },
        paging: { type: 'page', in: 'body', param: 'page', start: 1, sizeParam: 'limit', size: 100 },
        itemsPath: 'data', recordId: 'productNumber'
      },
      outgoing: {
        name: 'Shopware-Sync-upsert',
        request: { method: 'POST', path: '/api/_action/sync', body: { 'write-products': { entity: 'product', action: 'upsert', payload: ['&{Payload}'] } } },
        required: ['id', 'productNumber', 'name', 'stock', 'taxId', 'price']
      },
      notes: 'id is a 32-character hex value: derive it from the product number so a rerun updates instead of duplicating.'
    }
  },
  {
    id: 'woocommerce', name: 'WooCommerce', role: 'Webshop', style: 'REST (JSON)', can: ['target', 'source'],
    auth: 'Consumer key and secret as Basic Auth over HTTPS', paging: 'page and per_page (at most 100), totals in X-WP-TotalPages',
    entities: { products: 'partial', customers: 'partial', orders: 'partial' },
    source: 'https://woocommerce.github.io/woocommerce-rest-api-docs/', checked: '13 Nov 2026',
    docs: doc([
      'WooCommerce, REST API v3 (runs on WordPress).',
      'Base: https://{site}/wp-json/wc/v3/...',
      'Sign-in: consumer key and consumer secret as HTTP Basic Auth over HTTPS. Create the keys under WooCommerce > Settings > Advanced > REST API.',
      'Paging: page and per_page (default 10, at most 100). The response headers X-WP-Total and X-WP-TotalPages give the totals.',
      'Changes only: modified_after with an ISO date on products and orders.',
      'Calls: GET and POST /products; PUT /products/{id}; /products/{id}/variations; /products/categories; /products/attributes; GET and POST /customers; GET and POST /orders; PUT /orders/{id}. Each list has a /batch endpoint that takes create, update and delete lists in one call.',
      'Main fields. Product: name, type, sku, regular_price, description, short_description, categories [{id}], images [{src}], attributes, manage_stock, stock_quantity, status, meta_data. Customer: email, first_name, last_name, billing, shipping. Order: status, customer_id, billing, shipping, line_items [{product_id, quantity}], shipping_lines, total.',
      'Products are identified by a numeric id. Find a product by SKU with GET /products?sku=...',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'WooCommerceConnect',
      baseUrl: 'https://{site}/wp-json/wc/v3',
      authentication: { type: 'basic', username: 'secret:WC_CONSUMER_KEY', password: 'secret:WC_CONSUMER_SECRET' },
      secrets: [
        { name: 'WC_CONSUMER_KEY', label: 'WooCommerce consumer key', help: 'WooCommerce > Settings > Advanced > REST API.' },
        { name: 'WC_CONSUMER_SECRET', label: 'WooCommerce consumer secret', help: 'Shown once when the key is created.' }
      ],
      test: { method: 'GET', path: '/products', query: { per_page: 1 } },
      incoming: {
        name: 'WooCommerce-Products-fetch',
        request: { method: 'GET', path: '/products', query: {} },
        paging: { type: 'page', param: 'page', start: 1, sizeParam: 'per_page', size: 100, totalPagesHeader: 'X-WP-TotalPages' },
        itemsPath: '@', recordId: 'sku'
      },
      outgoing: {
        name: 'WooCommerce-Products-batch',
        request: { method: 'POST', path: '/products/batch', body: { create: ['&{Payload}'] } },
        required: ['name', 'sku', 'regular_price']
      },
      notes: 'Products are found by numeric id. Look up an existing product with GET /products?sku=... first and send it under "update" instead of "create" when it exists.'
    }
  },
  {
    id: 'business-central', name: 'Microsoft Dynamics 365 Business Central', role: 'ERP', style: 'API v2.0 (OData V4)', can: ['source', 'target'],
    auth: 'OAuth 2.0 with Microsoft Entra ID', paging: 'Follow "@odata.nextLink" until it is missing',
    entities: { products: 'partial', customers: 'partial', orders: 'partial', invoices: 'partial', stock: 'partial' },
    source: 'https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/', checked: '13 Nov 2026',
    docs: doc([
      'Microsoft Dynamics 365 Business Central, API v2.0 (OData V4). This is the cloud successor of Dynamics NAV.',
      'Base: https://api.businesscentral.dynamics.com/v2.0/{environment}/api/v2.0/companies({companyId})/... Get the company id from GET .../api/v2.0/companies.',
      'Sign-in: OAuth 2.0 with Microsoft Entra ID (client credentials for service-to-service). Send Authorization: Bearer.',
      'Paging: records are under value. Follow @odata.nextLink until it is missing.',
      'Filtering: OData $filter, $select and $expand, for example $filter=lastModifiedDateTime gt 2026-11-01T00:00:00Z.',
      'Updating: PATCH needs the header If-Match with the @odata.etag of the record. A stale tag is rejected, so read the record first.',
      'Calls: items, itemCategories, unitsOfMeasure, customers, vendors, salesOrders, salesOrderLines, salesInvoices, salesShipments, paymentTerms, shipmentMethods. Change notifications: POST .../api/v2.0/subscriptions (webhooks).',
      'Main fields. Item: number, displayName, type, itemCategoryCode, blocked, gtin, unitPrice, unitCost, inventory, baseUnitOfMeasureCode, lastModifiedDateTime. Customer: number, displayName, addressLine1, city, postalCode, country, phoneNumber, email, taxRegistrationNumber, currencyCode, paymentTermsId, blocked. Sales order: number, externalDocumentNumber, orderDate, customerNumber, currencyCode, status, totalAmountIncludingTax. Order line: lineType, lineObjectNumber, description, quantity, unitPrice.',
      'Custom tables and fields need a custom API page built by the Business Central partner.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'BusinessCentralConnect',
      baseUrl: 'https://api.businesscentral.dynamics.com/v2.0/{environment}/api/v2.0/companies({companyId})',
      authentication: { type: 'oauthClientCredentials', tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token', clientId: 'secret:BC_CLIENT_ID', clientSecret: 'secret:BC_CLIENT_SECRET', scope: 'https://api.businesscentral.dynamics.com/.default' },
      secrets: [
        { name: 'BC_CLIENT_ID', label: 'Entra ID application (client) id', help: 'From the app registration in Microsoft Entra ID.' },
        { name: 'BC_CLIENT_SECRET', label: 'Entra ID client secret', help: 'A client secret of that app registration.' }
      ],
      test: { method: 'GET', path: '/items', query: { $top: 1 } },
      incoming: {
        name: 'BusinessCentral-Items-fetch',
        request: { method: 'GET', path: '/items', query: {} },
        paging: { type: 'nextLink', path: '"@odata.nextLink"' },
        itemsPath: 'value', recordId: 'number'
      },
      outgoing: {
        name: 'BusinessCentral-Item-POST',
        request: { method: 'POST', path: '/items', body: '&{Payload}' },
        required: []
      },
      notes: 'POST creates. PATCH an existing record needs If-Match with its @odata.etag.'
    }
  },
  {
    id: 'sap-s4hana', name: 'SAP S/4HANA Cloud', role: 'ERP', style: 'OData V2 and V4', can: ['source', 'target'],
    auth: 'Communication user from a communication arrangement, or OAuth 2.0', paging: '$top and $skip; follow the __next link',
    entities: { products: 'partial', customers: 'partial', orders: 'partial' },
    source: 'https://api.sap.com/', checked: '13 Nov 2026',
    docs: doc([
      'SAP S/4HANA Cloud, OData APIs. All services are listed on the SAP Business Accelerator Hub (api.sap.com).',
      'Base: https://{host}/sap/opu/odata/sap/{SERVICE}/{EntitySet} for OData V2. Newer OData V4 services live under /sap/opu/odata4/...',
      'Access: an administrator creates a communication system, a communication user and a communication arrangement for the scenario. Products: SAP_COM_0009. Business partners, customers and suppliers: SAP_COM_0008. Sales orders: SAP_COM_0109.',
      'Sign-in: the communication user (basic authentication or a client certificate), or OAuth 2.0.',
      'Writing: first send a GET with the header x-csrf-token: Fetch. Then send the returned token and the session cookies with the POST or PATCH.',
      'Reading: $filter, $select, $expand, $top and $skip, and $format=json for JSON. Long lists return a __next link; follow it.',
      'Services: API_PRODUCT_SRV (A_Product, with to_Description for texts per language), API_BUSINESS_PARTNER (A_BusinessPartner, A_Customer, A_BusinessPartnerAddress, A_CustomerSalesArea), API_SALES_ORDER_SRV (A_SalesOrder, A_SalesOrderItem).',
      'Main fields. Product: Product, ProductType, BaseUnit, ProductGroup, GrossWeight, WeightUnit. Product description: Product, Language, ProductDescription. Business partner: BusinessPartner, BusinessPartnerCategory, BusinessPartnerFullName, OrganizationBPName1. Sales order: SalesOrderType, SalesOrganization, DistributionChannel, OrganizationDivision, SoldToParty, PurchaseOrderByCustomer. Items under to_Item: Material, RequestedQuantity.',
      'A sales order with its items is created in one call: the header with to_Item inside it (a deep insert).',
      'On-premise and private cloud systems expose the same services after activation, often behind a Cloud Connector.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'S4HANAConnect',
      baseUrl: 'https://{host}/sap/opu/odata/sap',
      authentication: { type: 'basic', username: 'secret:SAP_COMM_USER', password: 'secret:SAP_COMM_PASSWORD' },
      secrets: [
        { name: 'SAP_COMM_USER', label: 'SAP communication user', help: 'The user of the communication arrangement.' },
        { name: 'SAP_COMM_PASSWORD', label: 'SAP communication user password', help: 'The password of that user.' }
      ],
      test: { method: 'GET', path: '/API_PRODUCT_SRV/A_Product', query: { $format: 'json', $top: 1 } },
      incoming: {
        name: 'S4HANA-Products-fetch',
        request: { method: 'GET', path: '/API_PRODUCT_SRV/A_Product', query: { $format: 'json' } },
        paging: { type: 'nextLink', path: 'd.__next' },
        itemsPath: 'd.results', recordId: 'Product'
      },
      outgoing: null,
      notes: 'Writing needs an x-csrf-token fetch with session cookies first. This engine does not do that yet, so S/4HANA can be a source only in this POC.'
    }
  },
  {
    id: 'exact-online', name: 'Exact Online', role: 'ERP', style: 'REST (OData)', can: ['source', 'target'],
    auth: 'OAuth 2.0, access token valid for 10 minutes', paging: '60 records per call; follow the __next link',
    entities: { products: 'partial', customers: 'partial', orders: 'partial', invoices: 'partial' },
    source: 'https://support.exactonline.com/community/s/article/All-All-DNO-Content-dosanddonts', checked: '13 Nov 2026',
    docs: doc([
      'Exact Online, REST API (OData).',
      'Base: https://start.exactonline.{country}/api/v1/{division}/{service}/{resource}, for example .../api/v1/{division}/logistics/Items. The division is the number of the company.',
      'Sign-in: OAuth 2.0 authorization code. A user approves the app once; store the refresh token. An access token is valid for 10 minutes, and a new one can only be requested about 9.5 minutes after the last.',
      'Paging: 60 records per call. Follow the __next link (it carries a $skiptoken) until it is missing. Bulk and sync endpoints return up to 1,000 records per call.',
      'Limits: 60 calls per minute and 5,000 calls per day, per company. Prefer the sync endpoints for large or repeated reads.',
      'Reading: $select and $filter. The sync endpoints return the records changed since a Timestamp value, which is the easiest way to read changes only.',
      'Common resources: logistics/Items, crm/Accounts, salesorder/SalesOrders (with SalesOrderLines), salesinvoice/SalesInvoices. Check the exact resource names in the REST API reference.',
      'Main fields. Item: Code, Description, Barcode, Unit, ItemGroup. Account: Code, Name, Email, Phone, AddressLine1, Postcode, City, Country, VATNumber. Sales order: OrderedBy (the account), OrderDate, YourRef, Description, SalesOrderLines [{Item, Quantity}].',
      'Records are linked by GUID, so first look up the GUID of an item or account by its Code. Webhooks exist for near real-time changes.',
      'The field names above are the common ones. For the full list use the official reference or paste a sample record.'
    ]),
    setup: {
      connectionName: 'ExactOnlineConnect',
      baseUrl: 'https://start.exactonline.{country}/api/v1/{division}',
      authentication: { type: 'oauthRefreshToken', tokenUrl: 'https://start.exactonline.{country}/api/oauth2/token', clientId: 'secret:EXACT_CLIENT_ID', clientSecret: 'secret:EXACT_CLIENT_SECRET', refreshToken: 'secret:EXACT_REFRESH_TOKEN' },
      minIntervalMs: 1000,
      secrets: [
        { name: 'EXACT_CLIENT_ID', label: 'Exact Online client id', help: 'From the app in the Exact App Center.' },
        { name: 'EXACT_CLIENT_SECRET', label: 'Exact Online client secret', help: 'From the same app.' },
        { name: 'EXACT_REFRESH_TOKEN', label: 'Exact Online refresh token', help: 'From the one-time approval of the app. The engine keeps the new refresh token Exact returns.' }
      ],
      test: { method: 'GET', path: '/logistics/Items', query: { $select: 'Code,Description', $top: 1 } },
      incoming: {
        name: 'ExactOnline-Items-fetch',
        request: { method: 'GET', path: '/logistics/Items', query: { $select: 'Code,Description,Barcode,Unit,ItemGroup' } },
        paging: { type: 'nextLink', path: 'd.__next' },
        itemsPath: 'd.results', recordId: 'Code'
      },
      outgoing: {
        name: 'ExactOnline-Item-POST',
        request: { method: 'POST', path: '/logistics/Items', body: '&{Payload}' },
        required: ['Code', 'Description']
      },
      notes: 'At most 60 calls per minute, so the connection waits 1 second between calls. A new access token can only be requested about 9.5 minutes after the last one.'
    }
  },
  {
    id: 'akeneo', name: 'Akeneo PIM', role: 'PIM', style: 'REST (JSON)', can: ['source', 'target'],
    auth: 'OAuth token from /api/oauth/v1/token, then a bearer token', paging: 'search_after: follow _links.next.href',
    entities: { products: 'partial' },
    source: 'https://api.akeneo.com/api-reference.html', checked: '13 Nov 2026',
    docs: doc([
      'Akeneo PIM, REST API.',
      'Base: https://{pim-host}/api/rest/v1/...',
      'Sign-in: POST /api/oauth/v1/token to get a token (a connection gives a client id and secret plus an API user), then send Authorization: Bearer. Apps use OAuth 2.0.',
      'Paging: add pagination_type=search_after and limit (up to 100), then follow _links.next.href until it is missing. The default page-number method stops at 10,000 records.',
      'Changes only: search={"updated":[{"operator":">","value":"2026-11-01 00:00:00"}]}. The operator SINCE LAST N DAYS also works.',
      'Read: GET /products-uuid (use locales, scope and attributes to trim the answer), /product-models, /families, /attributes, /attributes/{code}/options, /categories, /channels, /locales, /media-files.',
      'Write: PATCH /products-uuid/{uuid} creates or updates one product. PATCH /products-uuid with Content-Type application/vnd.akeneo.collection+json takes one JSON product per line and answers with one status per line.',
      'Product shape: uuid, enabled, family, categories [codes], parent, values, created, updated, associations. Inside values every attribute is a list of {locale, scope, data}, for example values.name = [{locale: en_US, scope: null, data: Top}].',
      'So a text is picked by attribute code + locale + scope (the channel). Agree with the client which channel and which locales feed the target.',
      'Products with variants: shared values are on the product model (the parent), variant values on the product.',
      'Attribute codes differ per client. Paste a sample product to get the real attribute codes.'
    ]),
    setup: {
      connectionName: 'AkeneoConnect',
      baseUrl: 'https://{pim-host}',
      authentication: { type: 'oauthPassword', tokenUrl: '{baseUrl}/api/oauth/v1/token', clientId: 'secret:AKENEO_CLIENT_ID', clientSecret: 'secret:AKENEO_CLIENT_SECRET', username: 'secret:AKENEO_USER', password: 'secret:AKENEO_PASSWORD', credentialsIn: 'header', bodyFormat: 'json' },
      secrets: [
        { name: 'AKENEO_CLIENT_ID', label: 'Akeneo client id', help: 'From the connection in Akeneo (Connect > Connection settings).' },
        { name: 'AKENEO_CLIENT_SECRET', label: 'Akeneo secret', help: 'From the same connection.' },
        { name: 'AKENEO_USER', label: 'Akeneo API user name', help: 'The user name of the connection.' },
        { name: 'AKENEO_PASSWORD', label: 'Akeneo API user password', help: 'The password of the connection user.' }
      ],
      test: { method: 'GET', path: '/api/rest/v1/products-uuid', query: { limit: 1 } },
      incoming: {
        name: 'Akeneo-Products-fetch',
        request: { method: 'GET', path: '/api/rest/v1/products-uuid', query: { pagination_type: 'search_after', limit: 100 } },
        paging: { type: 'nextLink', path: '_links.next.href' },
        itemsPath: '_embedded.items', recordId: 'uuid'
      },
      outgoing: {
        name: 'Akeneo-Product-PATCH',
        request: { method: 'PATCH', path: '/api/rest/v1/products-uuid/&{Payload.uuid}', body: '&{Payload}' },
        required: ['uuid']
      },
      notes: 'Values sit in values.<attribute> as a list of {locale, scope, data}. Pick by locale and channel, for example values.name[?locale==`en_US`].data | [0].'
    }
  },
  {
    id: 'salesforce', name: 'Salesforce', role: 'CRM', style: 'REST (JSON)', can: ['source', 'target'],
    auth: 'OAuth 2.0 through a connected app', paging: 'Up to 2,000 rows; call nextRecordsUrl until done is true',
    entities: { customers: 'partial', products: 'partial', orders: 'partial', prices: 'partial' },
    source: 'https://developer.salesforce.com/docs/platform/api-rest/guide/resources-sobject-upsert-patch.html', checked: '13 Nov 2026',
    docs: doc([
      'Salesforce, REST API.',
      'Base: https://{my-domain}.my.salesforce.com/services/data/v{XX.X}/...',
      'Sign-in: OAuth 2.0 through a connected app (client credentials or JWT bearer for server-to-server). Send Authorization: Bearer.',
      'Read: GET /query?q={SOQL}, for example SELECT Id, Name FROM Account WHERE LastModifiedDate > 2026-11-01T00:00:00Z. At most 2,000 rows per call. When done is false, call nextRecordsUrl until it is true.',
      'Create or update in one call: PATCH /sobjects/{Object}/{ExternalIdField}/{value}. It creates when the external ID is new and updates when it exists. Add updateOnly=true to never create.',
      'Many records: PATCH /composite/sobjects/{Object}/{ExternalIdField} takes up to 200 records. For tens of thousands of records use Bulk API 2.0 (CSV jobs).',
      'Limits: a daily API request allowance per org, shown in the Sforce-Limit-Info response header and at GET /limits.',
      'Main objects and fields. Account: Name, AccountNumber, Phone, BillingStreet, BillingCity, BillingPostalCode, BillingCountry. Contact: FirstName, LastName, Email, AccountId. Product2: Name, ProductCode, StockKeepingUnit, Description, IsActive. PricebookEntry: Pricebook2Id, Product2Id, UnitPrice. Order: AccountId, EffectiveDate, Status, Pricebook2Id. OrderItem: Product2Id, Quantity, UnitPrice.',
      'Add a unique external ID field on each object you sync, holding the key of the other system. Custom fields end in __c.',
      'The field names above are the standard ones. Every org has custom fields: paste a sample record or the field list.'
    ]),
    setup: {
      connectionName: 'SalesforceConnect',
      baseUrl: 'https://{my-domain}.my.salesforce.com',
      authentication: { type: 'oauthClientCredentials', tokenUrl: 'https://{my-domain}.my.salesforce.com/services/oauth2/token', clientId: 'secret:SF_CLIENT_ID', clientSecret: 'secret:SF_CLIENT_SECRET' },
      secrets: [
        { name: 'SF_CLIENT_ID', label: 'Salesforce consumer key', help: 'From the connected app.' },
        { name: 'SF_CLIENT_SECRET', label: 'Salesforce consumer secret', help: 'From the connected app.' }
      ],
      test: { method: 'GET', path: '/services/data/v{XX.X}/limits' },
      incoming: {
        name: 'Salesforce-Product2-query',
        request: { method: 'GET', path: '/services/data/v{XX.X}/query', query: { q: 'SELECT Id, Name, ProductCode, StockKeepingUnit, Description, IsActive FROM Product2' } },
        paging: { type: 'nextLink', path: 'nextRecordsUrl' },
        itemsPath: 'records', recordId: 'ProductCode'
      },
      outgoing: {
        name: 'Salesforce-Product2-upsert',
        request: { method: 'PATCH', path: '/services/data/v{XX.X}/sobjects/Product2/{ExternalIdField}/&{ExternalId}', body: '&{Payload}' },
        required: ['Name']
      },
      notes: 'Put the external ID value at the root of the record as ExternalId; the body is the Payload. Custom fields end in __c.'
    }
  },
  {
    id: 'hubspot', name: 'HubSpot', role: 'CRM', style: 'REST (JSON)', can: ['source', 'target'],
    auth: 'Bearer access token of a private app, or OAuth', paging: 'limit (at most 100) and after, from paging.next.after',
    entities: { customers: 'partial', products: 'partial' },
    source: 'https://developers.hubspot.com/docs/api-reference/latest/crm/using-object-apis', checked: '13 Nov 2026',
    docs: doc([
      'HubSpot, CRM object APIs.',
      'Base: https://api.hubapi.com/crm/v3/objects/{object}. Newer date-versioned paths look like /crm/objects/2026-09/{object}.',
      'Sign-in: Authorization: Bearer with the access token of a private app, or OAuth for a public app.',
      'Paging: limit (at most 100) and after. Take the next value from paging.next.after. When it is missing you are done.',
      'Search: POST /crm/v3/objects/{object}/search with filterGroups, sorts, properties, limit (at most 200) and after. Search is limited to 5 requests per second.',
      'Batch: /batch/create, /batch/update, /batch/upsert and /batch/read take up to 100 records per call.',
      'Limits: about 100 to 190 calls per 10 seconds per app, depending on the plan, plus a daily allowance per account.',
      'Objects: contacts, companies, deals, products, line_items, tickets and custom objects. Records are linked with associations.',
      'Main properties. Contact: email, firstname, lastname, phone, company. Company: name, domain, phone, city, country. Deal: dealname, amount, dealstage, pipeline, closedate. Product: name, price, hs_sku, description.',
      'Values live inside properties, for example {properties: {email: ...}}. Ask for the properties you need with ?properties=a,b, because only a few are returned by default. Changes only: search on hs_lastmodifieddate (lastmodifieddate for contacts).',
      'Every account has custom properties: paste a sample record or the property list.'
    ]),
    setup: {
      connectionName: 'HubSpotConnect',
      baseUrl: 'https://api.hubapi.com',
      authentication: { type: 'bearer', token: 'secret:HUBSPOT_TOKEN' },
      secrets: [{ name: 'HUBSPOT_TOKEN', label: 'HubSpot private app access token', help: 'From Settings > Integrations > Private apps.' }],
      test: { method: 'GET', path: '/crm/v3/objects/products', query: { limit: 1 } },
      incoming: {
        name: 'HubSpot-Products-fetch',
        request: { method: 'GET', path: '/crm/v3/objects/products', query: { properties: 'name,price,hs_sku,description' } },
        paging: { type: 'cursor', param: 'after', cursorPath: 'paging.next.after' },
        itemsPath: 'results', recordId: 'properties.hs_sku'
      },
      outgoing: {
        name: 'HubSpot-Product-POST',
        request: { method: 'POST', path: '/crm/v3/objects/products', body: { properties: '&{Payload}' } },
        required: ['name']
      },
      notes: 'POST creates a new record each time. For create-or-update use /crm/v3/objects/products/batch/upsert with an id property such as hs_sku.'
    }
  },

  // ---- Any other REST API ----
  {
    id: 'rest', name: 'Any REST API (JSON)', role: 'Other', style: 'REST (JSON)', can: ['source', 'target'], generic: true,
    auth: 'Depends on the system: pick it on the Connections tab', paging: 'Depends on the system: pick it on the Incoming tab',
    entities: {},
    docs: doc([
      'A starting point for a system that is not in the library. Nothing here is specific to one system.',
      'Before mapping: read the system\'s API reference, or add it to the library on the Library tab so the assistant has it in its background.',
      'Test a cheap list call first and read where the list sits in the answer (items, data, value, results, or a bare list) and how the next page is found (a page number, an offset, a cursor in the body, a next link in the body, or a Link header).',
      'For writing, find the create-or-update call, its key and its required fields. Prefer an upsert on a stable business key over search-then-create.',
      'Map only from field names in a real sample or the documentation.'
    ]),
    setup: {
      connectionName: 'RestConnect',
      baseUrl: 'https://{host}/api',
      authentication: { type: 'bearer', token: 'secret:API_TOKEN' },
      secrets: [{ name: 'API_TOKEN', label: 'API token', help: 'The token or key of the system. Change the sign-in type on the Connections tab if it uses another method.' }],
      test: { method: 'GET', path: '/{list-endpoint}' },
      incoming: {
        name: 'Rest-fetch',
        request: { method: 'GET', path: '/{list-endpoint}', query: {} },
        paging: { type: 'page', param: 'page', start: 1, sizeParam: 'limit', size: 100 },
        itemsPath: 'items', recordId: null
      },
      outgoing: {
        name: 'Rest-PUT',
        request: { method: 'PUT', path: '/{resource}/&{Payload.key}', body: '&{Payload}' },
        required: []
      },
      notes: 'Test the list call first and read where the list and the next page live, then adjust the pattern to items and the paging.'
    }
  },

  // ---- Local demo systems (the mock started by examples/serve-mock.js) ----
  {
    id: 'demo-pim', name: 'Demo PIM (local mock)', role: 'Local demo', style: 'JSON feed', can: ['source'], demo: true,
    auth: 'API key in the "apikey" header', paging: 'Cursor: meta.cursor until meta.hasNext is false',
    entities: { products: 'full' },
    docs: doc([
      'Local stand-in for a PIM feed, started with: node examples/serve-mock.js (port 4010). Not a real system.',
      'Base: http://127.0.0.1:4010/pim. Sign-in: API key in the header "apikey" (the value is in the README).',
      'GET /feed/items/2?filter=ItemSetCode=NDK[&cursor=..] lists sales items, 2 per page over 2 pages. Answer: {Items: [...], meta: {cursor, hasNext}}.',
      'GET /feed/products/1?filter=Code=..,ManufacturerCode=.. looks up one product. Answer: {Products: [...]} (empty when unknown).',
      'Item fields: Code, ItemSetCode, OrderUnitCode (null on one item), GTIN, ProductCode, ProductManufacturerCode. Every value is wrapped as {"Value": ...}.',
      'Product fields: Code, Brand, Type, ShortDescription (Value is an object per language: en-GB, nl-NL).'
    ]),
    setup: {
      connectionName: 'DemoPimConnect',
      baseUrl: 'http://127.0.0.1:4010/pim',
      authentication: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:DEMO_PIM_KEY' },
      secrets: [{ name: 'DEMO_PIM_KEY', label: 'Demo PIM API key', help: 'The mock value is in the README under "POC dashboard".' }],
      test: { method: 'GET', path: '/feed/products/1', query: { filter: 'Code=110923' } },
      incoming: {
        name: 'DemoPim-Item-Feed-fetch',
        request: { method: 'GET', path: '/feed/items/2', query: { filter: 'ItemSetCode=NDK' } },
        paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' },
        itemsPath: 'Items', recordId: 'Code.Value'
      },
      outgoing: null,
      notes: 'Look up the product of an item with GET /feed/products/1?filter=Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}.'
    }
  },
  {
    id: 'demo-shop', name: 'Demo webshop (local mock)', role: 'Local demo', style: 'REST (JSON)', can: ['target', 'source'], demo: true,
    auth: 'OAuth 2.0 client credentials', paging: 'page and per_page, until meta.total_pages',
    entities: { products: 'full', customers: 'full', orders: 'full', stock: 'full', prices: 'full', invoices: 'full' },
    docs: doc([
      'Local stand-in for a webshop API, started with: node examples/serve-mock.js (port 4010). Not a real system.',
      'Base: http://127.0.0.1:4010/shop. Sign-in: OAuth 2.0 client credentials at http://127.0.0.1:4010/oauth/token (form body; the client id and secret are in the README).',
      'PUT /product/{key} with a JSON body creates or replaces a product. It answers 400 {"uom": ["This field is required."]} when uom is missing, and 429 once for key 93100428 (the engine retries).',
      'Product fields: key, code, name, uom, brand, ean, catalogs, active, translations [{lang, value}].',
      'GET /api/customers and GET /api/orders list the shop\'s customers and orders: page and per_page, answer {data: [...], meta: {total_pages}}. One customer and one order are guest checkouts without a customer number.',
      'PUT /stock/{sku} {sku, quantity, location}, PUT /prices/{sku} {sku, price, currency} and PUT /invoices/{number} {number, total, ...} take what the ERP sends; quantity, price and total must be numbers.',
      'GET /odata/Customers is a cheap call for a connection test.'
    ]),
    setup: {
      connectionName: 'DemoShopConnect',
      baseUrl: 'http://127.0.0.1:4010/shop',
      authentication: { type: 'oauthClientCredentials', tokenUrl: 'http://127.0.0.1:4010/oauth/token', clientId: 'secret:DEMO_SHOP_CLIENT_ID', clientSecret: 'secret:DEMO_SHOP_CLIENT_SECRET' },
      secrets: [
        { name: 'DEMO_SHOP_CLIENT_ID', label: 'Demo webshop client id', help: 'The mock value is in the README under "POC dashboard".' },
        { name: 'DEMO_SHOP_CLIENT_SECRET', label: 'Demo webshop client secret', help: 'The mock value is in the README under "POC dashboard".' }
      ],
      test: { method: 'GET', path: '/odata/Customers' },
      incoming: null,
      outgoing: {
        name: 'DemoShop-Product-PUT',
        request: { method: 'PUT', path: '/product/&{Payload.key}', body: '&{Payload}' },
        required: ['key', 'code', 'name', 'uom']
      },
      notes: 'PUT replaces the whole product. uom is required.'
    }
  },
  {
    id: 'demo-erp', name: 'Demo ERP (local mock)', role: 'Local demo', style: 'REST (JSON)', can: ['source', 'target'], demo: true,
    auth: 'User name and password (basic authentication)', paging: 'page and pageSize, until totalPages',
    entities: { customers: 'full', orders: 'full', stock: 'full', prices: 'full', invoices: 'full' },
    docs: doc([
      'Local stand-in for an ERP, started with: node examples/serve-mock.js (port 4010). Not a real system.',
      'Base: http://127.0.0.1:4010/erp. Sign-in: basic authentication (the user name and password are in the README).',
      'Customers and sales orders go in: PUT /customers/{number} {number, name, email, phone, street, postal_code, city, country} (name is required); POST /sales-orders {externalOrderNo, orderDate, customerNumber, currency, lines: [{itemNo, description, quantity, unitPrice}]}.',
      'A sales order needs a customer that exists in the ERP (10001 and 10002 do), and every line needs an itemNo and a quantity above 0. The same externalOrderNo twice gives back the first order instead of a second one.',
      'Stock, prices and invoices come out: GET /stock, GET /prices and GET /invoices, page and pageSize, answer {items: [...], totalPages}.',
      'Stock: itemNo, location, quantity, lastModified. Price: itemNo, currency, unitPrice, priceGroup, validFrom. Invoice: invoiceNo, invoiceDate, dueDate, customerNo, orderNo, externalOrderNo (the webshop order number), amountInclVat, currency, status.',
      'GET /ping is a cheap call for a connection test.'
    ]),
    setup: {
      connectionName: 'DemoErpConnect',
      baseUrl: 'http://127.0.0.1:4010/erp',
      authentication: { type: 'basic', username: 'secret:DEMO_ERP_USER', password: 'secret:DEMO_ERP_PASSWORD' },
      secrets: [
        { name: 'DEMO_ERP_USER', label: 'Demo ERP user name', help: 'The mock value is in the README.' },
        { name: 'DEMO_ERP_PASSWORD', label: 'Demo ERP password', help: 'The mock value is in the README.' }
      ],
      test: { method: 'GET', path: '/ping' },
      incoming: null,
      outgoing: null,
      notes: 'The list and write call depend on what moves: customers and orders go in, stock, prices and invoices come out.'
    }
  }
];

module.exports = { CONNECTORS };
