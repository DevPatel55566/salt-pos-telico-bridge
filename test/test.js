// Offline checks — no Salt key, no network. Run: node test/test.js
const assert = require('assert');
const map = require('../lib/menu-map.json');
assert.strictEqual(map.items.length, 20, 'Monika menu must have 20 items');
for (const i of map.items) {
  assert.ok(i.canonical && typeof i.price === 'number', i.canonical);
  assert.strictEqual(i.saltMenuItemId, null, `${i.canonical}: id must be null until mapped from Salt`);
}
const spice = map.items.filter(i => i.needsSpice);
assert.strictEqual(spice.length, 6, 'exactly 6 curries need a spice level');
console.log('menu-map: 20 items, 6 spice curries, all ids unmapped (expected before Salt key) — OK');

// place-order with an unmapped menu must fail cleanly, not crash / not call Salt.
process.env.SALT_API_KEY = 'test-key-that-is-not-real';
const handler = require('../api/place-order');
const req = { method: 'POST', body: { customer_name: 'Leo', customer_phone: '4165550100', order_type: 'takeaway', items: [{ name: 'Dilli Wala Butter Chicken', quantity: 1, spice: 'Medium' }, { name: 'Garlic Naan', quantity: 2 }] } };
const res = { status(code) { this.code = code; return this; }, json(obj) { this.body = obj; } };
handler(req, res).then(() => {
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.success, false);
  assert.match(res.body.message, /not mapped to Salt POS yet/);
  console.log('place-order unmapped-menu guard: returns 200 {success:false} with named items — OK');
  console.log('ALL OFFLINE CHECKS PASSED');
}).catch(e => { console.error('FAIL', e); process.exit(1); });
