// Offline checks — no Salt key, no network. Run: node test/test.js
const assert = require('assert');
const map = require('../lib/menu-map.json');
assert.strictEqual(map.items.length, 20, 'Monika menu must have 20 items');
for (const i of map.items) {
  assert.ok(i.canonical && typeof i.price === 'number', i.canonical);
  assert.ok(Number.isInteger(i.saltMenuItemId), `${i.canonical}: id must be mapped from Salt (store 55)`);
  if (i.needsSpice) {
    assert.ok(i.spiceModifierOptions.Mild && i.spiceModifierOptions.Medium && i.spiceModifierOptions.Spicy, `${i.canonical}: spice option ids must be mapped`);
  }
}
const spice = map.items.filter(i => i.needsSpice);
assert.strictEqual(spice.length, 6, 'exactly 6 curries need a spice level');
assert.strictEqual(map.storeId, 55, 'storeId must be 55');
console.log('menu-map: 20 items, 6 spice curries, all ids mapped (store 55) — OK');

// telicoArgs must handle all Telico payload shapes, including the versioned
// full-context schema {tool:{name, arguments}, call:{...}} from the API reference.
const { telicoArgs } = require('../lib/salt');
const full = { schema_version: '1.0', tool: { name: 'place_order', arguments: { customer_name: 'Dev Test', items: [] } }, call: { from_number: '+14378305930' } };
assert.strictEqual(telicoArgs(full).customer_name, 'Dev Test', 'tool.arguments must be read');
assert.strictEqual(telicoArgs({ arguments: { a: 1 } }).a, 1, 'arguments must be read');
assert.strictEqual(telicoArgs({ customer_name: 'x' }).customer_name, 'x', 'top-level args must be read');
console.log('telicoArgs: versioned tool.arguments, arguments, and top-level shapes — OK');
console.log('ALL OFFLINE CHECKS PASSED');
