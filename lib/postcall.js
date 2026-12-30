// Parse a Telico post-call webhook payload into a Salt order.
//
// Background: Telico Custom Function Tools need the Power User role, so
// Monika cannot call place_order live during a call. But Telico has a
// built-in "Send post-call data to your own webhook" switch: after every
// call it POSTs the call's data (post-call fields + summary/transcript)
// to a URL we choose. This middleman reads the order out of that payload
// and places it into Salt POS after the caller hangs up.
//
// Telico's exact webhook payload shape is not documented in the API
// reference, so parsing is defensive: fields are collected from the top
// level and from common nested objects (data / call / post_call_data /
// fields), matched case-insensitively, and the dish list is parsed from
// free text ("2 Chicken Tikka Masala Medium, 1 Garlic Naan").
//
// Post-call fields configured on LLM 302 (IP Unblocker / Monika):
// Customer Name, Customer Phone, Requested Dish / Item,
// Special Requests / Notes, Pickup or Delivery — plus the built-ins
// Call Summary, Call Successful, User Sentiment, caller_name.
const MAP = require('./menu-map.json');

const FIELD_KEYS = {
  customerName: ['customer name', 'customer_name', 'caller_name', 'caller name'],
  customerAddress: ['delivery address', 'customer address', 'address'],
  customerPhone: ['customer phone', 'customer_phone', 'caller phone', 'phone', 'from_number', 'from', 'user_number', 'caller_number'],
  dishes: ['requested dish / item', 'requested dish', 'requested item', 'dish', 'dishes', 'items', 'order', 'requested dish/item'],
  notes: ['special requests / notes', 'special requests', 'notes', 'special instructions', 'allergies'],
  pickupDelivery: ['pickup or delivery', 'pickup/delivery', 'order type', 'order_type', 'pickup or delivery?'],
  summary: ['call summary', 'summary', 'transcript', 'transcript_text'],
  // NOTE: no bare 'id' here — a generic 'id' in the payload catches the
  // assistant/LLM id (e.g. 326), which would make every call share one
  // externalId and Salt would drop later orders as duplicates.
  callId: ['call_id', 'callid', 'call id'],
  successful: ['call successful', 'call_successful', 'successful', 'success'],
};

function normKey(k) { return String(k).toLowerCase().replace(/[^a-z0-9]/g, ''); }

// Flatten likely payload shapes into one {normalisedKey: value} map.
// First value wins; nested objects are searched one level deep.
function flatten(body) {
  const out = {};
  const scan = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      const nk = normKey(k);
      if (v !== null && v !== undefined && v !== '' && !(nk in out)) out[nk] = v;
      if (v && typeof v === 'object' && !Array.isArray(v)) scan(v);
    }
  };
  scan(body);
  // Also scan one level of common wrappers explicitly (scan already recurses,
  // but keep the intent readable for the next person).
  for (const wrap of ['data', 'call', 'post_call_data', 'postcalldata', 'fields', 'result']) {
    if (body && typeof body[wrap] === 'object') scan(body[wrap]);
  }
  return out;
}

