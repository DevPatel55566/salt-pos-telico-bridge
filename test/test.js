// Offline checks — no Salt key, no network. Run: node test/test.js
const assert = require('assert');
const map = require('../lib/menu-map.json');
assert.strictEqual(map.items.length, 87, 'Monika menu must have 87 items (85 live + 2 drinks)');
for (const i of map.items) {
  assert.ok(i.canonical && typeof i.price === 'number', i.canonical);
  assert.ok(Number.isInteger(i.saltMenuItemId), `${i.canonical}: id must be mapped from Salt (store 55)`);
  if (i.needsSpice) {
    assert.ok(i.spiceModifierOptions.Mild && i.spiceModifierOptions.Medium && i.spiceModifierOptions.Spicy, `${i.canonical}: spice option ids must be mapped`);
  }
}
const spice = map.items.filter(i => i.needsSpice);
assert.strictEqual(spice.length, 19, 'exactly 19 main-course items need a spice level');
assert.strictEqual(map.storeId, 55, 'storeId must be 55');
console.log('menu-map: 87 items, 19 spice mains, all ids mapped (store 55) — OK');

// telicoArgs must handle all Telico payload shapes, including the versioned
// full-context schema {tool:{name, arguments}, call:{...}} from the API reference.
const { telicoArgs } = require('../lib/salt');
const full = { schema_version: '1.0', tool: { name: 'place_order', arguments: { customer_name: 'Dev Test', items: [] } }, call: { from_number: '+14378305930' } };
assert.strictEqual(telicoArgs(full).customer_name, 'Dev Test', 'tool.arguments must be read');
assert.strictEqual(telicoArgs({ arguments: { a: 1 } }).a, 1, 'arguments must be read');
assert.strictEqual(telicoArgs({ customer_name: 'x' }).customer_name, 'x', 'top-level args must be read');
console.log('telicoArgs: versioned tool.arguments, arguments, and top-level shapes — OK');
// Post-call middleman parser — must handle Telico's structured fields and
// free-text dish lists, because the exact webhook shape is undocumented.
const { parsePostCall } = require('../lib/postcall');
const structured = {
  call_id: 'call_abc123', 'Call Successful': true,
  'Customer Name': 'Dev Test', 'Customer Phone': '+14378305930',
  'Requested Dish / Item': '2 Dilli Wala Butter Chicken Medium, 1 Garlic Naan',
  'Special Requests / Notes': 'No onions', 'Pickup or Delivery': 'Pickup',
};
const p1 = parsePostCall(structured);
assert.strictEqual(p1.customerPhone, '+14378305930', 'phone must be read from structured fields');
assert.strictEqual(p1.orderType, 'takeaway', 'Pickup must map to takeaway');
assert.strictEqual(p1.items.length, 2, 'two dishes must parse');
assert.strictEqual(p1.items[0].name, 'Dilli Wala Butter Chicken', 'first dish must be Dilli Wala Butter Chicken');
assert.strictEqual(p1.items[0].quantity, 2, 'first dish quantity must be 2');
assert.strictEqual(p1.items[0].spice, 'Medium', 'first dish spice must be Medium');
assert.strictEqual(p1.items[1].name, 'Garlic Naan', 'second dish must be Garlic Naan');
assert.strictEqual(p1.unmatched.length, 0, 'nothing unmatched');
const p2 = parsePostCall({ summary: 'Caller ordered Butter Chicken spicy and one Mango Lassi for delivery, phone 4378305930' });
assert.strictEqual(p2.items.length, 2, 'summary text must parse two dishes');
assert.strictEqual(p2.items[0].name, 'Dilli Wala Butter Chicken', 'Butter Chicken alias must resolve');
assert.strictEqual(p2.items[0].spice, 'Spicy', 'spicy must parse');
assert.strictEqual(p2.items[1].name, 'Tutti Frooty Mango Lassi', 'Mango Lassi alias must resolve');
assert.strictEqual(p2.orderType, 'delivery', 'delivery must parse from summary');
const p3 = parsePostCall({ 'Call Successful': false, 'Requested Dish / Item': '1 Garlic Naan' });
assert.strictEqual(p3.callSuccessful, false, 'unsuccessful call must be flagged');
const p4 = parsePostCall({ summary: 'Caller asked for opening hours only.' });
assert.strictEqual(p4.items.length, 0, 'non-order call must parse zero items');
const p5 = parsePostCall({ summary: 'The customer ordered 1 Garlic Naan for pickup. Phone number is 437-830-5930.' });
assert.strictEqual(p5.customerPhone, '+14378305930', 'phone must be read from summary text when no phone field exists');
assert.strictEqual(p5.items.length, 1, 'summary-only order must parse one dish');
assert.strictEqual(p5.items[0].name, 'Garlic Naan', 'summary-only dish must be Garlic Naan');
// Dec 29, 2026 test call: the extracted "Customer Phone" field held
// Monika's own number (+16474770201), not the caller's. from_number wins.
const p6 = parsePostCall({
  call_id: 'call_ed01f1415d95e8f2dd95f8bd703', 'Call Successful': true,
  'Customer Phone': '+16474770201',
  'Requested Dish / Item': 'One Dilli Wala Butter Chicken, Mild',
  'Pickup or Delivery': 'Pickup',
  call: { from_number: '+4378305930', to_number: '+16474770201' },
});
assert.strictEqual(p6.customerPhone, '+14378305930', 'from_number must beat a wrong extracted Customer Phone');
assert.strictEqual(p6.items.length, 1, 'transferred-call order must still parse one dish');
assert.strictEqual(p6.items[0].name, 'Dilli Wala Butter Chicken', 'transferred-call dish must be Dilli Wala Butter Chicken');
assert.strictEqual(p6.items[0].spice, 'Mild', 'transferred-call spice must be Mild');
// Dec 29, 2026 live call: the webhook payload's generic "id" was the
// assistant id 326, not the call id — it must not become the externalId,
// or every call would share one id and Salt would drop later orders.
const p7 = parsePostCall({
  'Requested Dish / Item': '1 Garlic Naan', 'Pickup or Delivery': 'Pickup',
  'Customer Phone': '+14378305930', id: 326, assistant_id: 326,
  call: { call_id: 'call_abc123', from_number: '+14378305930', to_number: '+16474770201' },
});
assert.strictEqual(p7.callId, 'call_abc123', 'real call_id must win over generic id fields');
const p8 = parsePostCall({
  'Requested Dish / Item': '1 Garlic Naan', 'Pickup or Delivery': 'Pickup',
  'Customer Phone': '+14378305930', id: 326,
});
assert.strictEqual(p8.callId, null, 'a bare numeric id must not be treated as a call id');
// The assistant's own name must not become the customer name.
const p9 = parsePostCall({
  'Requested Dish / Item': '1 Garlic Naan', 'Pickup or Delivery': 'Pickup',
  'Customer Phone': '+14378305930', name: 'Monika - Desi Bar & Grill',
});
assert.strictEqual(p9.customerName, null, 'generic name field must not be read as the customer name');
// Telico may send field names in camelCase (callerName) — those must match too.
const p10 = parsePostCall({
  'Requested Dish / Item': '1 Garlic Naan', 'Pickup or Delivery': 'Pickup',
  customerPhone: '+14378305930', callerName: 'Leo Patel',
  assistant: { name: 'Monika - Desi Bar & Grill' },
});
assert.strictEqual(p10.customerName, 'Leo Patel', 'camelCase callerName must be read as the customer name');
assert.strictEqual(p10.customerPhone, '+14378305930', 'camelCase customerPhone must be read');
console.log('postcall parser: structured fields, summary text, aliases, spice, unsuccessful + non-order calls — OK');
// Dec 29, 2026 mirror: dishes not on the live DBG Brampton menu must not
// parse, so no order is ever placed for them. Chicken Tikka Masala is the
// old test dish and is unavailable in Salt now.
const p11 = parsePostCall({ 'Requested Dish / Item': '1 Chicken Tikka Masala Medium', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p11.items.length, 0, 'off-menu dish must parse zero items');
assert.strictEqual(p11.unmatched.length, 1, 'off-menu dish must land in unmatched');
// "Chicken Biryani" alone is ambiguous (BONELESS vs BONE IN) and must not
// match either — Monika asks which one.
const p12 = parsePostCall({ 'Requested Dish / Item': '1 Chicken Biryani', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p12.items.length, 0, 'bare Chicken Biryani must parse zero items');
const p13 = parsePostCall({ 'Requested Dish / Item': '1 Pani Puri, 1 Chicken Biryani - BONELESS', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p13.items.length, 2, 'Pani Puri alias and boneless biryani must both parse');
assert.strictEqual(p13.items[0].name, 'Chulbule Dilliwale Gol Gappe (Pani Puri)', 'Pani Puri alias must resolve');
assert.strictEqual(p13.items[1].name, 'Chicken Biryani - BONELESS', 'boneless biryani must parse');
// Dec 29, 2026 8:17 PM Kumar delivery: Telico transcribed the dal as
// "makhni" (not "makhani") and the whole order was refused because that
// one dish did not match. Spelling variants must resolve.
const p15 = parsePostCall({ 'Requested Dish / Item': '1 fried butter naan, 2 butter roti, 1 plain naan, 1 spicy charcoal-smoked dal makhni, 1 garlic naan', 'Pickup or Delivery': 'Delivery', 'Customer Phone': '+6478956313', 'Customer Name': 'Kumar', call_id: 'call_7e7c36f2ba5d49a1a05cd0ff9b7bd9d8', 'Call Successful': true });
assert.strictEqual(p15.items.length, 5, 'Kumar delivery must parse all five dishes');
assert.strictEqual(p15.unmatched.length, 0, 'Kumar delivery must have nothing unmatched');
assert.strictEqual(p15.items[3].name, 'Charcoal-Smoked Dal Makhani', 'dal makhni spelling must resolve');
assert.strictEqual(p15.items[3].spice, 'Spicy', 'spicy dal must parse');
assert.strictEqual(p15.orderType, 'delivery', 'Kumar order must be delivery');
assert.strictEqual(p15.customerName, 'Kumar', 'Kumar name must parse');
// Fuzzy matching (Dec 29, 2026): a 1–2 letter slip in transcription must
// still match, or one bad dish refuses the whole order. Short dish names
// callers actually say must resolve too. Ambiguous short phrases must
// still NOT match, or the wrong dish gets ordered.
const p16 = parsePostCall({ 'Requested Dish / Item': '1 Buter Naan, 1 Chilli Chiken, 1 Moong Dal Halwa, 1 Chocolate Cake, 1 Rasmalai', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p16.items.length, 5, 'typos and short forms must all parse');
assert.strictEqual(p16.unmatched.length, 0, 'typos and short forms must have nothing unmatched');
assert.strictEqual(p16.items[0].name, 'Butter Naan', 'Buter Naan typo must resolve');
assert.strictEqual(p16.items[1].name, 'Chilli Chicken', 'Chilli Chiken typo must resolve');
assert.strictEqual(p16.items[2].name, 'Moong Dal Halwa – Grandma\'s Recipe', 'Moong Dal Halwa short form must resolve');
assert.strictEqual(p16.items[3].name, 'Death by Chocolate Cake', 'Chocolate Cake short form must resolve');
assert.strictEqual(p16.items[4].name, 'Pista Rasmalai', 'Rasmalai short form must resolve');
const p17 = parsePostCall({ 'Requested Dish / Item': '1 Jalapeno Malai Paneer Tikka', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p17.items.length, 1, 'accent-free Jalapeno must parse');
assert.strictEqual(p17.items[0].name, 'Jalapeño Malai Paneer Tikka', 'Jalapeno must resolve to Jalapeño dish');
const p18 = parsePostCall({ 'Requested Dish / Item': '1 Chicken Tikka Masala, 1 Paneer Tikka, 1 Chicken Biryani', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p18.items.length, 0, 'off-menu and ambiguous dishes must still parse zero items');
assert.strictEqual(p18.unmatched.length, 3, 'off-menu and ambiguous dishes must all land in unmatched');
// Single-word orders callers actually say must resolve to the only dish
// they can mean. "Chicken Tikka" is deliberately NOT an alias: it would
// also match "Chicken Tikka Masala", which is off the menu.
const p14 = parsePostCall({ 'Requested Dish / Item': '1 Lassi, 1 Chai, 1 Kulcha', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p14.items.length, 3, 'Lassi, Chai and Kulcha must all parse');
assert.strictEqual(p14.items[0].name, 'Tutti Frooty Mango Lassi', 'Lassi must resolve to Mango Lassi');
assert.strictEqual(p14.items[1].name, 'Masala Chai', 'Chai must resolve to Masala Chai');
assert.strictEqual(p14.items[2].name, 'Chicken Keema Kulcha', 'Kulcha must resolve to Chicken Keema Kulcha');
console.log('mirror guards: off-menu dish unmatched, bare biryani ambiguous, aliases resolve — OK');
// Dec 30, 2026 12:01 PM Sam call (call_6d2cbc9db95b830e963f24d4f2d): the
// caller ordered in Hindi ("लहसुनी दाल तड़का") and the order never
// reached Salt. Two parser gaps caused it: (1) Hindi (Devanagari) dish
// names never matched the English menu, because normName strips
// non-Latin characters; (2) a stray order-meta word ("pickup") in the
// dish field landed in `unmatched` and the all-or-nothing rule refused
// the whole order even though the dish itself matched.
const hindiCount = map.items.filter(i => i.hindi).length;
assert.strictEqual(hindiCount, 16, 'exactly the 16 popular items must carry a Hindi name');
const p19 = parsePostCall({ 'Requested Dish / Item': '1 लहसुनी दाल तड़का mild', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14162737272' });
assert.strictEqual(p19.items.length, 1, 'Hindi dish must parse one item');
assert.strictEqual(p19.items[0].name, 'Lehsuni Dal Tadka', 'Hindi dish must resolve to Lehsuni Dal Tadka');
assert.strictEqual(p19.items[0].spice, 'Mild', 'Hindi dish spice must be Mild');
assert.strictEqual(p19.unmatched.length, 0, 'Hindi dish must have nothing unmatched');
const p20 = parsePostCall({ 'Requested Dish / Item': '1 Lasooni Dal Tadka mild, pickup', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14162737272' });
assert.strictEqual(p20.items.length, 1, 'dish plus pickup word must parse one item');
assert.strictEqual(p20.items[0].name, 'Lehsuni Dal Tadka', 'dish plus pickup word must resolve');
assert.strictEqual(p20.unmatched.length, 0, 'pickup word must be skipped, not unmatched');
const p21 = parsePostCall({
  call_id: 'call_6d2cbc9db95b830e963f24d4f2d', 'Call Successful': true,
  'Customer Name': 'Sam', 'Requested Dish / Item': 'लहसुनी दाल तड़का',
  'Pickup or Delivery': 'Pickup',
  'Call Summary': 'Sam placed a pickup order for one mild लहसुनी दाल तड़का. The order was confirmed for a total of $14.99.',
  call: { from_number: '+14162737272', to_number: '+16474770201' },
});
assert.strictEqual(p21.items.length, 1, 'Sam call payload must parse one item');
assert.strictEqual(p21.items[0].name, 'Lehsuni Dal Tadka', 'Sam call dish must resolve');
assert.strictEqual(p21.customerPhone, '+14162737272', 'Sam call phone must parse');
assert.strictEqual(p21.unmatched.length, 0, 'Sam call must have nothing unmatched');
const p22 = parsePostCall({ 'Requested Dish / Item': '1 दिल्ली वाला बटर चिकन medium', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p22.items.length, 1, 'Hindi butter chicken must parse');
assert.strictEqual(p22.items[0].name, 'Dilli Wala Butter Chicken', 'Hindi butter chicken must resolve');
assert.strictEqual(p22.items[0].spice, 'Medium', 'Hindi butter chicken spice must be Medium');
const p23 = parsePostCall({ 'Requested Dish / Item': '1 Chicken Tikka Masala, pickup', 'Pickup or Delivery': 'Pickup', 'Customer Phone': '+14378305930' });
assert.strictEqual(p23.items.length, 0, 'off-menu dish plus pickup must parse zero items');
assert.strictEqual(p23.unmatched.length, 1, 'off-menu dish must still land in unmatched (pickup skipped, dish not masked)');
assert.strictEqual(p23.unmatched[0], '1 Chicken Tikka Masala', 'unmatched must be the off-menu dish only');
console.log('Hindi orders + pickup-word guard: Hindi dish names resolve, order-meta words skipped, off-menu dishes still refused — OK');
console.log('ALL OFFLINE CHECKS PASSED');
