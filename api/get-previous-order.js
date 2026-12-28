// POST /api/get-previous-order — Telico `get_previous_order`.
// Telico GET tools carry no body and only fixed query params, so previous-order
// lookup is done as a POST to this bridge with {phone} or {order_id}.
// Salt has no customer lookup endpoint: this lists partner orders
// (GET /orders?limit=200) and filters by customer.phone, newest first.
// Salt: GET /orders, GET /orders/{id}. No dedicated customers endpoint.
const { salt, ok, fail, readBody, telicoArgs } = require('../lib/salt');

function summarise(o) {
  return {
    order_id: o.id, external_id: o.externalId, status: o.status, order_type: o.orderType,
    customer: o.customer, total: o.total, subtotal: o.subtotal, currency: o.currency,
    created_at: o.createdAt, estimated_ready_at: o.estimatedReadyAt,
    items: (o.items || []).map(i => ({ menu_item_id: i.menuItemId, quantity: i.quantity, notes: i.notes || null })),
    notes: o.notes || null,
  };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return fail(res, 'Use POST for get_previous_order.');
  try {
    const args = telicoArgs(await readBody(req));
    const phone = String(args.phone || args.customer_phone || args.user_number || '').replace(/\D/g, '');
    if (args.order_id) {
      const r = await salt(`/orders/${encodeURIComponent(args.order_id)}`);
      return ok(res, { success: true, order: summarise(r.order || r) });
    }
    if (!phone) return fail(res, 'No phone number available to look up previous orders.');
    const r = await salt('/orders?limit=200');
    const list = (r.orders || []).filter(o => String((o.customer && o.customer.phone) || '').replace(/\D/g, '').endsWith(phone.slice(-10)) || String((o.customer && o.customer.phone) || '').replace(/\D/g, '') === phone);
    if (!list.length) return fail(res, 'No previous orders found for this number.', { found: 0 });
    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return ok(res, { success: true, order: summarise(list[0]), found: list.length });
  } catch (e) {
    return fail(res, `Salt POS could not retrieve previous orders: ${e.message}`, { salt_status: e.status || null });
  }
};
