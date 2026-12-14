'use strict';
/**
 * Field lists for the automatic mapping, per system and record type. No secrets.
 *
 *   read   one record as the system's list call returns it (the source side):
 *            example   a realistic record: the mapping reads its paths and shows its values
 *            concepts  what a path means when its name does not say it, e.g. { 'Type.Value': 'mpn' };
 *                      a list gives a first and a second meaning; an object adds options:
 *                      { concept, inverse: true } (blocked = not active), activeValues (values that mean active)
 *            lookups   calls that complete each record; their fields are the example's paths under "as"
 *            ignore    paths that are never mapped (metadata)
 *   write  the payload of the system's write call (the target side): [path, concept, type, options]
 *
 * Paths are JMESPath; [0] is the first item. On the write side also:
 *   list[].field          one entry per item of a source list (order lines)
 *   list[key=CODE].value  one entry in a list of key/value pairs (attributes)
 * Types: text, number, boolean, list, json, status (options.values {true, false}),
 *   translations (options.format: lang2 = [{lang, value}]), localized ({en: ...}),
 *   akeneo (a value list), akeneoLocalized, akeneoPrice, id32 (32 hex), uuid
 * Options: required, default (a fixed value when no source fits), ref (must exist in the target
 *   first), also (second meanings), lookupOf (the target wants an id: find it by this meaning),
 *   inverse (true means not active), root (outside the Payload), with (extra keys of a list entry),
 *   note, label.
 *
 * The field names are the common ones from each vendor's documentation. Clients add their own
 * fields and attribute codes, so a real sample record always wins over these lists.
 */

const C = (label, names, extra) => ({ label, names, ...(extra || {}) });

/* What a field means, with the names it goes by in different systems. */
const ADDRESS = {
  first_name: C('First name', ['first name', 'firstname', 'given name', 'forename']),
  last_name: C('Last name', ['last name', 'lastname', 'surname', 'family name']),
  company: C('Company', ['company', 'company name', 'organization', 'organisation', 'organization name', 'organization bp name 1', 'account name']),
  street: C('Street', ['street', 'address', 'address line 1', 'address 1', 'address1', 'street name', 'street 1', 'street address', 'address line1', 'billing street']),
  street2: C('Address line 2', ['address line 2', 'address 2', 'address2', 'street 2']),
  city: C('City', ['city', 'city name', 'town', 'billing city']),
  postal_code: C('Postal code', ['postal code', 'postcode', 'post code', 'zip', 'zip code', 'zipcode', 'billing postal code']),
  country: C('Country', ['country', 'country code', 'country id', 'country region code', 'country iso 2', 'billing country', 'country code v 2']),
  state: C('State or province', ['state', 'province', 'region', 'province code', 'state or province']),
  phone: C('Phone', ['phone', 'phone number', 'telephone', 'tel', 'mobile', 'phone no']),
  email: C('E-mail', ['email', 'e mail', 'email address', 'mail', 'customer email'])
};

const CONCEPTS = {
  products: {
    sku: C('Item number (SKU)', ['sku', 'code', 'item code', 'item number', 'item no', 'product number', 'article number', 'article code', 'article no', 'artnr', 'part number', 'stock keeping unit', 'identifier', 'material', 'number', 'no']),
    name: C('Name', ['name', 'title', 'product name', 'item name', 'display name', 'label', 'short name', 'product title']),
    short_description: C('Short description', ['short description', 'short text', 'summary', 'teaser', 'subtitle', 'short desc']),
    description: C('Description', ['description', 'long description', 'long text', 'body', 'body html', 'description html', 'details', 'product description', 'marketing text', 'extra description']),
    brand: C('Brand', ['brand', 'vendor', 'manufacturer', 'manufacturer name', 'make', 'brand name', 'merk']),
    gtin: C('GTIN / EAN', ['gtin', 'ean', 'ean 13', 'ean code', 'barcode', 'upc', 'gtin 13', 'gtin 14', 'isbn', 'global unique id', 'product standard id', 'bar code']),
    mpn: C('Manufacturer part number', ['mpn', 'manufacturer part number', 'type number', 'oem', 'oem number', 'model', 'model number', 'manufacturer number', 'manufacturer article number']),
    product_code: C('Product code', ['product code']),
    manufacturer_code: C('Manufacturer code (GLN)', ['manufacturer code', 'manufacturer gln', 'gln', 'product manufacturer code']),
    price: C('Price', ['price', 'regular price', 'list price', 'sales price', 'unit price', 'standard sales price', 'retail price', 'base price', 'selling price', 'gross price']),
    special_price: C('Sale price', ['sale price', 'special price', 'discount price', 'promo price', 'offer price', 'compare at price']),
    cost: C('Cost price', ['cost', 'unit cost', 'purchase price', 'cost price', 'standard cost', 'cost of goods sold', 'cost price standard']),
    currency: C('Currency', ['currency', 'currency code', 'currency iso code']),
    stock: C('Stock', ['stock', 'stock quantity', 'quantity', 'qty', 'inventory', 'inventory level', 'inventory quantity', 'on hand', 'available', 'stock level', 'free stock', 'quantity available']),
    active: C('Active', ['active', 'enabled', 'status', 'is active', 'is visible', 'visible', 'published', 'online', 'sellable', 'is sales item', 'is online']),
    uom: C('Unit of measure', ['uom', 'unit', 'unit of measure', 'base unit', 'base unit of measure', 'base unit of measure code', 'order unit', 'order unit code', 'sales unit', 'unit code']),
    weight: C('Weight', ['weight', 'gross weight', 'net weight', 'shipping weight']),
    category: C('Category', ['category', 'categories', 'category ids', 'product group', 'item group', 'item category', 'item category code', 'product category', 'product type', 'collection', 'collections', 'item group code']),
    family: C('Product family', ['family', 'attribute set', 'product family']),
    catalog: C('Catalog', ['catalog', 'catalogs', 'item set', 'item set code', 'channel', 'assortment', 'sales channel']),
    tax: C('Tax class', ['tax', 'tax class', 'tax id', 'tax category', 'vat code', 'tax code', 'tax class id', 'sales vat code']),
    images: C('Images', ['images', 'image', 'image url', 'media', 'assets', 'pictures', 'photos', 'thumbnail', 'main image', 'gallery', 'digital assets']),
    slug: C('URL key', ['slug', 'handle', 'url key', 'permalink', 'seo url', 'url slug']),
    tags: C('Tags', ['tags', 'keywords', 'search keywords']),
    created: C('Created', ['created', 'created at', 'creation date', 'date created', 'created on', 'create date', 'createdate', 'created date']),
    updated: C('Last changed', ['updated', 'updated at', 'modified', 'last modified', 'last modified date time', 'date modified', 'last change date', 'modification date', 'changed', 'last modified date', 'modified at', 'last date modified', 'lastmodifieddate']),
    id: C('Internal id', ['id', 'uuid', 'gid', 'guid', 'object id', 'entity id', 'record id', 'internal id', 'salsify id'])
  },
  customers: {
    customer_number: C('Customer number', ['customer number', 'customer no', 'number', 'no', 'code', 'account number', 'account code', 'debtor number', 'debtor', 'customer code', 'business partner', 'partner number', 'sold to party']),
    name: C('Customer name', ['name', 'display name', 'full name', 'customer name', 'business partner full name']),
    ...ADDRESS,
    vat: C('VAT number', ['vat', 'vat number', 'vat registration no', 'vat registration number', 'tax registration number', 'tax number', 'vat id']),
    currency: C('Currency', ['currency', 'currency code']),
    payment_terms: C('Payment terms', ['payment terms', 'payment terms code', 'payment terms id', 'payment condition']),
    customer_group: C('Customer group', ['customer group', 'group', 'group id', 'price group', 'customer price group', 'customer group id']),
    active: C('Active', ['active', 'enabled', 'status', 'is active']),
    website: C('Website', ['website', 'domain', 'web site', 'homepage']),
    language: C('Language', ['language', 'language code', 'locale']),
    created: C('Created', ['created', 'created at', 'creation date', 'date created', 'createdate']),
    updated: C('Last changed', ['updated', 'updated at', 'modified', 'last modified', 'last modified date time', 'date modified', 'last change date', 'last date modified', 'lastmodifieddate']),
    id: C('Internal id', ['id', 'uuid', 'gid', 'guid', 'internal id'])
  },
  orders: {
    order_number: C('Order number', ['order number', 'order no', 'increment id', 'sales order', 'order id number', 'document number', 'no', 'number']),
    external_ref: C('Customer reference', ['external document number', 'external document no', 'your ref', 'purchase order by customer', 'external reference', 'customer reference', 'po number', 'reference']),
    order_date: C('Order date', ['order date', 'created at', 'date created', 'order date time', 'creation date', 'effective date', 'created', 'document date']),
    customer_ref: C('Customer', ['customer number', 'customer id', 'customer no', 'sold to party', 'ordered by', 'account id', 'sell to customer no', 'bill to customer no']),
    email: C('E-mail', ['email', 'customer email', 'contact email', 'e mail']),
    status: C('Status', ['status', 'order status', 'state', 'order state', 'financial status', 'display financial status', 'overall sd process status']),
    currency: C('Currency', ['currency', 'currency code', 'order currency code', 'transaction currency', 'currency iso code']),
    total: C('Order total', ['total', 'grand total', 'total amount', 'amount total', 'total price', 'total amount including tax', 'total inc tax', 'total net amount', 'amount dc', 'amount including vat']),
    lines: C('Order lines', ['line items', 'lines', 'order lines', 'items', 'sales order lines', 'to item', 'products', 'line']),
    line_sku: C('Line: item number', ['sku', 'item number', 'product code', 'line object number', 'material', 'item', 'product number', 'no', 'item code', 'variant sku'], { inLines: true }),
    line_name: C('Line: name', ['name', 'title', 'description', 'product name', 'label', 'item description'], { inLines: true }),
    line_qty: C('Line: quantity', ['quantity', 'qty', 'qty ordered', 'requested quantity', 'ordered quantity'], { inLines: true }),
    line_price: C('Line: unit price', ['price', 'unit price', 'net price', 'base price', 'price incl tax', 'original unit price', 'amount'], { inLines: true }),
    line_total: C('Line: total', ['total', 'line total', 'row total', 'line amount', 'net amount', 'total price', 'amount including tax'], { inLines: true }),
    line_number: C('Line: line number', ['line no', 'line number', 'erp line number', 'line nr', 'sales order item', 'position'], { inLines: true }),
    requested_date: C('Requested delivery date', ['requested delivery date', 'requested shipment date', 'requested ship date', 'delivery date', 'requested date']),
    ...Object.fromEntries(['first_name', 'last_name', 'company', 'street', 'city', 'postal_code', 'country', 'phone'].flatMap((k) => [
      ['ship_' + k, C('Delivery address: ' + ADDRESS[k].label.toLowerCase(), ADDRESS[k].names, { part: 'ship' })],
      ['bill_' + k, C('Invoice address: ' + ADDRESS[k].label.toLowerCase(), ADDRESS[k].names, { part: 'bill' })]
    ])),
    id: C('Internal id', ['id', 'uuid', 'gid', 'guid', 'entity id', 'internal id'])
  },
  invoices: {
    invoice_number: C('Invoice number', ['invoice number', 'invoice no', 'number', 'no', 'document number']),
    invoice_date: C('Invoice date', ['invoice date', 'posting date', 'document date', 'date', 'created at']),
    due_date: C('Due date', ['due date', 'payment due date']),
    customer_ref: C('Customer', ['customer number', 'customer id', 'customer no', 'sell to customer no', 'bill to customer no', 'ordered by', 'invoice to']),
    order_ref: C('Order', ['order number', 'order no', 'order id', 'sales order']),
    total: C('Total', ['total', 'grand total', 'total amount', 'amount', 'total amount including tax', 'amount including vat']),
    currency: C('Currency', ['currency', 'currency code']),
    status: C('Status', ['status', 'state']),
    id: C('Internal id', ['id', 'uuid', 'guid'])
  },
  stock: {
    sku: C('Item number (SKU)', ['sku', 'code', 'item code', 'item number', 'item no', 'number', 'no', 'product number']),
    stock: C('Quantity', ['stock', 'quantity', 'qty', 'inventory', 'on hand', 'available', 'inventory level', 'stock quantity', 'free stock']),
    location: C('Location', ['location', 'warehouse', 'location code', 'store', 'warehouse code']),
    updated: C('Last changed', ['updated', 'updated at', 'modified', 'last modified', 'last modified date time'])
  },
  prices: {
    sku: C('Item number (SKU)', ['sku', 'code', 'item code', 'item number', 'item no', 'number', 'no', 'product number']),
    price: C('Price', ['price', 'unit price', 'amount', 'sales price', 'list price', 'regular price']),
    currency: C('Currency', ['currency', 'currency code']),
    customer_group: C('Price group', ['customer group', 'price group', 'price list', 'pricebook', 'customer price group']),
    min_qty: C('From quantity', ['minimum quantity', 'min qty', 'from quantity', 'tier quantity']),
    valid_from: C('Valid from', ['valid from', 'starting date', 'start date', 'from date']),
    valid_to: C('Valid until', ['valid to', 'ending date', 'end date', 'to date'])
  }
};