function pick(flat, names) {
  for (const n of names) {
    const v = flat[normKey(n)];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function findMenuItem(text) {
  // Hindi (Devanagari) dish names: callers order in Hindi (Monika speaks
  // the Hindi names), and normName strips non-Latin characters, so a Hindi
  // name would never match the English menu. Check the raw text for a
  // Hindi alias first (exact substring match, longest wins).
  const raw = String(text || '');
  let hindiBest = null;
  for (const item of MAP.items) {
    const h = item.hindi;
    if (h && raw.includes(h) && (!hindiBest || h.length > hindiBest.len)) hindiBest = { item, len: h.length };
  }
  if (hindiBest) return hindiBest.item;
  const t = normName(text);
  if (!t) return null;
  // Longest canonical/alias match wins ("butter chicken" must not beat
  // "dilli wala butter chicken" when the full name is present).
  let best = null;
  for (const item of MAP.items) {
    const names = [item.canonical, ...(item.aliases || [])];
    for (const n of names) {
      const ln = normName(n);
      if (t.includes(ln) && (!best || ln.length > best.len)) best = { item, len: ln.length };
    }
  }
  if (best) return best.item;
  // No exact match: fall back to a tiny typo tolerance. Telico's
  // transcription spells dishes the way callers say them ("dal makhni"
  // for "dal makhani", "buter naan"), and one unmatched dish refuses
  // the whole order — so a 1–2 letter slip must still match. The
  // threshold is deliberately tight: a short phrase ("chicken biryani",
  // "paneer tikka") is many edits away from any full dish name and must
  // stay unmatched so Monika asks which one.
  return fuzzyFindMenuItem(t);
}

// Compare dish names the way callers say them: lowercased, accents
// stripped (jalapeño -> jalapeno), hyphens and punctuation treated as
// spaces, so "charcoal-smoked" and "charcoal smoked" are the same dish.
function normName(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/\u0300-\u036f/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

function fuzzyFindMenuItem(t) {
  let best = null; // {item, d}
  let tied = false;
  for (const item of MAP.items) {
    const names = [item.canonical, ...(item.aliases || [])];
    for (const n of names) {
      const ln = normName(n);
      const d = levenshtein(t, ln);
      if (d <= 2 && Math.abs(t.length - ln.length) <= 2) {
        if (!best || d < best.d) { best = { item, d }; tied = false; }
        else if (d === best.d && best.item !== item) { tied = true; }
      }
    }
  }
  if (!best || tied) return null;
  return best.item;
}

function spiceOf(text) {
  const t = String(text || '').toLowerCase();
  if (/\bspicy\b/.test(t) || /\bhot\b/.test(t)) return 'Spicy';
  if (/\bmild\b/.test(t)) return 'Mild';
  if (/\bmedium\b/.test(t) || /\bregular\b/.test(t) || /\bnormal\b/.test(t)) return 'Medium';
  return null;
}

// Order-meta words are not dishes. Telico's extracted dish field
// sometimes includes them as their own segment ("..., pickup"); they must
// not land in `unmatched` and refuse the whole order under the
// all-or-nothing rule. A segment is meta only when, after stripping
// numbers, it is exactly one of these phrases — a real dish name never
// is, so off-menu dishes still land in `unmatched` and still refuse.
const META_SEGMENTS = new Set(['pickup', 'pick up', 'delivery', 'deliver', 'takeaway', 'take away', 'takeout', 'take out', 'take-out', 'dine in', 'dine-in', 'dinein', 'total', 'confirmed', 'order', 'for pickup', 'for delivery']);
function isMetaSegment(seg) {
  const t = normName(seg).replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
  return t !== '' && META_SEGMENTS.has(t);
}

// "2 Chicken Tikka Masala Medium, 1 Garlic Naan" or
// "Chicken Tikka Masala x2, Garlic Naan" or one item per line.
// Telico's extracted field also writes "One Chicken Tikka Masala, Mild" —
// the spice word lands in its own comma segment, and the quantity as a
// word. Both are handled here.
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function parseDishes(text) {
  const items = [];
  const unmatched = [];
  if (!text) return { items, unmatched };
  const segments = String(text).split(/[,;\n]+|\s+and\s+/i).map(s => s.trim()).filter(Boolean);
  for (const seg of segments) {
    // Bare spice word in its own segment ("..., Mild"): it belongs to the
    // previous dish, not a dish of its own.
    const bareSpice = spiceOf(seg);
    if (bareSpice && !findMenuItem(seg) && items.length
      && items[items.length - 1].needsSpice && !items[items.length - 1].spice) {
      items[items.length - 1].spice = bareSpice;
      continue;
    }
    // Order-meta word in its own segment ("..., pickup"): not a dish,
    // skip it instead of letting it refuse the whole order.
    if (isMetaSegment(seg)) continue;
    let qty = 1;
    let rest = seg;
    const wm = seg.match(/^(one|two|three|four|five|six|seven|eight|nine|ten)\s+(.+)$/i);
    if (wm) {
      qty = NUMWORDS[wm[1].toLowerCase()];
      rest = wm[2];
    } else {
      let m = seg.match(/^(\d+)\s*x?\s+(.+)$/i) || seg.match(/^(.+?)\s*x\s*(\d+)$/i);
      if (m) {
        if (/^\d+$/.test(m[1])) { qty = parseInt(m[1], 10); rest = m[2]; }
        else { qty = parseInt(m[2], 10); rest = m[1]; }
      }
    }
    const found = findMenuItem(rest);
    if (!found) { unmatched.push(seg); continue; }
    const spice = spiceOf(rest);
    items.push({ name: found.canonical, quantity: Math.max(1, Math.min(99, qty)), spice, saltMenuItemId: found.saltMenuItemId, needsSpice: !!found.needsSpice });
  }
  return { items, unmatched };
}

// Phone numbers may only appear inside the summary/transcript text
// (LLM 302's extraction fields are only Call Summary, Call Successful,
// User Sentiment, caller_name — no phone/dish fields). Fall back to the
// first North-American number in the text.
function phoneFromText(text) {
  if (!text) return null;
  const m = String(text).match(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  return null;
}

// Normalise a phone to +1XXXXXXXXXX. Telico shows the caller as
// "+4378305930" (plus sign, no country code) in its call list.
function normPhone(p) {
  if (!p) return null;
  const d = String(p).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  if (d.length === 10) return `+1${d}`;
  return String(p);
}

function parsePostCall(body) {
  const flat = flatten(body || {});
  // A call id must look like one ("call_ed01f..."). A short or numeric
  // value (e.g. assistant id 326) is not a call id — ignore it so the
  // handler falls back to a unique timestamp externalId instead of
  // reusing one id for every call.
  const rawCallId = pick(flat, FIELD_KEYS.callId);
  const callId = rawCallId && /^call[_-]/i.test(String(rawCallId)) ? String(rawCallId) : null;
  const successfulRaw = pick(flat, FIELD_KEYS.successful);
  const successful = successfulRaw === null ? null
    : (successfulRaw === true || String(successfulRaw).toLowerCase() === 'true' || String(successfulRaw).toLowerCase() === 'yes');
  const customerName = pick(flat, FIELD_KEYS.customerName);
  const customerAddress = pick(flat, FIELD_KEYS.customerAddress);
  const dishesRaw = pick(flat, FIELD_KEYS.dishes);
  const notesRaw = pick(flat, FIELD_KEYS.notes);
  const pdRaw = pick(flat, FIELD_KEYS.pickupDelivery);
  const summaryRaw = pick(flat, FIELD_KEYS.summary);
  // The call context's from_number is the real caller. Telico's extracted
  // "Customer Phone" field is unreliable — on the Dec 29, 2026 test call it
  // captured Monika's own number (+16474770201) instead of the caller's
  // (+4378305930). Prefer from_number, and never accept the assistant's
  // own number (to_number) as the customer phone.
  const fromNumber = (body && body.call && body.call.from_number)
    || (body && body.data && body.data.call && body.data.call.from_number)
    || (body && body.from_number) || null;
  const toNumber = (body && body.call && body.call.to_number)
    || (body && body.data && body.data.call && body.data.call.to_number)
    || (body && body.to_number) || null;
  let customerPhone = fromNumber ? String(fromNumber) : pick(flat, FIELD_KEYS.customerPhone);
  if (customerPhone && toNumber
    && String(customerPhone).replace(/\D/g, '') === String(toNumber).replace(/\D/g, '')) {
    customerPhone = null;
  }
  if (!customerPhone) customerPhone = phoneFromText(summaryRaw) || phoneFromText(dishesRaw);

  // Dishes may live in the summary text instead of their own field.
  let dishesText = dishesRaw ? String(dishesRaw) : '';
  if (!dishesText && summaryRaw) dishesText = String(summaryRaw);
  const { items, unmatched } = parseDishes(dishesText);

  let orderType = 'takeaway';
  if (pdRaw) {
    const p = String(pdRaw).toLowerCase();
    if (p.includes('deliver')) orderType = 'delivery';
    else if (p.includes('dine') || p.includes('seated') || p.includes('table')) orderType = 'dine_in';
    else if (p.includes('pick') || p.includes('takeaway') || p.includes('take-out') || p.includes('takeout')) orderType = 'takeaway';
  }
  // No explicit pickup/delivery field? Infer it from the summary text.
  if (!pdRaw && summaryRaw) {
    const s = String(summaryRaw).toLowerCase();
    if (s.includes('deliver')) orderType = 'delivery';
    else if (s.includes('dine') || s.includes('seated') || s.includes('table')) orderType = 'dine_in';
    else if (s.includes('pick') || s.includes('takeaway') || s.includes('take-out') || s.includes('takeout')) orderType = 'takeaway';
  }

  return {
    callId: callId ? String(callId) : null,
    callSuccessful: successful,
    customerName: customerName ? String(customerName) : null,
    customerAddress: customerAddress ? String(customerAddress) : null,
    customerPhone: normPhone(customerPhone),
    orderType,
    items,
    unmatched,
    notes: notesRaw ? String(notesRaw) : null,
    summary: summaryRaw ? String(summaryRaw) : null,
    dishesText,
  };
}

module.exports = { parsePostCall, parseDishes, findMenuItem, flatten };
