// Salt POS Partner API client. Docs: https://salt-pos.com/api/v1/docs
// OpenAPI: https://salt-pos.com/api/v1/openapi.json (v1.0.0)
// Auth: Authorization: Bearer <key> (Salt also accepts x-api-key; Bearer is used here).
// Money is in the store currency, as decimals. Totals are computed server-side
// from the catalog when `totals` is omitted from POST /orders — this bridge
// omits totals on purpose, so Salt prices win over prompt prices.
const BASE = 'https://salt-pos.com/api/v1';

function saltKey() {
  const k = process.env.SALT_API_KEY;
  if (!k) throw new Error('SALT_API_KEY is not set');
  return k;
}

async function salt(path, { method = 'GET', body, idempotencyKey } = {}) {
  const headers = { Authorization: `Bearer ${saltKey()}`, 'Content-Type': 'application/json' };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) {
    const msg = json && json.error ? `${json.error.code || res.status}: ${json.error.message || ''}` : `Salt ${res.status}: ${text.slice(0, 300)}`;
    const err = new Error(msg);
    err.status = res.status; err.body = json;
    throw err;
  }
  return json;
}

// Telico Custom Function Tools require HTTP 200 with a JSON body, even for
// a business failure — otherwise the assistant gets no usable result.
// So handlers return {success:false, message} with 200, never a 500.
function ok(res, obj) { res.status(200).json(obj); }
function fail(res, message, extra = {}) { res.status(200).json({ success: false, message, ...extra }); }

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

// Telico sends either Arguments only, or Arguments + Telico call context.
// Normalise all of them: the actual arguments may be at top level, under
// `arguments`, under `args`, or under `tool.arguments` (the versioned
// Telico schema: {schema_version, tool:{name, arguments}, call:{...}}).
function telicoArgs(body) {
  if (!body || typeof body !== 'object') return {};
  if (body.tool && body.tool.arguments && typeof body.tool.arguments === 'object') return body.tool.arguments;
  if (body.arguments && typeof body.arguments === 'object') return body.arguments;
  if (body.args && typeof body.args === 'object') return body.args;
  return body;
}

module.exports = { BASE, salt, ok, fail, readBody, telicoArgs, saltKey };
