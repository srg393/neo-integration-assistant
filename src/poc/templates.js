'use strict';
/**
 * Product-integration templates: starting points the bot fills in.
 * They hold no secrets, only the names of the secrets each system needs.
 */
module.exports = {
  sources: [
    {
      id: 'compano', name: 'Compano PIM (JSON feed)',
      connector: { auth: { type: 'apiKeyHeader', header: 'apikey', value: 'secret:PIM_API_KEY' } },
      secrets: ['PIM_API_KEY'],
      incoming: {
        request: { method: 'GET', path: '/api/feed/v2/{itemFeedName}/{pageSize}', query: { filter: 'ItemSetCode=NDK' } },
        paging: { type: 'cursor', param: 'cursor', cursorPath: 'meta.cursor', hasMorePath: 'meta.hasNext' },
        itemsPath: 'Items'
      },
      notes: 'Items point to their product with ProductCode + ProductManufacturerCode; look the product up on the product feed with filter=Code=..,ManufacturerCode=... Values are wrapped as {"Value": ...}. One call at a time.'
    },
    {
      id: 'akeneo', name: 'Akeneo PIM',
      connector: { auth: { type: 'oauthPassword', tokenUrl: '{baseUrl}/api/oauth/v1/token', clientId: 'secret:AKENEO_CLIENT_ID', clientSecret: 'secret:AKENEO_CLIENT_SECRET', username: 'secret:AKENEO_USER', password: 'secret:AKENEO_PASSWORD', credentialsIn: 'header', bodyFormat: 'json' } },
      secrets: ['AKENEO_CLIENT_ID', 'AKENEO_CLIENT_SECRET', 'AKENEO_USER', 'AKENEO_PASSWORD'],
      incoming: {
        request: { method: 'GET', path: '/api/rest/v1/products-uuid', query: { pagination_type: 'search_after', limit: 100 } },
        paging: { type: 'nextLink', path: '_links.next.href' },
        itemsPath: '_embedded.items'
      },
      notes: 'Values sit in values.<attribute> as a list of {locale, scope, data}. Pick by locale and channel, for example values.name[?locale==`en_US`].data | [0].'
    },
    {
      id: 'rest', name: 'Any REST API with JSON',
      connector: { auth: { type: 'bearer', token: 'secret:SOURCE_TOKEN' } },
      secrets: ['SOURCE_TOKEN'],
      incoming: { request: { method: 'GET', path: '/products' }, paging: { type: 'page', param: 'page', sizeParam: 'limit', size: 100 }, itemsPath: 'items' },
      notes: 'Test the list call first and read where the list and the next page live.'
    }
  ],
  targets: [
    {
      id: 'cloudsuite', name: 'CloudSuite',
      connector: { auth: { type: 'bearer', token: 'secret:SHOP_TOKEN' } },
      secrets: ['SHOP_TOKEN'],
      send: { method: 'PUT', path: '/product/&{Payload.key}', body: '&{Payload}' },
      required: ['key', 'code', 'name', 'uom', 'active'],
      notes: 'PUT replaces the whole product. Unit, brand, catalogs and attributes must exist first. Translations are [{lang, value}] with a non-empty value.'
    },
    {
      id: 'shopware', name: 'Shopware 6',
      connector: { auth: { type: 'oauthClientCredentials', tokenUrl: '{baseUrl}/api/oauth/token', clientId: 'secret:SHOPWARE_CLIENT_ID', clientSecret: 'secret:SHOPWARE_CLIENT_SECRET', bodyFormat: 'json' } },
      secrets: ['SHOPWARE_CLIENT_ID', 'SHOPWARE_CLIENT_SECRET'],
      send: { method: 'POST', path: '/api/_action/sync', body: { 'write-products': { entity: 'product', action: 'upsert', payload: ['&{Payload}'] } } },
      required: ['id', 'productNumber', 'name', 'stock', 'taxId', 'price'],
      notes: 'Upsert through the sync API. id is a 32-character hex value; derive it from the product number so a rerun updates instead of duplicating.'
    },
    {
      id: 'woocommerce', name: 'WooCommerce',
      connector: { auth: { type: 'basic', username: 'secret:WC_KEY', password: 'secret:WC_SECRET' } },
      secrets: ['WC_KEY', 'WC_SECRET'],
      send: { method: 'POST', path: '/wp-json/wc/v3/products/batch', body: { create: ['&{Payload}'] } },
      required: ['name', 'sku', 'regular_price'],
      notes: 'Products are found by numeric id; look up an existing product with GET /wp-json/wc/v3/products?sku=... first and update instead of create when it exists.'
    },
    {
      id: 'rest', name: 'Any REST API with JSON',
      connector: { auth: { type: 'bearer', token: 'secret:TARGET_TOKEN' } },
      secrets: ['TARGET_TOKEN'],
      send: { method: 'PUT', path: '/products/&{Payload.sku}', body: '&{Payload}' },
      required: [],
      notes: 'Read the target documentation for the create-or-update call and its required fields.'
    }
  ]
};
