// POST /api/get-recent-orders — Telico `get_recent_orders` (up to 3).
// Same Salt limitation as get-previous-order: list + filter by phone.
const { salt, ok, fail, readBody, telicoArgs } = require('../lib/salt');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return fail(res, 'Use POST for get_recent_orders.');
  try {
    const args = telicoArgs(await readBody(req));
    const phone = String(args.phone || args.customer_phone || args.user_number || '').replace(/\D/g, '');
    const count = Math.max(1, Math.min(3, Number(args.count) || 3));
    if (!phone) return fail(res, 'No phone number available to look up recent orders.');
    const r = await salt('/orders?limit=200');
    const list = (r.orders || [])
      .filter(o => String((o.customer && o.customer.phone) || '').replace(/\D/g, '').endsWith(phone.slice(-10)))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, count)
      .map(o => ({ order_id: o.id, external_id: o.externalId, status: o.status, order_type: o.orderType, total: o.total, currency: o.currency, created_at: o.createdAt, items: (o.items || []).map(i => ({ menu_item_id: i.menuItemId, quantity: i.quantity })) }));
    if (!list.length) return fail(res, 'No recent orders found for this number.', { found: 0 });
    return ok(res, { success: true, orders: list, found: list.length });
  } catch (e) {
    return fail(res, `Salt POS could not retrieve recent orders: ${e.message}`, { salt_status: e.status || null });
  }
};
