// POST /api/telico-post-call-upos — the middleman between Telico and
// Universal POS. Same shape as /api/telico-post-call (Salt), but the
// order is built for UPOS (API v4.02) and posted to putorders.asp.
//
// Safety: UPOS_MODE env var. Default (unset) is "log" — parse the
// payload, log what WOULD be ordered, post nothing. Set UPOS_MODE=live
// in Vercel only after the Merchant UUID is proven (the menu download
// works) and the UPOS menu map is filled from it. Until then every order
// is refused with a clear reason: a missing UUID, a missing location,
// a dish with no UPOS id, or an empty menu map all stop the order
// instead of letting it vanish. Always answers HTTP 200 so Telico never
// retries the same call into a duplicate order.
const { ok, readBody } = require('../lib/salt');
const { parsePostCall } = require('../lib/postcall');
const { buildUposOrder, uposPostOrder, uposUuid, uposLocationId } = require('../lib/upos');

const MODE = (process.env.UPOS_MODE || 'log').toLowerCase();

module.exports = async (req, res) => {
  if (req.method === 'GET') return ok(res, { success: true, mode: MODE, message: 'Telico post-call middleman for Universal POS. POST Telico post-call webhooks here.' });
  if (req.method !== 'POST') return ok(res, { success: false, message: 'Use POST for telico-post-call-upos.' });
  try {
    const body = await readBody(req);
    const parsed = parsePostCall(body);
    console.log('[upos-post-call] mode=%s call=%s phone=%s items=%d unmatched=%j', MODE, parsed.callId, parsed.customerPhone, parsed.items.length, parsed.unmatched);

    if (parsed.callSuccessful === false) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'Call marked unsuccessful; no order placed.' });
    }
    if (!parsed.items.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'No order items found in post-call data.', unmatched: parsed.unmatched });
    }
    if (!parsed.customerPhone && parsed.orderType !== 'dine_in') {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'No customer phone in post-call data; cannot place a takeaway/delivery order.' });
    }
    // All-or-nothing: if any dish from the call could not be matched,
    // place NOTHING. A partial order would leave the customer waiting
    // for food the kitchen never saw.
    if (parsed.unmatched.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: `These dishes are not on the menu: ${parsed.unmatched.join('; ')}.`, unmatched: parsed.unmatched, parsed_items: parsed.items });
    }

    const uposMap = require('../lib/upos-menu-map.json');
    let uuid = null, locationId = null;
    try { uuid = uposUuid(); } catch { uuid = null; }
    try { locationId = uposLocationId(); } catch { locationId = null; }
    const { orderBody, problems } = buildUposOrder(parsed, uposMap, { uuid, locationId });
    if (problems && problems.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: `Cannot build the Universal POS order: ${problems.join('; ')}`, problems });
    }

    if (MODE !== 'live') {
      console.log('[upos-post-call] LOG-ONLY, would post: %j', orderBody);
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'Log-only mode: order parsed but not posted. Set UPOS_MODE=live to post orders.', would_post: orderBody });
    }

    const result = await uposPostOrder(orderBody);
    console.log('[upos-post-call] POSTED to Universal POS: %j', result);
    return ok(res, {
      success: true, mode: MODE, placed: true,
      order_id: orderBody.order.id, order_code: orderBody.order.code,
      total_cents: orderBody.order.charges.total,
      message: `Order posted to Universal POS, code ${orderBody.order.code}, total $${(orderBody.order.charges.total / 100).toFixed(2)} CAD.`,
      upos_response: result,
    });
  } catch (e) {
    console.log('[upos-post-call] ERROR %s', e.message);
    return ok(res, { success: false, mode: MODE, placed: false, message: `Universal POS middleman failed: ${e.message}` });
  }
};
