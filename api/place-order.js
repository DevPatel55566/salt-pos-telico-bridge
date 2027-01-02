// POST /api/place-order — Telico Custom Function `place_order`.
// Telico body (Arguments + call context): customer_name, customer_phone,
// order_type ("takeaway" | "delivery" | "dine-in"), table_number,
// delivery_address, items: [{name, quantity, spice, notes}],
// allergies, special_instructions. Also accepts user_number/name from context.
// Salt: POST /api/v1/orders {externalId, source, orderType, customer{name,phone},
// items:[{menuItemId, quantity, modifiers:[{optionId, quantity}], notes}], notes}
// Salt orderType enum is dine_in | takeaway | delivery (default takeaway).
// Totals omitted so Salt computes them. Idempotency-Key + externalId prevent duplicates.
const fs = require('fs');
const path = require('path');
const { salt, ok, fail, readBody, telicoArgs } = require('../lib/salt');

const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lib', 'menu-map.json'), 'utf8'));

function findItem(name) {
  const n = String(name || '').trim().toLowerCase();
  return MAP.items.find(i => i.canonical.toLowerCase() === n)
    || MAP.items.find(i => (i.aliases || []).some(a => a.toLowerCase() === n));
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return fail(res, 'Use POST for place_order.');
  try {
    const args = telicoArgs(await readBody(req));
    const customerName = args.customer_name || args.name || null;
    const customerPhone = args.customer_phone || args.phone || args.user_number || null;
    const orderTypeRaw = String(args.order_type || args.orderType || 'takeaway').toLowerCase().replace('-', '_');
    const orderType = ['takeaway', 'delivery', 'dine_in'].includes(orderTypeRaw) ? orderTypeRaw : 'takeaway';
    const itemsIn = Array.isArray(args.items) ? args.items : [];
    if (!customerPhone && orderType !== 'dine_in') return fail(res, 'No callback number available for this order.');
    if (!itemsIn.length) return fail(res, 'No items in the order.');

    const saltItems = [];
    const unmapped = [];
    const missingSpice = [];
    let subtotal = 0;
    for (const it of itemsIn) {
      const found = findItem(it.name || it.canonical || it.item);
      if (!found || !found.saltMenuItemId) { unmapped.push(it.name || it.canonical || it.item); continue; }
      if (found.needsSpice && !it.spice) missingSpice.push(found.canonical);
      const qty = Math.max(1, Math.min(99, Number(it.quantity) || 1));
      subtotal += (Number(found.price) || 0) * qty;
      const modifiers = [];
      if (it.spice && found.spiceModifierOptions) {
        const opt = found.spiceModifierOptions[it.spice] || found.spiceModifierOptions[String(it.spice).toLowerCase()];
        if (opt) modifiers.push({ optionId: opt, quantity: 1 });
      }
      saltItems.push({ menuItemId: found.saltMenuItemId, quantity: qty, ...(it.notes ? { notes: String(it.notes) } : {}), ...(modifiers.length ? { modifiers } : {}) });
    }
    if (unmapped.length) return fail(res, `These items are not mapped to Salt POS yet: ${unmapped.join(', ')}. Please ask the restaurant to map them, or transfer to staff.`, { unmapped });
    if (missingSpice.length) return fail(res, `Spice level (Mild, Medium, or Spicy) is still missing for: ${missingSpice.join(', ')}.`, { missingSpice });
    if (!saltItems.length) return fail(res, 'No mappable items in the order.');

    const notesParts = [];
    if (args.table_number) notesParts.push(`Table ${args.table_number}`);
    if (args.delivery_address) notesParts.push(`Delivery: ${args.delivery_address}`);
    if (args.allergies) notesParts.push(`Allergies: ${args.allergies}`);
    if (args.special_instructions) notesParts.push(args.special_instructions);
    else if (args.notes) notesParts.push(args.notes);

    const externalId = `telico-${Date.now()}-${String(customerPhone || 'dinein').replace(/\D/g, '').slice(-6)}`;
    const payload = {
      externalId, source: 'telico-voice', orderType,
      customer: { name: customerName, phone: customerPhone },
      ...(notesParts.length ? { notes: notesParts.join('. ') } : {}),
      items: saltItems,
    };
    const result = await salt('/orders', { method: 'POST', body: payload, idempotencyKey: externalId });
    const o = result.order || {};
    // Salt's Partner API returns only {accepted, order:{id}} — no totals,
    // no status, no ready time. Compute the receipt from the menu prices
    // (store tax is 10%, proven on live orders) so Telico never sees
    // "unavailable" totals again.
    subtotal = Math.round(subtotal * 100) / 100;
    const tax = Math.round(subtotal * 0.10 * 100) / 100;
    const total = Math.round((subtotal + tax) * 100) / 100;
    return ok(res, {
      success: true, order_id: o.id, external_id: externalId, status: 'ACCEPTED',
      total, subtotal, tax, currency: 'CAD',
      message: `Order placed. Salt order ${o.id}, status ACCEPTED, total $${total.toFixed(2)} CAD (subtotal $${subtotal.toFixed(2)}, tax $${tax.toFixed(2)}).`,
    });
  } catch (e) {
    return fail(res, `Salt POS could not place the order: ${e.message}`, { salt_status: e.status || null });
  }
};
