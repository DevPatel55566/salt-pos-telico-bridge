// POST /api/update-order — Telico `update_order`.
// IMPORTANT SALT LIMITATION, verified from the Salt docs Dec 24, 2026:
// Salt PATCH /orders/{id} changes ONLY the status
// (ACCEPTED | IN_PROGRESS | READY | COMPLETED | CANCELLED | REJECTED).
// There is NO Salt endpoint to add/remove/replace an item, change a quantity,
// or change a modifier on an existing order. POST /orders/{id}/cancel exists.
// So: status-only updates go through here; item/quantity changes return a
// clear failure so Monika offers a transfer instead of claiming an update
// happened. A real item change would need cancel + re-place as a new order,
// which Monika must NOT do without the caller's clear confirmation.
const { salt, ok, fail, readBody, telicoArgs } = require('../lib/salt');

const STATUSES = ['ACCEPTED', 'IN_PROGRESS', 'READY', 'COMPLETED', 'CANCELLED', 'REJECTED'];

module.exports = async (req, res) => {
  if (req.method !== 'POST') return fail(res, 'Use POST for update_order.');
  try {
    const args = telicoArgs(await readBody(req));
    const orderId = args.order_id || args.orderId;
    if (!orderId) return fail(res, 'No order selected to update.');
    const hasItemChange = !!(args.items || args.add_items || args.remove_items || args.change_quantity || args.item_changes);
    if (hasItemChange) {
      return fail(res, 'Salt POS does not support changing items or quantities on an existing order — only its status can be changed. Please transfer to Brampton staff for an item change, or cancel and re-place only if the caller clearly agrees.', { order_id: orderId, item_change_not_supported: true });
    }
    if (args.cancel === true || String(args.cancel).toLowerCase() === 'true') {
      const r = await salt(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
      return ok(res, { success: true, order_id: (r.order || {}).id, status: (r.order || {}).status, message: 'Order cancelled.' });
    }
    if (args.status) {
      const status = String(args.status).toUpperCase();
      if (!STATUSES.includes(status)) return fail(res, `Unknown status: ${status}.`);
      if (status === 'CANCELLED') {
        const r = await salt(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
        return ok(res, { success: true, order_id: (r.order || {}).id, status: (r.order || {}).status, message: 'Order cancelled.' });
      }
      const r = await salt(`/orders/${encodeURIComponent(orderId)}`, { method: 'PATCH', body: { status } });
      return ok(res, { success: true, order_id: (r.order || {}).id, status: (r.order || {}).status, message: `Order status updated to ${status}.` });
    }
    return fail(res, 'Nothing to update: no status and no supported change was provided. Item changes are not supported by Salt POS on an existing order.');
  } catch (e) {
    return fail(res, `Salt POS could not update the order: ${e.message}`, { salt_status: e.status || null });
  }
};
