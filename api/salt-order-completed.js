// Salt order.completed webhook -> instant thank-you SMS (seconds, not minutes).
// Salt POSTs {id, data:{order}, type:"order.completed", createdAt} with headers
// x-checkmate-event: order.completed and x-checkmate-signature: t=<ts>,v1=<hex>
// (Stripe-style HMAC-SHA256: v1 = HMAC(secret, "<ts>.<rawBody>")).
// Only COMPLETED phone orders (source telico-voice / telico-post-call) get a text.
// Sends via Telico SMS API from 6478123085, idempotency key review-<orderId>
// so a retried webhook never texts the same order twice.
// Env vars (Vercel): TELICO_SMS_TOKEN (required), SALT_WEBHOOK_SECRET (optional
// but recommended — when set, the signature is verified; when unset, the
// endpoint still processes webhooks that match the expected shape and logs a
// warning). Always returns 200 so Salt does not retry.
const crypto = require('crypto');

const REVIEW_URL = 'https://search.google.com/local/writereview?placeid=758372498835095';
const MESSAGE = `Thanks for ordering from Desi Bar & Grill! Enjoyed it? Please share your review on Google: ${REVIEW_URL}`;
const SOURCE_DID = '6478123085';
const TELICO_SMS_URL = 'https://sms.telico.cloud/api/send_sms';

function verifySignature(secret, rawBody, header) {
  if (!secret || !header) return false;
  const m = String(header).match(/t=(\d+),\s*v1=([0-9a-f]+)/i);
  if (!m) return false;
  const ts = m[1];
  const v1 = m[2].toLowerCase();
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'));
  } catch { return false; }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(200).json({ ok: true, mode: 'sms', message: 'Salt order.completed webhook. POST Salt webhooks here.' });
    return;
  }
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    if (!body || typeof body !== 'object') {
      console.log('[salt-webhook] invalid JSON body');
      return res.status(200).json({ ok: false, error: 'invalid JSON' });
    }

    // Signature: verify when SALT_WEBHOOK_SECRET is configured.
    const secret = process.env.SALT_WEBHOOK_SECRET;
    const sig = req.headers['x-checkmate-signature'];
    if (secret) {
      if (!verifySignature(secret, raw, sig)) {
        console.log('[salt-webhook] bad signature, rejecting');
        return res.status(200).json({ ok: false, error: 'bad signature' });
      }
    } else {
      console.log('[salt-webhook] WARNING: SALT_WEBHOOK_SECRET not set, skipping signature verification');
    }

    // Only order.completed events.
    if (body.type !== 'order.completed') {
      return res.status(200).json({ ok: true, ignored: 'not order.completed' });
    }
    const order = (body.data && body.data.order) || body.order || null;
    if (!order) return res.status(200).json({ ok: true, ignored: 'no order' });
    if (order.status !== 'COMPLETED') {
      return res.status(200).json({ ok: true, ignored: 'status ' + order.status });
    }
    const source = order.source;
    if (source !== 'telico-voice' && source !== 'telico-post-call') {
      return res.status(200).json({ ok: true, ignored: 'source ' + source });
    }
    const phone = order.customer && order.customer.phone;
    if (!phone) return res.status(200).json({ ok: true, ignored: 'no phone' });
    const orderId = order.id;

    const token = process.env.TELICO_SMS_TOKEN;
    if (!token) {
      console.log('[salt-webhook] TELICO_SMS_TOKEN not set, cannot send SMS for order', orderId);
      return res.status(200).json({ ok: false, error: 'TELICO_SMS_TOKEN not set' });
    }
    const dest = String(phone).replace(/\D/g, '');
    const idem = 'review-' + orderId;
    const smsRes = await fetch(TELICO_SMS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'Idempotency-Key': idem,
      },
      body: JSON.stringify({ source_did: SOURCE_DID, destination: dest, message: MESSAGE }),
    });
    const smsText = await smsRes.text();
    let smsJson = null;
    try { smsJson = JSON.parse(smsText); } catch { smsJson = { raw: smsText }; }
    console.log('[salt-webhook] SMS for order', orderId, 'to', dest, 'sms_status', smsRes.status, JSON.stringify(smsJson).slice(0, 300));
    return res.status(200).json({ ok: true, sent: true, order_id: orderId, sms_status: smsRes.status });
  } catch (e) {
    console.log('[salt-webhook] error:', e.message);
    return res.status(200).json({ ok: false, error: e.message });
  }
};