/* Values that mean "active" when a status is text. */
const ACTIVE_VALUES = ['ACTIVE', 'active', 'Active', 'enabled', 'Enabled', 'publish', 'published', 'Published', 'online', '1', 'true', 'yes', 'Y', 'J'];

/* ---------- example records that several systems share ---------- */
const COMPANO_ITEM = {
  Code: { Value: '87110923' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' },
  GTIN: { Value: '0123456789012' }, ProductCode: { Value: '110923' }, ProductManufacturerCode: { Value: '8714598002200' },
  product: { Products: [{
    Brand: { Value: 'Brady' }, Type: { Value: 'EXAMPLE-TYPE-01' },
    ShortDescription: { Value: { 'en-GB': 'Wire marker sleeve (example text)', 'nl-NL': 'Draadmarkering (voorbeeldtekst)' } },
    Description: { Value: { 'en-GB': 'Longer product text (example)' } }
  }] }
};
const COMPANO_CONCEPTS = {
  'Code.Value': 'sku', 'ItemSetCode.Value': 'catalog', 'OrderUnitCode.Value': 'uom', 'GTIN.Value': 'gtin',
  'ProductCode.Value': 'product_code', 'ProductManufacturerCode.Value': 'manufacturer_code',
  'product.Products[0].Brand.Value': 'brand', 'product.Products[0].Type.Value': 'mpn',
  'product.Products[0].ShortDescription.Value': ['name', 'short_description'], 'product.Products[0].Description.Value': 'description'
};

const SCHEMAS = {
  // ---------------------------------------------------------------- PIM
  compano: {
    products: {
      read: {
        example: COMPANO_ITEM,
        concepts: COMPANO_CONCEPTS,
        lookups: [{
          as: 'product', connector: 'source', path: '/api/feed/v2/{productLayoutName}/1',
          query: { filter: 'Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}' },
          note: 'The product of the item on the product feed: brand, type number and texts.',
          ensure: { condition: 'product.Products[0]', message: 'No product found for this item on the product feed.' }
        }]
      }
    }
  },
  'demo-pim': {
    products: {
      read: {
        example: {
          Code: { Value: '87110923' }, ItemSetCode: { Value: 'NDK' }, OrderUnitCode: { Value: 'PCE' }, GTIN: { Value: '0123456789012' },
          ProductCode: { Value: '110923' }, ProductManufacturerCode: { Value: '8714598002200' },
          product: { Products: [{ Code: { Value: '110923' }, Brand: { Value: 'Brady' }, Type: { Value: 'TYPE-A' }, ShortDescription: { Value: { 'en-GB': 'Wire marker sleeve (example)', 'nl-NL': 'Draadmarkering (voorbeeld)' } } }] }
        },
        concepts: { ...COMPANO_CONCEPTS, 'product.Products[0].Code.Value': 'product_code' },
        lookups: [{
          as: 'product', connector: 'source', path: '/feed/products/1',
          query: { filter: 'Code=&{ProductCode.Value},ManufacturerCode=&{ProductManufacturerCode.Value}' },
          note: 'The product of the item, for the brand and the name.',
          ensure: { condition: 'product.Products[0]', message: 'No product found for this item.' }
        }]
      }
    }
  },
  akeneo: {
    products: {
      read: {
        example: {
          uuid: '1f2b4e6a-7c3d-4e5f-9a8b-0c1d2e3f4a5b', enabled: true, family: 'markers', categories: ['industrial_markers'], parent: null,
          values: {
            sku: [{ locale: null, scope: null, data: '87110923' }],
            name: [{ locale: 'en_US', scope: null, data: 'Wire marker sleeve' }, { locale: 'nl_NL', scope: null, data: 'Draadmarkering' }],
            description: [{ locale: 'en_US', scope: 'ecommerce', data: '<p>Heat-shrink wire marker sleeve.</p>' }, { locale: 'nl_NL', scope: 'ecommerce', data: '<p>Krimpkous voor draadmarkering.</p>' }],
            brand: [{ locale: null, scope: null, data: 'brady' }],
            ean: [{ locale: null, scope: null, data: '0123456789012' }],
            price: [{ locale: null, scope: null, data: [{ amount: '12.50', currency: 'EUR' }] }],
            weight: [{ locale: null, scope: null, data: { amount: '0.02', unit: 'KILOGRAM' } }]
          },
          created: '2026-10-01T09:12:44+00:00', updated: '2026-11-02T14:03:10+00:00'
        },
        concepts: {
          uuid: 'id', family: 'family', 'values.sku[0].data': 'sku', 'values.price[0].data[0].amount': 'price', 'values.price[0].data[0].currency': 'currency',
          'values.weight[0].data.amount': 'weight', 'values.weight[0].data.unit': null, parent: null
        }
      },
      write: [
        ['uuid', 'sku', 'uuid', { required: true, note: 'Made from the SKU, so a rerun updates the same product.' }],
        ['values.sku', 'sku', 'akeneo', { required: true, note: 'The identifier attribute; its code is often sku.' }],
        ['enabled', 'active', 'boolean', { default: true }],
        ['family', 'family', 'text', { ref: true, note: 'The family code must exist in Akeneo.' }],
        ['categories', 'category', 'list', { ref: true, note: 'Category codes must exist in Akeneo.' }],
        ['values.name', 'name', 'akeneoLocalized'],
        ['values.description', 'description', 'akeneoLocalized', { also: ['short_description'], note: 'Left without a channel (scope); set one when the attribute is scopable.' }],
        ['values.ean', 'gtin', 'akeneo'],
        ['values.brand', 'brand', 'akeneo', { ref: true, note: 'For a simple select attribute this is the option code.' }],
        ['values.price', 'price', 'akeneoPrice', { currency: 'EUR' }]
      ]
    }
  },

  // ---------------------------------------------------------------- Webshops
  cloudsuite: {
    products: {
      read: {
        example: {
          key: '87110923', code: '87110923', uom: 'PCE', active: true, catalogs: ['NDK'], brand: 'Brady', ean: '0123456789012', oem: 'EXAMPLE-TYPE-01', category: 'defaulttax',
          name: [{ lang: 'en', value: 'Wire marker sleeve' }, { lang: 'nl', value: 'Draadmarkering' }],
          description: [{ lang: 'en', value: 'Wire marker sleeve for cables up to 6 mm' }],
          description2: [{ lang: 'en', value: 'Heat-shrink wire marker sleeve, printable.' }],
          attributes: [{ key: 'BRAND', value: 'Brady', sequence: 1 }, { key: 'TYPE_NUMBER', value: 'EXAMPLE-TYPE-01', sequence: 2 }]
        },
        concepts: { key: 'sku', code: 'sku', oem: 'mpn', category: 'tax', description: 'short_description', description2: 'description' },
        note: 'The library has no list call for CloudSuite yet: set the incoming call by hand on the Incoming tab.'
      },
      write: [
        ['key', 'sku', 'text', { required: true, note: 'The product key. Keep it stable: a new key makes a new product.' }],
        ['code', 'sku', 'text', { required: true }],
        ['name', 'name', 'translations', { required: true, format: 'lang2' }],
        ['description', 'short_description', 'translations', { format: 'lang2', also: ['description'] }],
        ['description2', 'description', 'translations', { format: 'lang2' }],
        ['uom', 'uom', 'text', { required: true, ref: true, note: 'The unit must exist in CloudSuite first.' }],
        ['active', 'active', 'boolean', { required: true, default: true }],
        ['catalogs', 'catalog', 'list', { ref: true, note: 'Catalogs must exist in CloudSuite first.' }],
        ['brand', 'brand', 'text', { ref: true, note: 'The brand must exist in CloudSuite first.' }],
        ['ean', 'gtin', 'text'],
        ['oem', 'mpn', 'text'],
        ['category', 'tax', 'text', { ref: true, note: 'The tax category, not the navigation category.' }],
        ['attributes[key=BRAND].value', 'brand', 'text', { with: { sequence: 1 }, note: 'Searchable attribute BRAND; it must exist in CloudSuite.' }],
        ['attributes[key=TYPE_NUMBER].value', 'mpn', 'text', { with: { sequence: 2 }, note: 'Searchable attribute TYPE_NUMBER.' }],
        ['attributes[key=GTIN].value', 'gtin', 'text', { with: { sequence: 3 }, note: 'Free text keeps the leading zeros.' }]
      ]
    }
  },
  'demo-shop': {
    products: {
      write: [
        ['key', 'sku', 'text', { required: true }],
        ['code', 'sku', 'text', { required: true }],
        ['name', 'name', 'text', { required: true }],
        ['uom', 'uom', 'text', { required: true, ref: true }],
        ['brand', 'brand', 'text'],
        ['ean', 'gtin', 'text'],
        ['catalogs', 'catalog', 'list'],
        ['active', 'active', 'boolean', { default: true }],
        ['translations', 'name', 'translations', { format: 'lang2', note: 'The name in every language that has text.' }]
      ]
    }
  },
  shopify: {
    products: {
      read: {
        example: {
          id: 'gid://shopify/Product/8123456789012', title: 'Wire marker sleeve', handle: 'wire-marker-sleeve', vendor: 'Brady', productType: 'Cable markers',
          status: 'ACTIVE', tags: ['markers', 'industrial'], descriptionHtml: '<p>Heat-shrink wire marker sleeve.</p>',
          variants: { nodes: [{ sku: '87110923', barcode: '0123456789012', price: '12.50' }] }
        },
        concepts: { productType: 'category', status: { concept: 'active', activeValues: ['ACTIVE'] }, 'variants.nodes[0].price': 'price' }
      },
      write: [
        ['title', 'name', 'text', { required: true }],
        ['descriptionHtml', 'description', 'text', { also: ['short_description'] }],
        ['vendor', 'brand', 'text'],
        ['productType', 'category', 'text'],
        ['status', 'active', 'status', { values: { true: 'ACTIVE', false: 'DRAFT' }, default: 'ACTIVE' }],
        ['tags', 'tags', 'list'],
        ['handle', 'slug', 'text'],
        ['productOptions', null, 'json', { default: [{ name: 'Title', values: [{ name: 'Default Title' }] }], note: 'A product without options still has one option, Title.' }],
        ['variants[0].optionValues', null, 'json', { default: [{ optionName: 'Title', name: 'Default Title' }] }],
        ['variants[0].sku', 'sku', 'text'],
        ['variants[0].price', 'price', 'text', { note: 'Money as a decimal string, for example "12.50".' }],
        ['variants[0].barcode', 'gtin', 'text']
      ]
    },
    customers: {
      read: {
        example: {
          id: 'gid://shopify/Customer/7012345678901', firstName: 'Anna', lastName: 'de Vries', email: 'anna@example.com', phone: '+31201234567',
          defaultAddress: { company: 'Example BV', address1: 'Damrak 1', city: 'Amsterdam', zip: '1012 LG', countryCodeV2: 'NL' },
          tags: ['b2b'], createdAt: '2026-10-01T09:12:44Z', updatedAt: '2026-11-02T14:03:10Z'
        }
      },
      write: [
        ['firstName', 'first_name', 'text'], ['lastName', 'last_name', 'text'],
        ['email', 'email', 'text', { required: true, note: 'Shopify needs an e-mail address or a phone number.' }],
        ['phone', 'phone', 'text'],
        ['addresses[0].company', 'company', 'text'], ['addresses[0].address1', 'street', 'text'], ['addresses[0].city', 'city', 'text'],
        ['addresses[0].zip', 'postal_code', 'text'], ['addresses[0].countryCode', 'country', 'text', { note: 'Two-letter country code.' }],
        ['tags', 'customer_group', 'list']
      ]
    },
    orders: {
      read: {
        example: {
          id: 'gid://shopify/Order/5612345678901', name: '#1001', email: 'anna@example.com', createdAt: '2026-11-02T14:03:10Z',
          displayFinancialStatus: 'PAID', currencyCode: 'EUR', totalPriceSet: { shopMoney: { amount: '62.40', currencyCode: 'EUR' } },
          customer: { id: 'gid://shopify/Customer/7012345678901', email: 'anna@example.com' },
          shippingAddress: { firstName: 'Anna', lastName: 'de Vries', address1: 'Damrak 1', city: 'Amsterdam', zip: '1012 LG', countryCodeV2: 'NL' },
          lineItems: { nodes: [{ sku: '87110923', name: 'Wire marker sleeve', quantity: 2, originalUnitPriceSet: { shopMoney: { amount: '12.50' } } }] }
        },
        concepts: { name: 'order_number', 'customer.id': 'customer_ref', 'customer.email': null, 'totalPriceSet.shopMoney.currencyCode': null }
      }
    }
  },
  'adobe-commerce': {
    products: {
      read: {
        example: {
          id: 1, sku: '87110923', name: 'Wire marker sleeve', attribute_set_id: 4, price: 12.5, status: 1, visibility: 4, type_id: 'simple',
          weight: 0.02, created_at: '2026-10-01 09:12:44', updated_at: '2026-11-02 14:03:10',
          custom_attributes: [
            { attribute_code: 'description', value: '<p>Heat-shrink wire marker sleeve.</p>' },
            { attribute_code: 'short_description', value: 'Wire marker sleeve for cables up to 6 mm' },
            { attribute_code: 'url_key', value: 'wire-marker-sleeve' }
          ]
        },
        concepts: { status: { concept: 'active', activeValues: [1, '1'] }, attribute_set_id: 'family', visibility: null, type_id: null }
      },
      write: [
        ['product.sku', 'sku', 'text', { required: true }],
        ['product.name', 'name', 'text', { required: true }],
        ['product.attribute_set_id', null, 'number', { required: true, default: 4, note: 'The Default attribute set has id 4; use the id of your own set.' }],
        ['product.price', 'price', 'number', { required: true }],
        ['product.type_id', null, 'text', { required: true, default: 'simple' }],
        ['product.status', 'active', 'status', { values: { true: 1, false: 2 }, default: 1, note: '1 = enabled, 2 = disabled.' }],
        ['product.visibility', null, 'number', { default: 4, note: '4 = shown in the catalog and in search.' }],
        ['product.weight', 'weight', 'number'],
        ['product.custom_attributes[attribute_code=description].value', 'description', 'text'],
        ['product.custom_attributes[attribute_code=short_description].value', 'short_description', 'text'],
        ['product.custom_attributes[attribute_code=url_key].value', 'slug', 'text'],
        ['product.extension_attributes.stock_item.qty', 'stock', 'number']
      ]
    },
    customers: {
      read: {
        example: {
          id: 12, email: 'anna@example.com', firstname: 'Anna', lastname: 'de Vries', group_id: 1, website_id: 1,
          created_at: '2026-10-01 09:12:44', updated_at: '2026-11-02 14:03:10',
          addresses: [{ firstname: 'Anna', lastname: 'de Vries', company: 'Example BV', street: ['Damrak 1'], city: 'Amsterdam', postcode: '1012 LG', country_id: 'NL', telephone: '+31201234567' }]
        },
        concepts: { website_id: null }
      },
      write: [
        ['customer.email', 'email', 'text', { required: true }],
        ['customer.firstname', 'first_name', 'text', { required: true }],
        ['customer.lastname', 'last_name', 'text', { required: true }],
        ['customer.website_id', null, 'number', { default: 1 }],
        ['customer.group_id', 'customer_group', 'number', { default: 1, ref: true }],
        ['customer.addresses[0].firstname', 'first_name', 'text'], ['customer.addresses[0].lastname', 'last_name', 'text'],
        ['customer.addresses[0].company', 'company', 'text'], ['customer.addresses[0].street', 'street', 'list'],
        ['customer.addresses[0].city', 'city', 'text'], ['customer.addresses[0].postcode', 'postal_code', 'text'],
        ['customer.addresses[0].country_id', 'country', 'text'], ['customer.addresses[0].telephone', 'phone', 'text']
      ]
    },
    orders: {
      read: {
        example: {
          entity_id: 42, increment_id: '000000123', status: 'processing', created_at: '2026-11-02 14:03:10', customer_email: 'anna@example.com',
          customer_id: 12, customer_firstname: 'Anna', customer_lastname: 'de Vries', grand_total: 62.4, order_currency_code: 'EUR',
          billing_address: { firstname: 'Anna', lastname: 'de Vries', street: ['Damrak 1'], city: 'Amsterdam', postcode: '1012 LG', country_id: 'NL', telephone: '+31201234567' },
          items: [{ sku: '87110923', name: 'Wire marker sleeve', qty_ordered: 2, price: 12.5, row_total: 25 }]
        },
        concepts: { entity_id: 'id' }
      }
    }
  },
  bigcommerce: {
    products: {
      read: {
        example: {
          id: 112, name: 'Wire marker sleeve', type: 'physical', sku: '87110923', description: '<p>Heat-shrink wire marker sleeve.</p>', weight: 0.02,
          price: 12.5, cost_price: 7.1, sale_price: 0, brand_id: 36, categories: [23], inventory_level: 120, is_visible: true,
          gtin: '0123456789012', mpn: 'TYPE-A', date_modified: '2026-11-02T14:03:10+00:00'
        },
        concepts: { brand_id: null, categories: null, type: null }
      },
      write: [
        ['name', 'name', 'text', { required: true }],
        ['type', null, 'text', { required: true, default: 'physical' }],
        ['weight', 'weight', 'number', { required: true, default: 0, note: 'Required by BigCommerce; 0 until the real weight is known.' }],
        ['price', 'price', 'number', { required: true }],
        ['sku', 'sku', 'text'],
        ['description', 'description', 'text', { also: ['short_description'] }],
        ['brand_id', null, 'number', { lookupOf: 'brand', ref: true, note: 'A brand id: look it up by brand name (GET /v3/catalog/brands?name=...).' }],
        ['gtin', 'gtin', 'text'],
        ['mpn', 'mpn', 'text'],
        ['inventory_level', 'stock', 'number'],
        ['is_visible', 'active', 'boolean'],
        ['categories', null, 'list', { lookupOf: 'category', ref: true, note: 'Category ids: look them up by name.' }]
      ]
    },
    customers: {
      read: { example: { id: 7, email: 'anna@example.com', first_name: 'Anna', last_name: 'de Vries', company: 'Example BV', phone: '+31201234567', customer_group_id: 1, date_modified: '2026-11-02T14:03:10Z' } },
      write: [
        ['email', 'email', 'text', { required: true }], ['first_name', 'first_name', 'text', { required: true }], ['last_name', 'last_name', 'text', { required: true }],
        ['company', 'company', 'text'], ['phone', 'phone', 'text'], ['customer_group_id', 'customer_group', 'number', { ref: true }]
      ]
    },
    orders: {
      read: {
        example: {
          id: 100, status: 'Awaiting Fulfillment', date_created: 'Mon, 02 Nov 2026 14:03:10 +0000', customer_id: 7, total_inc_tax: '62.40', currency_code: 'EUR',
          billing_address: { first_name: 'Anna', last_name: 'de Vries', street_1: 'Damrak 1', city: 'Amsterdam', zip: '1012 LG', country_iso2: 'NL', email: 'anna@example.com' }
        },
        concepts: { id: 'order_number', 'billing_address.email': 'email' }
      }
    }
  },
  commercetools: {
    products: {
      read: {
        example: {
          id: '9b8f6a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b', key: '87110923', version: 7, productType: { typeId: 'product-type', id: 'c7a1e2b3-0000-4000-8000-000000000001' },
          name: { en: 'Wire marker sleeve', nl: 'Draadmarkering' }, slug: { en: 'wire-marker-sleeve' }, description: { en: 'Heat-shrink wire marker sleeve.' },
          categories: [{ typeId: 'category', id: 'b1f2c3d4-0000-4000-8000-000000000002' }],
          masterVariant: {
            id: 1, sku: '87110923', prices: [{ value: { currencyCode: 'EUR', centAmount: 1250 } }],
            attributes: [{ name: 'brand', value: 'Brady' }, { name: 'ean', value: '0123456789012' }], images: [{ url: 'https://images.example.com/marker.jpg' }]
          },
          lastModifiedAt: '2026-11-02T14:03:10.000Z'
        },
        concepts: { key: 'sku', version: null, 'productType.typeId': null, 'productType.id': 'family', 'categories[0].typeId': null, 'categories[0].id': null,
          'masterVariant.id': null, 'masterVariant.prices[0].value.centAmount': { concept: 'price', cents: true }, 'masterVariant.prices[0].value.currencyCode': 'currency' }
      },
      write: [
        ['key', 'sku', 'text'],
        ['productType.typeId', null, 'text', { default: 'product-type' }],
        ['productType.key', 'family', 'text', { required: true, ref: true, note: 'The key of a product type that exists in the project.' }],
        ['name', 'name', 'localized', { required: true }],
        ['slug', 'slug', 'localized', { required: true, also: ['sku'], note: 'Unique per language; a slug made from the SKU is safe.' }],
        ['description', 'description', 'localized', { also: ['short_description'] }],
        ['masterVariant.sku', 'sku', 'text'],
        ['masterVariant.prices[0].value.currencyCode', 'currency', 'text', { default: 'EUR' }],
        ['masterVariant.prices[0].value.centAmount', 'price', 'cents', { note: 'Money in cents.' }],
        ['masterVariant.images[0].url', 'images', 'text'],
        ['publish', null, 'boolean', { default: false, note: 'Publish later, after a check in the Merchant Center.' }]
      ]
    },
    customers: {
      read: { example: { id: 'e1d2c3b4-0000-4000-8000-000000000003', email: 'anna@example.com', firstName: 'Anna', lastName: 'de Vries', companyName: 'Example BV', customerNumber: '10001', addresses: [{ streetName: 'Damrak', streetNumber: '1', postalCode: '1012 LG', city: 'Amsterdam', country: 'NL' }] } },
      write: [
        ['email', 'email', 'text', { required: true }], ['firstName', 'first_name', 'text'], ['lastName', 'last_name', 'text'],
        ['companyName', 'company', 'text'], ['customerNumber', 'customer_number', 'text'],
        ['addresses[0].streetName', 'street', 'text'], ['addresses[0].postalCode', 'postal_code', 'text'], ['addresses[0].city', 'city', 'text'],
        ['addresses[0].country', 'country', 'text', { required: true, note: 'Two-letter country code; required on an address.' }]
      ]
    },
    orders: {
      read: {
        example: {
          id: 'a1b2c3d4-0000-4000-8000-000000000004', orderNumber: '1001', customerId: 'e1d2c3b4-0000-4000-8000-000000000003', customerEmail: 'anna@example.com',
          createdAt: '2026-11-02T14:03:10.000Z', orderState: 'Open', totalPrice: { currencyCode: 'EUR', centAmount: 6240 },
          lineItems: [{ variant: { sku: '87110923' }, name: { en: 'Wire marker sleeve' }, quantity: 2, price: { value: { centAmount: 1250, currencyCode: 'EUR' } } }]
        },
        concepts: { 'totalPrice.centAmount': { concept: 'total', cents: true }, 'totalPrice.currencyCode': 'currency', 'lineItems[0].variant.sku': 'line_sku',
          'lineItems[0].price.value.centAmount': { concept: 'line_price', cents: true }, 'lineItems[0].price.value.currencyCode': null }
      }
    }
  },
  shopware: {
    products: {
      read: {
        example: {
          id: '0189f3c1a2b34c5d8e9f0a1b2c3d4e5f', productNumber: '87110923', name: 'Wire marker sleeve', description: '<p>Heat-shrink wire marker sleeve.</p>',
          stock: 120, active: true, ean: '0123456789012', manufacturerNumber: 'TYPE-A', manufacturerId: '01a2b3c4d5e6f708192a3b4c5d6e7f80', taxId: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
          price: [{ currencyId: 'b7d2554b0ce847cd82f3ac9bd1c0dfca', gross: 15.13, net: 12.5, linked: true }], createdAt: '2026-10-01T09:12:44.000+00:00', updatedAt: '2026-11-02T14:03:10.000+00:00'
        },
        concepts: { manufacturerId: null, taxId: null, 'price[0].currencyId': null, 'price[0].gross': 'price', 'price[0].net': null, 'price[0].linked': null }
      },
      write: [
        ['id', 'sku', 'id32', { required: true, note: 'Made from the product number, so a rerun updates instead of duplicating.' }],
        ['productNumber', 'sku', 'text', { required: true }],
        ['name', 'name', 'text', { required: true }],
        ['description', 'description', 'text', { also: ['short_description'] }],
        ['stock', 'stock', 'number', { required: true, default: 0, note: 'Required by Shopware; 0 until stock is synced.' }],
        ['taxId', null, 'text', { required: true, lookupOf: 'tax', ref: true, note: 'The id of a tax rate: look it up with POST /api/search/tax.' }],
        ['price[0].currencyId', null, 'text', { required: true, default: 'b7d2554b0ce847cd82f3ac9bd1c0dfca', note: 'Shopware\'s default currency id; use another currency\'s id if needed.' }],
        ['price[0].gross', 'price', 'number', { required: true }],
        ['price[0].net', 'price', 'number', { required: true, note: 'Here the same as the gross price; set the tax-free price if they differ.' }],
        ['price[0].linked', null, 'boolean', { required: true, default: true }],
        ['ean', 'gtin', 'text'],
        ['manufacturerNumber', 'mpn', 'text'],
        ['manufacturerId', null, 'text', { lookupOf: 'brand', ref: true, note: 'A manufacturer id: look it up by name (POST /api/search/product-manufacturer).' }],
        ['active', 'active', 'boolean']
      ]
    },
    customers: {
      read: { example: { id: '0189f3c1a2b34c5d8e9f0a1b2c3d4e60', customerNumber: '10001', email: 'anna@example.com', firstName: 'Anna', lastName: 'de Vries', company: 'Example BV', active: true, defaultBillingAddress: { street: 'Damrak 1', zipcode: '1012 LG', city: 'Amsterdam', country: { iso: 'NL' } } } }
    },
    orders: {
      read: {
        example: {
          id: '0189f3c1a2b34c5d8e9f0a1b2c3d4e61', orderNumber: '10001', orderDateTime: '2026-11-02T14:03:10.000+00:00', amountTotal: 62.4,
          currency: { isoCode: 'EUR' }, orderCustomer: { email: 'anna@example.com', firstName: 'Anna', lastName: 'de Vries', customerNumber: '10001' },
          stateMachineState: { technicalName: 'open' },
          lineItems: [{ label: 'Wire marker sleeve', quantity: 2, unitPrice: 12.5, totalPrice: 25, payload: { productNumber: '87110923' } }]
        },
        concepts: { 'orderCustomer.customerNumber': 'customer_ref', 'stateMachineState.technicalName': 'status', 'currency.isoCode': 'currency', 'lineItems[0].payload.productNumber': 'line_sku' }
      }
    }
  },
  woocommerce: {
    products: {
      read: {
        example: {
          id: 794, name: 'Wire marker sleeve', slug: 'wire-marker-sleeve', type: 'simple', status: 'publish', sku: '87110923',
          price: '12.50', regular_price: '12.50', sale_price: '', description: '<p>Heat-shrink wire marker sleeve.</p>', short_description: 'Wire marker sleeve for cables up to 6 mm',
          manage_stock: true, stock_quantity: 120, categories: [{ id: 9, name: 'Markers', slug: 'markers' }], images: [{ id: 301, src: 'https://shop.example.com/wp-content/uploads/marker.jpg' }],
          global_unique_id: '0123456789012', attributes: [{ id: 0, name: 'Brand', options: ['Brady'] }], date_modified: '2026-11-02T14:03:10'
        },
        concepts: { status: { concept: 'active', activeValues: ['publish'] }, price: null, manage_stock: null, type: null, 'categories[0].id': null, 'categories[0].slug': null, 'images[0].id': null, 'images[0].src': 'images', 'categories[0].name': 'category' }
      },
      write: [
        ['name', 'name', 'text', { required: true }],
        ['sku', 'sku', 'text', { required: true }],
        ['regular_price', 'price', 'text', { required: true, note: 'WooCommerce takes prices as text, for example "12.50".' }],
        ['description', 'description', 'text'],
        ['short_description', 'short_description', 'text'],
        ['type', null, 'text', { default: 'simple' }],
        ['status', 'active', 'status', { values: { true: 'publish', false: 'draft' }, default: 'publish' }],
        ['manage_stock', null, 'boolean', { default: true, note: 'Needed for stock_quantity to count.' }],
        ['stock_quantity', 'stock', 'number'],
        ['global_unique_id', 'gtin', 'text', { note: 'GTIN, UPC, EAN or ISBN; WooCommerce 9.2 or later.' }],
        ['categories[0].id', null, 'number', { lookupOf: 'category', ref: true, note: 'A category id: look it up by name.' }],
        ['images[0].src', 'images', 'text']
      ]
    },
    customers: {
      read: {
        example: {
          id: 25, email: 'anna@example.com', first_name: 'Anna', last_name: 'de Vries', username: 'anna',
          billing: { first_name: 'Anna', last_name: 'de Vries', company: 'Example BV', address_1: 'Damrak 1', address_2: '', city: 'Amsterdam', postcode: '1012 LG', country: 'NL', email: 'anna@example.com', phone: '+31201234567' },
          date_modified: '2026-11-02T14:03:10'
        },
        concepts: { username: null, 'billing.email': null, 'billing.first_name': null, 'billing.last_name': null }
      },
      write: [
        ['email', 'email', 'text', { required: true }], ['first_name', 'first_name', 'text'], ['last_name', 'last_name', 'text'],
        ['billing.first_name', 'first_name', 'text'], ['billing.last_name', 'last_name', 'text'], ['billing.company', 'company', 'text'],
        ['billing.address_1', 'street', 'text'], ['billing.city', 'city', 'text'], ['billing.postcode', 'postal_code', 'text'],
        ['billing.country', 'country', 'text'], ['billing.email', 'email', 'text'], ['billing.phone', 'phone', 'text']
      ]
    },
    orders: {
      read: {
        example: {
          id: 727, number: '1001', status: 'processing', currency: 'EUR', date_created: '2026-11-02T14:03:10', total: '62.40', customer_id: 25,
          billing: { first_name: 'Anna', last_name: 'de Vries', company: 'Example BV', address_1: 'Damrak 1', city: 'Amsterdam', postcode: '1012 LG', country: 'NL', email: 'anna@example.com', phone: '+31201234567' },
          line_items: [{ id: 315, name: 'Wire marker sleeve', product_id: 794, sku: '87110923', quantity: 2, price: 12.5, total: '25.00' }]
        },
        concepts: { number: 'order_number', 'billing.email': 'email', 'line_items[0].id': null, 'line_items[0].product_id': null }
      },
      write: [
        ['billing.email', 'email', 'text', { required: true }], ['billing.first_name', 'bill_first_name', 'text'], ['billing.last_name', 'bill_last_name', 'text'],
        ['billing.address_1', 'bill_street', 'text'], ['billing.city', 'bill_city', 'text'], ['billing.postcode', 'bill_postal_code', 'text'], ['billing.country', 'bill_country', 'text'],
        ['line_items[].product_id', null, 'number', { lookupOf: 'line_sku', note: 'WooCommerce wants the product id: look it up by SKU (GET /products?sku=...).' }],
        ['line_items[].quantity', 'line_qty', 'number'],
        ['set_paid', null, 'boolean', { default: false }]
      ]
    }
  },

  // ---------------------------------------------------------------- ERP
  navision: {
    customers: {
      read: {
        example: {
          '@odata.etag': 'W/"JzQ0O0ZtR0FBQUJBQUFBQUFBQUFBQUFBPTsn"', No: '10000', Name: 'Example BV', Address: 'Damrak 1', City: 'Amsterdam', Post_Code: '1012 LG',
          Country_Region_Code: 'NL', Phone_No: '+31201234567', E_Mail: 'info@example.com', VAT_Registration_No: 'NL123456789B01', Currency_Code: '',
          Payment_Terms_Code: '30D', Customer_Price_Group: 'RETAIL', Blocked: '_blank_', Last_Date_Modified: '2026-11-02'
        },
        concepts: { Blocked: { concept: 'active', activeValues: ['_blank_', ' ', ''] } },
        note: 'Navision web services are published per client: check the field names against a real answer.'
      },
      write: [
        ['No', 'customer_number', 'text'], ['Name', 'name', 'text', { required: true, also: ['company'] }],
        ['Address', 'street', 'text'], ['City', 'city', 'text'], ['Post_Code', 'postal_code', 'text'], ['Country_Region_Code', 'country', 'text'],
        ['Phone_No', 'phone', 'text'], ['E_Mail', 'email', 'text'], ['VAT_Registration_No', 'vat', 'text'],
        ['Currency_Code', 'currency', 'text', { ref: true }], ['Payment_Terms_Code', 'payment_terms', 'text', { ref: true }], ['Customer_Price_Group', 'customer_group', 'text', { ref: true }]
      ]
    },
    orders: {
      read: { example: { No: 'SO-1001', Sell_to_Customer_No: '10000', Sell_to_Customer_Name: 'Example BV', External_Document_No: '#1001', Order_Date: '2026-11-02', Status: 'Open', Currency_Code: '' } },
      write: [
        ['Sell_to_Customer_No', 'customer_ref', 'text', { required: true, ref: true, note: 'The Navision customer number; a webshop customer id needs a lookup or a stored link.' }],
        ['External_Document_No', 'order_number', 'text', { also: ['external_ref'], note: 'The webshop order number, so a retry cannot make a second order.' }],
        ['Order_Date', 'order_date', 'text'], ['Currency_Code', 'currency', 'text', { ref: true }]
      ]
    },
    stock: {
      read: { example: { No: '1896-S', Description: 'Wire marker sleeve', Inventory: 120, Base_Unit_of_Measure: 'PCS' }, concepts: { Description: null, Base_Unit_of_Measure: null } }
    }
  },
  'business-central': {
    products: {
      read: {
        example: {
          '@odata.etag': 'W/"JzE5OzEyMzQ1Njc4OTAxMjM0NTY3ODkxOzAwOyc="', id: '5d115c9c-44e3-ea11-bb43-000d3a2feca1', number: '1896-S', displayName: 'Wire marker sleeve',
          type: 'Inventory', itemCategoryCode: 'MARKERS', blocked: false, gtin: '0123456789012', inventory: 120, unitPrice: 12.5, unitCost: 7.1,
          baseUnitOfMeasureCode: 'PCS', lastModifiedDateTime: '2026-11-02T14:03:10Z'
        },
        concepts: { blocked: { concept: 'active', inverse: true }, type: null }
      },
      write: [
        ['number', 'sku', 'text', { note: 'Leave it out when Business Central numbers items itself.' }],
        ['displayName', 'name', 'text', { required: true, note: 'At most 100 characters.' }],
        ['type', null, 'text', { default: 'Inventory' }],
        ['itemCategoryCode', 'category', 'text', { ref: true }],
        ['blocked', 'active', 'boolean', { inverse: true }],
        ['gtin', 'gtin', 'text'],
        ['unitPrice', 'price', 'number'],
        ['unitCost', 'cost', 'number'],
        ['baseUnitOfMeasureCode', 'uom', 'text', { ref: true }]
      ]
    },
    customers: {
      read: {
        example: {
          id: '9d1d3e2a-44e3-ea11-bb43-000d3a2feca1', number: '10000', displayName: 'Example BV', type: 'Company', addressLine1: 'Damrak 1', addressLine2: '', city: 'Amsterdam',
          state: '', country: 'NL', postalCode: '1012 LG', phoneNumber: '+31201234567', email: 'info@example.com', website: 'www.example.com',
          taxRegistrationNumber: 'NL123456789B01', currencyCode: 'EUR', blocked: ' ', lastModifiedDateTime: '2026-11-02T14:03:10Z'
        },
        concepts: { blocked: { concept: 'active', activeValues: [' ', ''] }, type: null }
      },
      write: [
        ['number', 'customer_number', 'text'], ['displayName', 'name', 'text', { required: true, also: ['company'] }], ['type', null, 'text', { default: 'Company' }],
        ['addressLine1', 'street', 'text'], ['addressLine2', 'street2', 'text'], ['city', 'city', 'text'], ['postalCode', 'postal_code', 'text'], ['country', 'country', 'text'],
        ['phoneNumber', 'phone', 'text'], ['email', 'email', 'text'], ['website', 'website', 'text'], ['taxRegistrationNumber', 'vat', 'text'],
        ['currencyCode', 'currency', 'text', { ref: true }],
        ['blocked', 'active', 'status', { values: { true: ' ', false: 'All' }, note: 'Blank = not blocked, All = blocked.' }]
      ]
    },
    orders: {
      read: {
        example: {
          id: 'a0b1c2d3-44e3-ea11-bb43-000d3a2feca1', number: 'S-ORD101001', externalDocumentNumber: '#1001', orderDate: '2026-11-02', customerNumber: '10000',
          customerName: 'Example BV', currencyCode: 'EUR', status: 'Open', totalAmountIncludingTax: 62.4,
          salesOrderLines: [{ lineType: 'Item', lineObjectNumber: '1896-S', description: 'Wire marker sleeve', quantity: 2, unitPrice: 12.5, amountIncludingTax: 30.25 }]
        },
        concepts: { number: 'order_number', customerName: null, 'salesOrderLines[0].lineType': null }
      },
      write: [
        ['externalDocumentNumber', 'order_number', 'text', { also: ['external_ref'], note: 'The webshop order number, so a retry cannot make a second order.' }],
        ['orderDate', 'order_date', 'text'],
        ['customerNumber', 'customer_ref', 'text', { required: true, ref: true, note: 'The Business Central customer number; a webshop customer id needs a lookup or a stored link.' }],
        ['currencyCode', 'currency', 'text', { ref: true }],
        ['salesOrderLines[].lineType', null, 'text', { default: 'Item' }],
        ['salesOrderLines[].lineObjectNumber', 'line_sku', 'text'],
        ['salesOrderLines[].description', 'line_name', 'text'],
        ['salesOrderLines[].quantity', 'line_qty', 'number'],
        ['salesOrderLines[].unitPrice', 'line_price', 'number']
      ]
    }
  },
  'sap-s4hana': {
    products: {
      read: {
        example: {
          Product: 'TG11', ProductType: 'HAWA', BaseUnit: 'PC', ProductGroup: 'L001', GrossWeight: '0.020', WeightUnit: 'KG', ProductStandardID: '0123456789012',
          IsMarkedForDeletion: false, CreationDate: '/Date(1696118400000)/', LastChangeDate: '/Date(1730505600000)/',
          to_Description: { results: [{ Product: 'TG11', Language: 'EN', ProductDescription: 'Wire marker sleeve' }, { Product: 'TG11', Language: 'NL', ProductDescription: 'Draadmarkering' }] }
        },
        concepts: { Product: 'sku', ProductType: null, IsMarkedForDeletion: { concept: 'active', inverse: true }, WeightUnit: null, to_Description: 'name' }
      }
    },
    customers: {
      read: {
        example: {
          BusinessPartner: '17100001', BusinessPartnerCategory: '2', BusinessPartnerFullName: 'Example BV', OrganizationBPName1: 'Example BV',
          CreationDate: '/Date(1696118400000)/', LastChangeDate: '/Date(1730505600000)/',
          to_BusinessPartnerAddress: { results: [{ StreetName: 'Damrak', HouseNumber: '1', PostalCode: '1012 LG', CityName: 'Amsterdam', Country: 'NL' }] }
        },
        concepts: { BusinessPartnerCategory: null }
      }
    },
    orders: {
      read: {
        example: {
          SalesOrder: '4711', SalesOrderType: 'OR', SalesOrganization: '1710', SoldToParty: '17100001', PurchaseOrderByCustomer: '#1001', CreationDate: '/Date(1730505600000)/',
          TotalNetAmount: '52.40', TransactionCurrency: 'EUR', OverallSDProcessStatus: 'A',
          to_Item: { results: [{ SalesOrderItem: '10', Material: 'TG11', RequestedQuantity: '2', NetAmount: '25.00' }] }
        },
        concepts: { SalesOrder: 'order_number', SalesOrderType: null, SalesOrganization: null, 'to_Item.results[0].SalesOrderItem': null, 'to_Item.results[0].NetAmount': 'line_total' }
      }
    }
  },
  'exact-online': {
    products: {
      read: {
        example: { Code: 'BEER1', Description: 'Wire marker sleeve', Barcode: '0123456789012', Unit: 'pc', ItemGroup: '3f2b1c4d-5e6f-4a1b-8c2d-9e0f1a2b3c4d' },
        concepts: { Description: 'name', ItemGroup: null }
      },
      write: [
        ['Code', 'sku', 'text', { required: true }],
        ['Description', 'name', 'text', { required: true }],
        ['Barcode', 'gtin', 'text'],
        ['Unit', 'uom', 'text', { ref: true }],
        ['ItemGroup', null, 'text', { lookupOf: 'category', ref: true, note: 'An item group id (GUID): look it up by its code.' }]
      ]
    },
    customers: {
      read: { example: { ID: '6a2c1e3f-0000-4000-8000-000000000005', Code: '10001', Name: 'Example BV', Email: 'info@example.com', Phone: '+31201234567', AddressLine1: 'Damrak 1', Postcode: '1012 LG', City: 'Amsterdam', Country: 'NL', VATNumber: 'NL123456789B01', Status: 'C' }, concepts: { Status: null } },
      write: [
        ['Code', 'customer_number', 'text'], ['Name', 'name', 'text', { required: true, also: ['company'] }], ['Email', 'email', 'text'], ['Phone', 'phone', 'text'],
        ['AddressLine1', 'street', 'text'], ['Postcode', 'postal_code', 'text'], ['City', 'city', 'text'], ['Country', 'country', 'text'], ['VATNumber', 'vat', 'text'],
        ['Status', null, 'text', { default: 'C', note: 'C = customer.' }]
      ]
    },
    orders: {
      read: {
        example: {
          OrderID: '7b3d2f4a-0000-4000-8000-000000000006', OrderNumber: 1001, OrderDate: '/Date(1730505600000)/', OrderedBy: '6a2c1e3f-0000-4000-8000-000000000005',
          OrderedByName: 'Example BV', YourRef: '#1001', Description: 'Webshop order', AmountDC: 62.4, Currency: 'EUR',
          SalesOrderLines: { results: [{ ItemCode: 'BEER1', ItemDescription: 'Wire marker sleeve', Quantity: 2, NetPrice: 12.5, AmountDC: 25 }] }
        },
        concepts: { OrderID: 'id', OrderedBy: 'customer_ref', OrderedByName: null, Description: null }
      },
      write: [
        ['OrderedBy', null, 'text', { required: true, lookupOf: 'customer_ref', ref: true, note: 'The id (GUID) of the customer account: look it up by its code.' }],
        ['OrderDate', 'order_date', 'text'],
        ['YourRef', 'order_number', 'text', { also: ['external_ref'], note: 'The webshop order number.' }],
        ['SalesOrderLines[].Item', null, 'text', { lookupOf: 'line_sku', note: 'The id (GUID) of the item: look it up by its code.' }],
        ['SalesOrderLines[].Quantity', 'line_qty', 'number'],
        ['SalesOrderLines[].NetPrice', 'line_price', 'number']
      ]
    }
  },

  // ---------------------------------------------------------------- CRM
  salesforce: {
    products: {
      read: {
        example: { attributes: { type: 'Product2', url: '/services/data/v62.0/sobjects/Product2/01t5g00000AbCdEAAV' }, Id: '01t5g00000AbCdEAAV', Name: 'Wire marker sleeve', ProductCode: '87110923', StockKeepingUnit: '87110923', Description: 'Heat-shrink wire marker sleeve.', IsActive: true, Family: 'Markers' },
        concepts: { ProductCode: 'sku', StockKeepingUnit: 'sku', Family: 'category' },
        ignore: ['attributes.type', 'attributes.url']
      },
      write: [
        ['ExternalId', 'sku', 'text', { required: true, root: true, label: 'External id (in the URL)', note: 'The key in the upsert URL; it is not sent in the body.' }],
        ['Name', 'name', 'text', { required: true }],
        ['ProductCode', 'sku', 'text'], ['StockKeepingUnit', 'sku', 'text'],
        ['Description', 'description', 'text', { also: ['short_description'] }],
        ['IsActive', 'active', 'boolean', { default: true }],
        ['Family', 'category', 'text', { ref: true, note: 'A picklist value.' }]
      ]
    },
    customers: {
      read: {
        example: { attributes: { type: 'Account', url: '/services/data/v62.0/sobjects/Account/0015g00000XyZaBAAV' }, Id: '0015g00000XyZaBAAV', Name: 'Example BV', AccountNumber: '10001', Phone: '+31201234567', BillingStreet: 'Damrak 1', BillingCity: 'Amsterdam', BillingPostalCode: '1012 LG', BillingCountry: 'Netherlands', Website: 'www.example.com', LastModifiedDate: '2026-11-02T14:03:10.000+0000' },
        ignore: ['attributes.type', 'attributes.url']
      },
      write: [
        ['ExternalId', 'customer_number', 'text', { required: true, root: true, label: 'External id (in the URL)' }],
        ['Name', 'name', 'text', { required: true, also: ['company'] }], ['AccountNumber', 'customer_number', 'text'], ['Phone', 'phone', 'text'],
        ['BillingStreet', 'street', 'text'], ['BillingCity', 'city', 'text'], ['BillingPostalCode', 'postal_code', 'text'], ['BillingCountry', 'country', 'text'], ['Website', 'website', 'text']
      ]
    }
  },
  hubspot: {
    products: {
      read: {
        example: { id: '1234567890', properties: { name: 'Wire marker sleeve', price: '12.50', hs_sku: '87110923', description: 'Heat-shrink wire marker sleeve.', createdate: '2026-10-01T09:12:44.000Z', hs_lastmodifieddate: '2026-11-02T14:03:10.000Z' }, createdAt: '2026-10-01T09:12:44.000Z', updatedAt: '2026-11-02T14:03:10.000Z', archived: false },
        concepts: { archived: { concept: 'active', inverse: true }, 'properties.createdate': null, 'properties.hs_lastmodifieddate': null }
      },
      write: [
        ['name', 'name', 'text', { required: true }], ['price', 'price', 'text'], ['hs_sku', 'sku', 'text'],
        ['description', 'description', 'text', { also: ['short_description'] }], ['hs_cost_of_goods_sold', 'cost', 'text']
      ]
    },
    customers: {
      read: {
        example: { id: '51', properties: { email: 'anna@example.com', firstname: 'Anna', lastname: 'de Vries', phone: '+31201234567', company: 'Example BV', address: 'Damrak 1', city: 'Amsterdam', zip: '1012 LG', country: 'Netherlands', lastmodifieddate: '2026-11-02T14:03:10.000Z' }, createdAt: '2026-10-01T09:12:44.000Z', updatedAt: '2026-11-02T14:03:10.000Z', archived: false },
        concepts: { archived: { concept: 'active', inverse: true }, 'properties.lastmodifieddate': null }
      },
      write: [
        ['email', 'email', 'text', { required: true }], ['firstname', 'first_name', 'text'], ['lastname', 'last_name', 'text'], ['phone', 'phone', 'text'],
        ['company', 'company', 'text'], ['address', 'street', 'text'], ['city', 'city', 'text'], ['zip', 'postal_code', 'text'], ['country', 'country', 'text']
      ]
    }
  },

  // ---------------------------------------------------------------- Any REST API
  rest: {
    products: {
      read: {
        example: { id: 101, sku: '87110923', name: 'Wire marker sleeve', description: 'Heat-shrink wire marker sleeve.', brand: 'Brady', ean: '0123456789012', price: 12.5, stock: 120, active: true, updated_at: '2026-11-02T14:03:10Z' },
        note: 'A made-up record: paste a real one from the API to map from its true field names.'
      },
      write: [
        ['sku', 'sku', 'text', { required: true }], ['name', 'name', 'text'], ['description', 'description', 'text'], ['brand', 'brand', 'text'],
        ['ean', 'gtin', 'text'], ['price', 'price', 'number'], ['stock', 'stock', 'number'], ['active', 'active', 'boolean']
      ]
    },
    customers: {
      read: { example: { id: 7, customer_number: '10001', name: 'Example BV', email: 'info@example.com', phone: '+31201234567', street: 'Damrak 1', postal_code: '1012 LG', city: 'Amsterdam', country: 'NL' } },
      write: [['customer_number', 'customer_number', 'text', { required: true }], ['name', 'name', 'text'], ['email', 'email', 'text'], ['phone', 'phone', 'text'], ['street', 'street', 'text'], ['postal_code', 'postal_code', 'text'], ['city', 'city', 'text'], ['country', 'country', 'text']]
    },
    orders: {
      read: { example: { id: 55, order_number: '1001', order_date: '2026-11-02', customer_number: '10001', email: 'info@example.com', currency: 'EUR', total: 62.4, lines: [{ sku: '87110923', name: 'Wire marker sleeve', quantity: 2, price: 12.5 }] } },
      write: [['order_number', 'order_number', 'text', { required: true }], ['order_date', 'order_date', 'text'], ['customer_number', 'customer_ref', 'text'], ['currency', 'currency', 'text'], ['total', 'total', 'number'], ['lines[].sku', 'line_sku', 'text'], ['lines[].quantity', 'line_qty', 'number'], ['lines[].price', 'line_price', 'number']]
    }
  }
};

/* ---------- more record types: their own list call (read.call) and write call (writeCall) ---------- */
function more(id, entity, def) {
  SCHEMAS[id] = SCHEMAS[id] || {};
  const cur = SCHEMAS[id][entity] || {};
  const read = def.read && cur.read ? { ...cur.read, ...def.read, concepts: { ...(cur.read.concepts || {}), ...(def.read.concepts || {}) } } : def.read || cur.read;
  SCHEMAS[id][entity] = { ...cur, ...def, ...(read ? { read } : {}) };
}
const pages = (param, sizeParam, size, totalPagesPath) => ({ type: 'page', param, start: 1, sizeParam, size, ...(totalPagesPath ? { totalPagesPath } : {}) });
const odata = { type: 'nextLink', path: '"@odata.nextLink"' };
const call = (name, method, path, query, paging, itemsPath, recordId, body) => ({ name, request: { method, path, ...(query ? { query } : {}), ...(body !== undefined ? { body } : {}) }, paging, itemsPath, recordId });
const send = (name, method, path, body = '&{Payload}') => ({ name, request: { method, path, body } });

// ---- Local demo: the webshop's customers and orders go to the ERP; the ERP's stock, prices and invoices go to the webshop.
const SHOP_ADDRESS = { first_name: 'Anna', last_name: 'de Vries', address_1: 'Damrak 1', city: 'Amsterdam', postcode: '1012 LG', country: 'NL' };
more('demo-shop', 'customers', { read: {
  example: { id: 101, customer_number: '10001', email: 'anna@example.com', first_name: 'Anna', last_name: 'de Vries', company: 'Example BV', billing: { address_1: 'Damrak 1', city: 'Amsterdam', postcode: '1012 LG', country: 'NL', phone: '+31201234567' }, created_at: '2026-10-01T09:12:44Z' },
  call: call('DemoShop-Customers-fetch', 'GET', '/api/customers', {}, pages('page', 'per_page', 2, 'meta.total_pages'), 'data', 'email')
} });
more('demo-shop', 'orders', { read: {
  example: { id: 5001, number: 'WEB-1001', created_at: '2026-11-02T14:03:10Z', status: 'paid', currency: 'EUR', total: '62.40', customer: { id: 101, email: 'anna@example.com', customer_number: '10001' }, shipping: SHOP_ADDRESS,
    line_items: [{ sku: '87110923', name: 'Wire marker sleeve', quantity: 2, price: '12.50' }, { sku: '93100428', name: 'Lockout hasp', quantity: 1, price: '37.40' }] },
  concepts: { number: 'order_number', 'customer.customer_number': 'customer_ref', 'customer.id': null, 'customer.email': 'email' },
  call: call('DemoShop-Orders-fetch', 'GET', '/api/orders', {}, pages('page', 'per_page', 2, 'meta.total_pages'), 'data', 'number')
} });
more('demo-shop', 'stock', { write: [['sku', 'sku', 'text', { required: true }], ['quantity', 'stock', 'number', { required: true }], ['location', 'location', 'text']], writeCall: send('DemoShop-Stock-PUT', 'PUT', '/stock/&{Payload.sku}') });
more('demo-shop', 'prices', { write: [['sku', 'sku', 'text', { required: true }], ['price', 'price', 'number', { required: true }], ['currency', 'currency', 'text', { default: 'EUR' }], ['price_group', 'customer_group', 'text'], ['valid_from', 'valid_from', 'text']], writeCall: send('DemoShop-Price-PUT', 'PUT', '/prices/&{Payload.sku}') });
more('demo-shop', 'invoices', { write: [['number', 'invoice_number', 'text', { required: true }], ['date', 'invoice_date', 'text'], ['due_date', 'due_date', 'text'], ['customer_number', 'customer_ref', 'text'], ['order_number', 'order_ref', 'text', { note: 'The webshop order number, so the invoice shows on the right order.' }], ['total', 'total', 'number', { required: true }], ['currency', 'currency', 'text'], ['status', 'status', 'text']], writeCall: send('DemoShop-Invoice-PUT', 'PUT', '/invoices/&{Payload.number}') });
more('demo-erp', 'customers', { write: [['number', 'customer_number', 'text', { required: true, note: 'The customer number in the ERP; it is also in the URL.' }], ['name', 'name', 'text', { required: true, also: ['company'] }], ['email', 'email', 'text'], ['phone', 'phone', 'text'], ['street', 'street', 'text'], ['postal_code', 'postal_code', 'text'], ['city', 'city', 'text'], ['country', 'country', 'text']], writeCall: send('DemoErp-Customer-PUT', 'PUT', '/customers/&{Payload.number}') });
more('demo-erp', 'orders', { write: [
  ['externalOrderNo', 'order_number', 'text', { required: true, also: ['external_ref'], note: 'The webshop order number, so a retry cannot make a second order.' }],
  ['orderDate', 'order_date', 'text'], ['customerNumber', 'customer_ref', 'text', { required: true, ref: true, note: 'The customer must exist in the ERP.' }], ['currency', 'currency', 'text', { default: 'EUR' }],
  ['lines[].itemNo', 'line_sku', 'text', { required: true }], ['lines[].description', 'line_name', 'text'], ['lines[].quantity', 'line_qty', 'number', { required: true }], ['lines[].unitPrice', 'line_price', 'number']
], writeCall: send('DemoErp-SalesOrder-POST', 'POST', '/sales-orders') });
more('demo-erp', 'stock', { read: { example: { itemNo: '87110923', location: 'MAIN', quantity: 120, lastModified: '2026-12-09T22:00:00Z' }, concepts: { itemNo: 'sku', lastModified: 'updated' }, call: call('DemoErp-Stock-fetch', 'GET', '/stock', {}, pages('page', 'pageSize', 2, 'totalPages'), 'items', 'itemNo') } });
more('demo-erp', 'prices', { read: { example: { itemNo: '87110923', currency: 'EUR', unitPrice: 12.5, priceGroup: 'RETAIL', validFrom: '2026-01-01' }, concepts: { itemNo: 'sku', priceGroup: 'customer_group' }, call: call('DemoErp-Prices-fetch', 'GET', '/prices', {}, pages('page', 'pageSize', 2, 'totalPages'), 'items', 'itemNo') } });
more('demo-erp', 'invoices', { read: { example: { invoiceNo: 'INV-2026-0001', invoiceDate: '2026-11-03', dueDate: '2026-12-03', customerNo: '10001', orderNo: 'SO-1', externalOrderNo: 'WEB-1001', amountInclVat: 75.5, currency: 'EUR', status: 'open' }, concepts: { externalOrderNo: 'order_ref', orderNo: null, customerNo: 'customer_ref', amountInclVat: 'total' }, call: call('DemoErp-Invoices-fetch', 'GET', '/invoices', {}, pages('page', 'pageSize', 2, 'totalPages'), 'items', 'invoiceNo') } });

// ---- CloudSuite orders: the update call from the CloudSuite order API (PUT /api/order/{ID}, PUT /api/order/ext:<key>, PATCH /api/order/{ID}).
// PATCH is the default: only PATCH can set erp_order_number and state, and it needs none of the fields PUT requires.
more('cloudsuite', 'orders', {
  read: {
    example: {
      id: 27, key: 'MyKey', reference: 'CS26', customer_order_number: 'PO-4711', erp_order_number: 'ERP1', state: 'confirmed', order_date: '2026-11-02', description: 'Webshop order', currency: 'EUR',
      order_lines: [{ id: 301, product: { origin: 'myorigin', key: '87110923' }, product_code: '87110923', description: 'Wire marker sleeve', type: 'line', quantity: 2, erp_line_number: 10, unit_price: '12.50', note: '' }],
      requested_delivery_date: '2026-11-10', paid_amount: '62.40', shipment_address: 4, invoice_address: 5, customer: 54, webshop: 1, user: 14
    },
    concepts: {
      id: 'id', key: null, reference: 'order_number', customer_order_number: 'external_ref', erp_order_number: null, state: 'status', description: null, paid_amount: null,
      shipment_address: null, invoice_address: null, customer: 'customer_ref', webshop: null, user: null,
      'order_lines[0].id': null, 'order_lines[0].product.origin': null, 'order_lines[0].product.key': 'line_sku', 'order_lines[0].product_code': null, 'order_lines[0].type': null,
      'order_lines[0].erp_line_number': 'line_number', 'order_lines[0].note': null
    },
    note: 'The library has no call that fetches CloudSuite orders: they are fetched with an external interface. Set the incoming call by hand.'
  },
  write: [
    ['OrderId', 'external_ref', 'text', { required: true, root: true, check: true, label: 'CloudSuite order ID (in the URL)', note: 'Must be the CloudSuite ID the order had when it was fetched. If the ERP keeps the reference (e.g. CS26) instead, add a lookup.' }],
    ['erp_order_number', 'order_number', 'text', { note: 'Only possible with PATCH.' }],
    ['state', 'status', 'text', { check: true, note: 'Only possible with PATCH. One of draft, quotation, confirmed, processing, done or cancel: translate the source status to one of these.' }],
    ['order_date', 'order_date', 'text', { note: 'YYYY-MM-DD.' }],
    ['customer_order_number', null, 'text', { note: 'The number the customer gave in the order.' }],
    ['key', null, 'text', { note: 'An external key of the integration partner.' }],
    ['description', null, 'text'],
    ['currency', 'currency', 'text', { note: 'Required when PUT.' }],
    ['requested_delivery_date', 'requested_date', 'text'],
    ['paid_amount', null, 'text'],
    ['order_lines[].product.key', 'line_sku', 'text', { note: 'The import key of the product. Sent lines replace the order\'s lines; leave the lines out for a status update.' }],
    ['order_lines[].product.origin', null, 'text', { note: 'The origin of the product; required when PUT.' }],
    ['order_lines[].description', 'line_name', 'text', { note: 'Required when PUT. Extra memo after \\n.' }],
    ['order_lines[].type', null, 'text', { default: 'line', note: 'line, subtotal, title or comment; required when PUT.' }],
    ['order_lines[].quantity', 'line_qty', 'number'],
    ['order_lines[].erp_line_number', 'line_number', 'number', { note: 'The ERP line number; required when PUT.' }],
    ['order_lines[].unit_price', 'line_price', 'text', { note: 'Excluding tax, for one sales unit, as text such as "19.99".' }],
    ['order_lines[].note', null, 'text', { note: 'For example the reason of a change.' }],
    ['webshop', null, 'number', { note: 'CloudSuite ID of the webshop; required when PUT, can be a fixed value.' }],
    ['user', null, 'number', { note: 'CloudSuite ID of the user who placed the order; required when PUT.' }]
  ],
  writeCall: send('CloudSuite-Order-PATCH', 'PATCH', '/order/&{OrderId}')
});

// ---- Webshops: customers and orders out, stock and prices in.
const SHOPIFY_CUSTOMERS_Q = 'query Customers($after: String) { customers(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { id firstName lastName email phone tags createdAt updatedAt defaultAddress { company address1 city zip countryCodeV2 } } } }';
const SHOPIFY_ORDERS_Q = 'query Orders($after: String) { orders(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name email createdAt displayFinancialStatus currencyCode totalPriceSet { shopMoney { amount currencyCode } } customer { id email } shippingAddress { firstName lastName address1 city zip countryCodeV2 } lineItems(first: 50) { nodes { sku name quantity originalUnitPriceSet { shopMoney { amount } } } } } } }';
const gqlPaging = (root) => ({ type: 'cursor', in: 'body', bodyPath: 'variables.after', cursorPath: `data.${root}.pageInfo.endCursor`, hasMorePath: `data.${root}.pageInfo.hasNextPage` });
more('shopify', 'customers', {
  read: { call: call('Shopify-Customers-fetch', 'POST', '/graphql.json', null, gqlPaging('customers'), 'data.customers.nodes', 'email', { query: SHOPIFY_CUSTOMERS_Q, variables: { after: null } }) },
  writeCall: send('Shopify-customerCreate', 'POST', '/graphql.json', { query: 'mutation customerCreate($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { field message } } }', variables: { input: '&{Payload}' } })
});
more('shopify', 'orders', { read: { call: call('Shopify-Orders-fetch', 'POST', '/graphql.json', null, gqlPaging('orders'), 'data.orders.nodes', 'name', { query: SHOPIFY_ORDERS_Q, variables: { after: null } }) } });
more('shopify', 'stock', {
  write: [['quantities[0].quantity', 'stock', 'number', { required: true }], ['quantities[0].inventoryItemId', null, 'text', { required: true, lookupOf: 'sku', note: 'The inventory item id of the variant: look it up by SKU.' }],
    ['quantities[0].locationId', null, 'text', { required: true, note: 'The id of the Shopify location, e.g. gid://shopify/Location/1.' }], ['name', null, 'text', { default: 'available' }], ['reason', null, 'text', { default: 'correction' }],
    ['ignoreCompareQuantity', null, 'boolean', { default: true, note: 'Check this against the API version you use.' }]],
  writeCall: send('Shopify-inventorySetQuantities', 'POST', '/graphql.json', { query: 'mutation inventorySetQuantities($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { userErrors { field message } } }', variables: { input: '&{Payload}' } })
});
more('adobe-commerce', 'customers', {
  read: { call: call('AdobeCommerce-Customers-fetch', 'GET', '/V1/customers/search', {}, { type: 'page', param: 'searchCriteria[currentPage]', start: 1, sizeParam: 'searchCriteria[pageSize]', size: 100, totalCountPath: 'total_count' }, 'items', 'email') },
  writeCall: send('AdobeCommerce-Customer-POST', 'POST', '/V1/customers')
});
more('adobe-commerce', 'orders', { read: { call: call('AdobeCommerce-Orders-fetch', 'GET', '/V1/orders', {}, { type: 'page', param: 'searchCriteria[currentPage]', start: 1, sizeParam: 'searchCriteria[pageSize]', size: 100, totalCountPath: 'total_count' }, 'items', 'increment_id') } });
more('adobe-commerce', 'invoices', { read: {
  example: { entity_id: 7, increment_id: '000000007', order_id: 42, created_at: '2026-11-03 10:00:00', grand_total: 75.5, order_currency_code: 'EUR', state: 2 },
  concepts: { entity_id: 'id', order_id: 'order_ref', state: 'status' },
  call: call('AdobeCommerce-Invoices-fetch', 'GET', '/V1/invoices', {}, { type: 'page', param: 'searchCriteria[currentPage]', start: 1, sizeParam: 'searchCriteria[pageSize]', size: 100, totalCountPath: 'total_count' }, 'items', 'increment_id')
} });
more('adobe-commerce', 'stock', { write: [['Sku', 'sku', 'text', { required: true, root: true, label: 'SKU (in the URL)' }], ['stockItem.qty', 'stock', 'number', { required: true }], ['stockItem.is_in_stock', null, 'boolean', { default: true }]], writeCall: send('AdobeCommerce-StockItem-PUT', 'PUT', '/V1/products/&{Sku}/stockItems/1') });
more('adobe-commerce', 'prices', { write: [['prices[0].sku', 'sku', 'text', { required: true }], ['prices[0].price', 'price', 'number', { required: true }], ['prices[0].store_id', null, 'number', { default: 0, note: '0 = all store views.' }]], writeCall: send('AdobeCommerce-BasePrices-POST', 'POST', '/V1/products/base-prices') });
more('bigcommerce', 'customers', { read: { call: call('BigCommerce-Customers-fetch', 'GET', '/v3/customers', {}, pages('page', 'limit', 250, 'meta.pagination.total_pages'), 'data', 'email') }, writeCall: send('BigCommerce-Customers-POST', 'POST', '/v3/customers', ['&{Payload}']) });
more('bigcommerce', 'orders', { read: { call: call('BigCommerce-Orders-fetch', 'GET', '/v2/orders', {}, pages('page', 'limit', 250), '@', 'id') } });
more('bigcommerce', 'stock', { write: [['items[0].sku', 'sku', 'text', { required: true }], ['items[0].quantity', 'stock', 'number', { required: true }], ['items[0].location_id', null, 'number', { default: 1, note: 'The id of the inventory location.' }], ['reason', null, 'text', { default: 'Stock from the ERP' }]], writeCall: send('BigCommerce-Inventory-PUT', 'PUT', '/v3/inventory/adjustments/absolute') });
more('commercetools', 'customers', { read: { call: call('Commercetools-Customers-fetch', 'GET', '/customers', { withTotal: false }, { type: 'offset', param: 'offset', sizeParam: 'limit', size: 100 }, 'results', 'email') }, writeCall: send('Commercetools-Customer-POST', 'POST', '/customers') });
more('commercetools', 'orders', { read: { call: call('Commercetools-Orders-fetch', 'GET', '/orders', { withTotal: false }, { type: 'offset', param: 'offset', sizeParam: 'limit', size: 100 }, 'results', 'orderNumber') } });
more('commercetools', 'stock', { write: [['sku', 'sku', 'text', { required: true }], ['quantityOnStock', 'stock', 'number', { required: true }]], writeCall: send('Commercetools-Inventory-POST', 'POST', '/inventory') });
more('commercetools', 'prices', { write: [['sku', 'sku', 'text', { required: true }], ['value.currencyCode', 'currency', 'text', { required: true, default: 'EUR' }], ['value.centAmount', 'price', 'cents', { required: true, note: 'Money in cents.' }]], writeCall: send('Commercetools-StandalonePrice-POST', 'POST', '/standalone-prices') });
more('shopware', 'orders', { read: { call: call('Shopware-Orders-fetch', 'POST', '/api/search/order', null, { type: 'page', in: 'body', param: 'page', start: 1, sizeParam: 'limit', size: 100 }, 'data', 'orderNumber', { associations: { lineItems: {}, orderCustomer: {}, currency: {}, stateMachineState: {} } }) } });
more('shopware', 'stock', { write: [['id', 'sku', 'id32', { required: true, note: 'The product id made from the product number, as in the product sync.' }], ['stock', 'stock', 'number', { required: true }]], writeCall: send('Shopware-Stock-sync', 'POST', '/api/_action/sync', { 'write-stock': { entity: 'product', action: 'upsert', payload: ['&{Payload}'] } }) });
more('shopware', 'prices', { write: [['id', 'sku', 'id32', { required: true }], ['price[0].currencyId', null, 'text', { required: true, default: 'b7d2554b0ce847cd82f3ac9bd1c0dfca' }], ['price[0].gross', 'price', 'number', { required: true }], ['price[0].net', 'price', 'number', { required: true }], ['price[0].linked', null, 'boolean', { required: true, default: true }]], writeCall: send('Shopware-Price-sync', 'POST', '/api/_action/sync', { 'write-prices': { entity: 'product', action: 'upsert', payload: ['&{Payload}'] } }) });
more('woocommerce', 'customers', { read: { call: call('WooCommerce-Customers-fetch', 'GET', '/customers', {}, { type: 'page', param: 'page', start: 1, sizeParam: 'per_page', size: 100, totalPagesHeader: 'X-WP-TotalPages' }, '@', 'email') }, writeCall: send('WooCommerce-Customer-POST', 'POST', '/customers') });
more('woocommerce', 'orders', { read: { call: call('WooCommerce-Orders-fetch', 'GET', '/orders', {}, { type: 'page', param: 'page', start: 1, sizeParam: 'per_page', size: 100, totalPagesHeader: 'X-WP-TotalPages' }, '@', 'number') }, writeCall: send('WooCommerce-Order-POST', 'POST', '/orders') });
more('woocommerce', 'stock', {
  read: { example: { id: 794, sku: '87110923', stock_quantity: 120, manage_stock: true, date_modified: '2026-11-02T14:03:10' }, concepts: { id: null, manage_stock: null }, call: call('WooCommerce-Stock-fetch', 'GET', '/products', { _fields: 'id,sku,stock_quantity,manage_stock,date_modified' }, { type: 'page', param: 'page', start: 1, sizeParam: 'per_page', size: 100, totalPagesHeader: 'X-WP-TotalPages' }, '@', 'sku') },
  write: [['id', null, 'number', { required: true, lookupOf: 'sku', note: 'WooCommerce wants the product id: look it up by SKU (GET /products?sku=...).' }], ['stock_quantity', 'stock', 'number', { required: true }], ['manage_stock', null, 'boolean', { default: true }]],
  writeCall: send('WooCommerce-Stock-PUT', 'PUT', '/products/&{Payload.id}')
});

// ---- ERP: customers and orders in, stock, prices and invoices out.
more('navision', 'customers', { read: { call: call('Navision-Customers-fetch', 'GET', '/CustomerList', {}, odata, 'value', 'No') }, writeCall: send('Navision-Customer-POST', 'POST', '/CustomerList') });
more('navision', 'orders', { read: { call: call('Navision-Orders-fetch', 'GET', '/OrderList', {}, odata, 'value', 'No') }, writeCall: send('Navision-Order-POST', 'POST', '/OrderList') });
more('navision', 'stock', { read: { concepts: { No: 'sku' }, call: call('Navision-Inventory-fetch', 'GET', '/ItemsInventory', {}, odata, 'value', 'No') } });
more('business-central', 'customers', { read: { call: call('BusinessCentral-Customers-fetch', 'GET', '/customers', {}, odata, 'value', 'number') }, writeCall: send('BusinessCentral-Customer-POST', 'POST', '/customers') });
more('business-central', 'orders', { read: { call: call('BusinessCentral-SalesOrders-fetch', 'GET', '/salesOrders', { $expand: 'salesOrderLines' }, odata, 'value', 'number') }, writeCall: send('BusinessCentral-SalesOrder-POST', 'POST', '/salesOrders') });
more('business-central', 'stock', { read: {
  example: { number: '1896-S', displayName: 'Wire marker sleeve', inventory: 120, baseUnitOfMeasureCode: 'PCS', lastModifiedDateTime: '2026-11-02T14:03:10Z' },
  concepts: { number: 'sku', inventory: 'stock', displayName: null, baseUnitOfMeasureCode: null },
  call: call('BusinessCentral-Inventory-fetch', 'GET', '/items', { $select: 'number,displayName,inventory,baseUnitOfMeasureCode,lastModifiedDateTime' }, odata, 'value', 'number')
} });
more('business-central', 'prices', { read: {
  example: { number: '1896-S', unitPrice: 12.5, lastModifiedDateTime: '2026-11-02T14:03:10Z' },
  concepts: { number: 'sku', unitPrice: 'price' }, note: 'The item\'s unit price in the local currency; price lists need a custom API page.',
  call: call('BusinessCentral-Prices-fetch', 'GET', '/items', { $select: 'number,unitPrice,lastModifiedDateTime' }, odata, 'value', 'number')
} });
more('business-central', 'invoices', { read: {
  example: { id: 'c3d4e5f6-44e3-ea11-bb43-000d3a2feca1', number: '103001', invoiceDate: '2026-11-03', dueDate: '2026-12-03', customerNumber: '10000', customerName: 'Example BV', orderNumber: 'S-ORD101001', externalDocumentNumber: '#1001', currencyCode: 'EUR', totalAmountIncludingTax: 75.5, status: 'Open' },
  concepts: { id: 'id', number: 'invoice_number', customerName: null, orderNumber: null, externalDocumentNumber: 'order_ref' },
  call: call('BusinessCentral-SalesInvoices-fetch', 'GET', '/salesInvoices', {}, odata, 'value', 'number')
} });
more('sap-s4hana', 'customers', { read: { call: call('S4HANA-BusinessPartners-fetch', 'GET', '/API_BUSINESS_PARTNER/A_BusinessPartner', { $format: 'json', $expand: 'to_BusinessPartnerAddress' }, { type: 'nextLink', path: 'd.__next' }, 'd.results', 'BusinessPartner') } });
more('sap-s4hana', 'orders', { read: { call: call('S4HANA-SalesOrders-fetch', 'GET', '/API_SALES_ORDER_SRV/A_SalesOrder', { $format: 'json', $expand: 'to_Item' }, { type: 'nextLink', path: 'd.__next' }, 'd.results', 'SalesOrder') } });
const exactPaging = { type: 'nextLink', path: 'd.__next' };
more('exact-online', 'customers', { read: { call: call('ExactOnline-Accounts-fetch', 'GET', '/crm/Accounts', { $select: 'ID,Code,Name,Email,Phone,AddressLine1,Postcode,City,Country,VATNumber,Status', $filter: "Status eq 'C'" }, exactPaging, 'd.results', 'Code') }, writeCall: send('ExactOnline-Account-POST', 'POST', '/crm/Accounts') });
more('exact-online', 'orders', { read: { call: call('ExactOnline-SalesOrders-fetch', 'GET', '/salesorder/SalesOrders', { $expand: 'SalesOrderLines' }, exactPaging, 'd.results', 'OrderNumber') }, writeCall: send('ExactOnline-SalesOrder-POST', 'POST', '/salesorder/SalesOrders') });
more('exact-online', 'prices', { read: {
  example: { ItemCode: 'BEER1', Price: 2.5, Currency: 'EUR', Quantity: 1, StartDate: '/Date(1735689600000)/', EndDate: null },
  concepts: { ItemCode: 'sku', Quantity: 'min_qty', StartDate: 'valid_from', EndDate: 'valid_to' },
  call: call('ExactOnline-SalesItemPrices-fetch', 'GET', '/logistics/SalesItemPrices', { $select: 'ItemCode,Price,Currency,Quantity,StartDate,EndDate' }, exactPaging, 'd.results', 'ItemCode')
} });
more('exact-online', 'invoices', { read: {
  example: { InvoiceNumber: 20260001, InvoiceDate: '/Date(1730592000000)/', DueDate: '/Date(1733184000000)/', InvoiceTo: '6a2c1e3f-0000-4000-8000-000000000005', InvoiceToName: 'Example BV', OrderNumber: 1001, YourRef: '#1001', AmountDC: 75.5, Currency: 'EUR', Status: 50 },
  concepts: { InvoiceTo: 'customer_ref', InvoiceToName: null, OrderNumber: null, YourRef: 'order_ref', AmountDC: 'total' },
  call: call('ExactOnline-SalesInvoices-fetch', 'GET', '/salesinvoice/SalesInvoices', { $select: 'InvoiceNumber,InvoiceDate,DueDate,InvoiceTo,InvoiceToName,OrderNumber,YourRef,AmountDC,Currency,Status' }, exactPaging, 'd.results', 'InvoiceNumber')
} });

// ---- CRM
more('salesforce', 'customers', { read: { call: call('Salesforce-Account-query', 'GET', '/services/data/v{XX.X}/query', { q: 'SELECT Id, Name, AccountNumber, Phone, BillingStreet, BillingCity, BillingPostalCode, BillingCountry, Website, LastModifiedDate FROM Account' }, { type: 'nextLink', path: 'nextRecordsUrl' }, 'records', 'AccountNumber') }, writeCall: send('Salesforce-Account-upsert', 'PATCH', '/services/data/v{XX.X}/sobjects/Account/{ExternalIdField}/&{ExternalId}') });
more('hubspot', 'customers', { read: { call: call('HubSpot-Contacts-fetch', 'GET', '/crm/v3/objects/contacts', { properties: 'email,firstname,lastname,phone,company,address,city,zip,country,lastmodifieddate' }, { type: 'cursor', param: 'after', cursorPath: 'paging.next.after' }, 'results', 'properties.email') }, writeCall: send('HubSpot-Contact-POST', 'POST', '/crm/v3/objects/contacts', { properties: '&{Payload}' }) });

// ---- Any REST API: the usual names, with fill-ins for the endpoints.
for (const [entity, fields] of Object.entries({
  stock: [['sku', 'sku', 'text', { required: true }], ['quantity', 'stock', 'number', { required: true }], ['location', 'location', 'text']],
  prices: [['sku', 'sku', 'text', { required: true }], ['price', 'price', 'number', { required: true }], ['currency', 'currency', 'text'], ['valid_from', 'valid_from', 'text']],
  invoices: [['invoice_number', 'invoice_number', 'text', { required: true }], ['invoice_date', 'invoice_date', 'text'], ['due_date', 'due_date', 'text'], ['customer_number', 'customer_ref', 'text'], ['order_number', 'order_ref', 'text'], ['total', 'total', 'number'], ['currency', 'currency', 'text'], ['status', 'status', 'text']]
})) more('rest', entity, { write: fields, writeCall: send(`Rest-${entity}-PUT`, 'PUT', `/{${entity}-endpoint}/&{Payload.${fields[0][0]}}`) });
more('rest', 'customers', { read: { call: call('Rest-Customers-fetch', 'GET', '/{customers-endpoint}', {}, { type: 'page', param: 'page', start: 1, sizeParam: 'limit', size: 100 }, 'items', null) }, writeCall: send('Rest-Customer-PUT', 'PUT', '/{customers-endpoint}/&{Payload.customer_number}') });
more('rest', 'orders', { read: { call: call('Rest-Orders-fetch', 'GET', '/{orders-endpoint}', {}, { type: 'page', param: 'page', start: 1, sizeParam: 'limit', size: 100 }, 'items', null) }, writeCall: send('Rest-Order-POST', 'POST', '/{orders-endpoint}') });

module.exports = { CONCEPTS, SCHEMAS, ACTIVE_VALUES };
