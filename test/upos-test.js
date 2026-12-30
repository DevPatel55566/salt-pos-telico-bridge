// Offline checks for the Universal POS module (lib/upos.js).
// Run: node test/upos-test.js
// No network, no credentials: the UPOS map and UUID are fakes.
const assert = require('node:assert');
const { parsePostCall } = require('../lib/postcall');
const { buildUposOrder } = require('../lib/upos');

const FAKE_MAP = { items: [
  { canonical: 'Dilli Wala Butter Chicken', external_pos_id: 'I101', price_cents: 1999,
    spiceModifierOptions: { Mild: 'MI1', Medium: 'MI2', Spicy: 'MI3' } },
  { canonical: 'Garlic Naan', external_pos_id: 'I102', price_cents: 499 },
  { canonical: 'Charcoal-Smoked Dal Makhani', external_pos_id: 'I103', price_cents: 1699,
    spiceModifierOptions: { Mild: 'MI1', Medium: 'MI2', Spicy: 'MI3' } },
] };
const OPTS = { uuid: '00000000-0000-0000-0000-000000000000', locationId: '8820000089' };

function parseOrder(dishes, extra = {}) {
  return parsePostCall({ 'Requested Dish / Item': dishes, 'Pickup or Delivery': extra.type || 'Pickup', 'Customer Phone': '+14378305930', 'Customer Name': 'Dev', call_id: 'call_test_upos_1', 'Call Successful': true, ...extra.fields });
}

// Charges: subtotal in cents, 13% HST, no delivery fee on pickup.
const p1 = parseOrder('1 Dilli Wala Butter Chicken Medium, 2 Garlic Naan');
const b1 = buildUposOrder(p1, FAKE_MAP, OPTS);
assert.ok(!b1.problems, `pickup order must build, got ${JSON.stringify(b1.problems)}`);
assert.strictEqual(b1.orderBody.order.charges.subtotal, 2997, 'subtotal must be 1999 + 2x499');
assert.strictEqual(b1.orderBody.order.charges.tax, 390, 'tax must be 13% of 2997, rounded');
assert.strictEqual(b1.orderBody.order.charges.delivery_fee, 0, 'pickup has no delivery fee');
assert.strictEqual(b1.orderBody.order.charges.total, 3387, 'total must be subtotal + tax');
assert.strictEqual(b1.orderBody.order.service_type, 'ASAP PICKUP', 'pickup service type');
assert.strictEqual(b1.orderBody.order.platform, 'TELICO', 'platform must be TELICO');
assert.strictEqual(b1.orderBody.order.merchant, 'Desi Bar & Grill', 'merchant name');
assert.strictEqual(b1.orderBody.external_location_id, '8820000089', 'location id');
assert.strictEqual(b1.orderBody.external_integration_merchant_uuid, OPTS.uuid, 'uuid in body');
assert.strictEqual(b1.orderBody.order.items[0].external_pos_id, 'I101', 'butter chicken UPOS id');
assert.strictEqual(b1.orderBody.order.items[0].subitems[0].external_pos_id, 'MI2', 'medium spice must map to MI2');
assert.strictEqual(b1.orderBody.order.items[1].external_pos_id, 'I102', 'garlic naan UPOS id');
assert.strictEqual(b1.orderBody.order.items[1].subitems, undefined, 'naan has no subitems');

// Delivery: $3.99 fee, ASAP DELIVERY, address carried when present.
const p2 = parseOrder('1 Charcoal-Smoked Dal Makhani Spicy', { type: 'Delivery', fields: { 'Delivery Address': '341 Main St N, Brampton, ON' } });
const b2 = buildUposOrder(p2, FAKE_MAP, OPTS);
assert.ok(!b2.problems, `delivery order must build, got ${JSON.stringify(b2.problems)}`);
assert.strictEqual(b2.orderBody.order.charges.subtotal, 1699, 'dal subtotal');
assert.strictEqual(b2.orderBody.order.charges.tax, 221, 'tax must be 13% of 1699, rounded');
assert.strictEqual(b2.orderBody.order.charges.delivery_fee, 399, 'delivery fee must be 399 cents');
assert.strictEqual(b2.orderBody.order.charges.total, 2319, 'delivery total');
assert.strictEqual(b2.orderBody.order.service_type, 'ASAP DELIVERY', 'delivery service type');
assert.strictEqual(b2.orderBody.order.items[0].subitems[0].external_pos_id, 'MI3', 'spicy must map to MI3');
assert.strictEqual(b2.orderBody.order.customer.address, '341 Main St N, Brampton, ON', 'delivery address must be carried');

// Missing spice on a spice dish defaults to Medium (same as Salt).
const p3 = parseOrder('1 Charcoal-Smoked Dal Makhani');
const b3 = buildUposOrder(p3, FAKE_MAP, OPTS);
assert.ok(!b3.problems, 'missing spice must still build');
assert.strictEqual(b3.orderBody.order.items[0].subitems[0].name, 'Medium', 'spice must default to Medium');
assert.strictEqual(b3.orderBody.order.items[0].subitems[0].external_pos_id, 'MI2', 'default medium id');

// A dish with no UPOS entry refuses the whole order build.
const p4 = parseOrder('1 Dilli Wala Butter Chicken Medium, 1 Butter Naan');
const b4 = buildUposOrder(p4, FAKE_MAP, OPTS);
assert.ok(b4.problems && b4.problems.length === 1, 'unmapped dish must produce exactly one problem');
assert.match(b4.problems[0], /Butter Naan/, 'problem must name the unmapped dish');
assert.strictEqual(b4.orderBody, undefined, 'failed build must have no order body');

// An empty UPOS map refuses everything (the state until getmenus works).
const b5 = buildUposOrder(p1, { items: [] }, OPTS);
assert.ok(b5.problems && b5.problems.length >= 2, 'empty map must refuse all dishes');

// Missing UUID or location refuses the build with a clear reason.
const b6 = buildUposOrder(p1, FAKE_MAP, { uuid: null, locationId: '8820000089' });
assert.ok(b6.problems && b6.problems.some(x => x.includes('UPOS_MERCHANT_UUID')), 'missing uuid must be a problem');
const b7 = buildUposOrder(p1, FAKE_MAP, { uuid: OPTS.uuid, locationId: null });
assert.ok(b7.problems && b7.problems.some(x => x.includes('UPOS_LOCATION_ID')), 'missing location must be a problem');

console.log('upos: charges, spice, delivery, address, refusal guards — OK');
console.log('ALL UPOS CHECKS PASSED');
