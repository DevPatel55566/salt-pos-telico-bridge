// POST /api/telico-post-call — the middleman between Telico and Salt POS.
//
// Telico's "Send post-call data to your own webhook" switch POSTs each
// finished call to this URL. We parse the order out of the post-call
// fields/summary and place it into Salt POS after the caller hangs up.
// This needs no Custom Function Tools and no Power User role.
//
// Safety: POST_CALL_MODE env var. Default (unset) is "log" — parse the
// payload, log what WOULD be ordered, place nothing. Set POST_CALL_MODE=live
// in Vercel only after the parsed orders in the logs have been checked
// against real calls. Always answers HTTP 200 so Telico never retries
// the same call into a duplicate order; Salt idempotency (externalId +
// Idempotency-Key from the Telico call_id) is the second guard.
const { salt, ok, readBody } = require('../lib/salt');
const { parsePostCall } = require('../lib/postcall');

const MODE = (process.env.POST_CALL_MODE || 'log').toLowerCase();

function saltItems(parsed) {
  const out = [];
  const problems = [];
  for (const it of parsed.items) {
    if (!it.saltMenuItemId) { problems.push(`${it.name}: not mapped to Salt`); continue; }
    let spice = it.spice;
    if (it.needsSpice && !spice) {
      // Monika's prompt: "regular"/"normal" = Medium, and she always asks.
      // A missing spice in the summary means the caller never specified one.
      spice = 'Medium';
    }
    const modifiers = [];
    if (spice) {
      const MAP = require('../lib/menu-map.json');
      const menuItem = MAP.items.find(i => i.canonical === it.name);
      const opt = menuItem && menuItem.spiceModifierOptions && menuItem.spiceModifierOptions[spice];
      if (opt) modifiers.push({ optionId: opt, quantity: 1 });
    }
    out.push({ menuItemId: it.saltMenuItemId, quantity: it.quantity, ...(modifiers.length ? { modifiers } : {}) });
  }
  return { out, problems };
}

module.exports = async (req, res) => {
  if (req.method === 'GET') return ok(res, { success: true, mode: MODE, message: 'Telico post-call middleman. POST Telico post-call webhooks here.' });
  if (req.method !== 'POST') return ok(res, { success: false, message: 'Use POST for telico-post-call.' });
  try {
    const body = await readBody(req);
    const parsed = parsePostCall(body);
    console.log('[post-call] mode=%s call=%s phone=%s items=%d unmatched=%j', MODE, parsed.callId, parsed.customerPhone, parsed.items.length, parsed.unmatched);

    if (parsed.callSuccessful === false) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'Call marked unsuccessful; no order placed.' });
    }
    if (!parsed.items.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'No order items found in post-call data.', unmatched: parsed.unmatched });
    }
    if (!parsed.customerPhone && parsed.orderType !== 'dine_in') {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'No customer phone in post-call data; cannot place a takeaway/delivery order.' });
    }

    const { out: saltItemsList, problems } = saltItems(parsed);
    if (problems.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: `Cannot map items: ${problems.join('; ')}`, problems });
    }
    // All-or-nothing: if any dish from the call could not be matched to
    // the Salt menu, place NOTHING. A partial order (e.g. only the naan
    // from "2 Paneer Tikka + 1 Butter Naan") would leave the customer
    // waiting for food the kitchen never saw.
    if (parsed.unmatched.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: `These dishes are not on the Salt menu: ${parsed.unmatched.join('; ')}. Add them to Salt first, or the order cannot be placed.`, unmatched: parsed.unmatched, parsed_items: parsed.items });
    }
    if (!saltItemsList.length) {
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'No mappable items.' });
    }

    const notesParts = [];
    if (parsed.notes) notesParts.push(parsed.notes);
    if (parsed.items.some(i => i.needsSpice && !i.spice)) notesParts.push('Spice defaulted to Medium (not stated in call).');
    if (parsed.unmatched.length) notesParts.push(`Unparsed from call: ${parsed.unmatched.join('; ')}`);

    const externalId = parsed.callId
      ? `telico-postcall-${String(parsed.callId).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64)}`
      : `telico-postcall-${Date.now()}-${String(parsed.customerPhone || 'dinein').replace(/\D/g, '').slice(-6)}`;
    const payload = {
      externalId, source: 'telico-post-call', orderType: parsed.orderType,
      customer: { name: parsed.customerName || parsed.customerPhone || 'Phone Order', phone: parsed.customerPhone },
      ...(notesParts.length ? { notes: notesParts.join('. ') } : {}),
      items: saltItemsList,
    };

    if (MODE !== 'live') {
      console.log('[post-call] LOG-ONLY, would place: %j', payload);
      return ok(res, { success: true, mode: MODE, placed: false, reason: 'Log-only mode: order parsed but not placed. Set POST_CALL_MODE=live to place orders.', would_place: payload });
    }

    const result = await salt('/orders', { method: 'POST', body: payload, idempotencyKey: externalId });
    const o = result.order || {};
    console.log('[post-call] PLACED Salt order %s total %s', o.id, o.total);
    return ok(res, {
      success: true, mode: MODE, placed: true, order_id: o.id, external_id: o.externalId,
      status: o.status, total: o.total, currency: o.currency,
      message: `Order placed. Salt order ${o.id}, total ${o.total} ${o.currency || ''}.`,
    });
  } catch (e) {
    console.log('[post-call] ERROR %s', e.message);
    return ok(res, { success: false, mode: MODE, placed: false, message: `Post-call middleman failed: ${e.message}` });
  }
};
