// CAPTURE-ONLY endpoint for Salt order.completed webhooks.
// Purpose: learn the exact webhook payload + signature headers Salt sends,
// before wiring up the real thank-you SMS sender.
// It NEVER sends an SMS. It logs the full request (headers + raw body) to
// Vercel logs and returns 200 so Salt does not retry.
// After the format is confirmed from the logs, this file is replaced by the
// real sender (verify HMAC signature, send review SMS via Telico SMS API).
module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(200).json({ ok: true, mode: 'capture', message: 'Salt order.completed webhook capture endpoint. POST Salt webhooks here.' });
    return;
  }
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { _unparsed: raw }; }
    console.log('[salt-webhook-capture] headers:', JSON.stringify(req.headers));
    console.log('[salt-webhook-capture] rawBody:', raw.slice(0, 5000));
    console.log('[salt-webhook-capture] parsed:', JSON.stringify(body).slice(0, 5000));
    res.status(200).json({ ok: true, mode: 'capture', received: true });
  } catch (e) {
    console.log('[salt-webhook-capture] error:', e.message);
    res.status(200).json({ ok: true, mode: 'capture', error: e.message });
  }
};
