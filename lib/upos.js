// Universal POS Online Ordering API — order builder + client.
// Docs: APIuniversalPOS v4.02 (~/workspace/user/files/APIuniversalPOS__2.pdf)
// Menu:  GET  https://universalpos.net/getmenus.asp
//         header EXTERNAL_INTEGRATION_MERCHANT_UUID: <MerchantID>
// Orders: POST https://universalpos.net/putorders.asp
//         JSON body contains external_integration_merchant_uuid and
//         external_location_id (the store serial number), event_type
//         "orders.new", and the order object. Prices are in cents.
//         Spice is a sub-item with the modifier's external_pos_id.
//
// The Merchant UUID is assigned by UniversalPOS and must be active for
// online ordering; until the menu download (getmenus.asp) works, the
// UPOS menu map is empty and every order is refused with a clear reason
// instead of being lost. Nothing here silently drops an order.
const BASE = 'https://universalpos.net';
const TAX_RATE = 0.13; // Ontario HST
const DELIVERY_FEE_CENTS = 399; // Desi Bar & Grill delivery fee, $3.99

function uposUuid() {
  const u = process.env.UPOS_MERCHANT_UUID;
  if (!u) throw new Error('UPOS_MERCHANT_UUID is not set');
  return u;
}

function uposLocationId() {
  const l = process.env.UPOS_LOCATION_ID;
  if (!l) throw new Error('UPOS_LOCATION_ID is not set');
  return l;
}

async function uposPostOrder(body) {
  const res = await fetch(`${BASE}/putorders.asp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`Universal POS ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status; err.body = json;
    throw err;
  }
  return json;
}

// Build the UPOS order JSON for a parsed Telico post-call order.
// uposMap: { items: [{ canonical, external_pos_id, price_cents,
//   spiceModifierOptions: { Mild, Medium, Spicy } (external_pos_ids) }] }
// opts: { uuid, locationId } — both required to build a postable order.
// Returns { orderBody } or { problems: [...] } when it cannot be built.
function buildUposOrder(parsed, uposMap, opts = {}) {
  const problems = [];
  if (!opts.uuid) problems.push('UPOS_MERCHANT_UUID is not set');
  if (!opts.locationId) problems.push('UPOS_LOCATION_ID is not set');

  const items = [];
  let subtotal = 0;
  for (const it of parsed.items) {
    const entry = (uposMap.items || []).find(i => i.canonical === it.name);
    if (!entry) { problems.push(`${it.name}: not in the Universal POS menu map`); continue; }
    if (entry.price_cents === undefined || entry.price_cents === null) {
      problems.push(`${it.name}: no price in the Universal POS menu map`); continue;
    }
    let spice = it.spice;
    if (it.needsSpice && !spice) spice = 'Medium'; // same default as the Salt bridge
    const subitems = [];
    if (spice) {
      const modId = entry.spiceModifierOptions && entry.spiceModifierOptions[spice];
      if (!modId) { problems.push(`${it.name}: no ${spice} modifier in the Universal POS menu map`); continue; }
      subitems.push({ name: spice, count: 1, external_pos_id: modId });
    }
    items.push({
      name: it.name, price: entry.price_cents, instructions: '', label_with: '',
      count: it.quantity, ...(subitems.length ? { subitems } : {}),
      external_pos_id: entry.external_pos_id,
    });
    subtotal += entry.price_cents * it.quantity;
  }
  if (problems.length) return { problems };

  const isDelivery = parsed.orderType === 'delivery';
  const tax = Math.round(subtotal * TAX_RATE);
  const deliveryFee = isDelivery ? DELIVERY_FEE_CENTS : 0;
  const total = subtotal + tax + deliveryFee;

  const now = new Date();
  const fulfill = new Date(now.getTime() + 20 * 60 * 1000);
  const local = (d) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(d).replace(/, /, 'T').replace(/\//g, '-');
  const codeBase = String(parsed.callId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const code = (codeBase.slice(0, 5) || Date.now().toString(36).toUpperCase()).padEnd(5, 'X').slice(0, 5);

  const customer = { name: parsed.customerName || parsed.customerPhone || 'Phone Order', phone: parsed.customerPhone || '' };
  if (parsed.customerAddress) customer.address = parsed.customerAddress;

  const orderBody = {
    event_type: 'orders.new',
    order: {
      id: Date.now(),
      code,
      date: now.toISOString(),
      fulfillment_time: fulfill.toISOString(),
      local_fulfillment_time: local(fulfill),
      order_status: 'IN_PROGRESS',
      platform: 'TELICO',
      merchant: 'Desi Bar & Grill',
      service_type: isDelivery ? 'ASAP DELIVERY' : 'ASAP PICKUP',
      charges: { subtotal, discount: 0, tip: 0, tax, delivery_fee: deliveryFee, service_fee: 0, total },
      ...(parsed.notes ? { special_instructions: parsed.notes } : {}),
      items,
      customer,
    },
    external_location_id: opts.locationId,
    external_integration_merchant_uuid: opts.uuid,
  };
  return { orderBody };
}

module.exports = { BASE, TAX_RATE, DELIVERY_FEE_CENTS, uposUuid, uposLocationId, uposPostOrder, buildUposOrder };
