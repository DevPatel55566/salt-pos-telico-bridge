# Salt POS ↔ Telico bridge — Desi Bar & Grill Brampton (Monika)

Telico's Custom Function Tools call **this bridge** (public HTTPS). The bridge
calls Salt POS. The Salt API key lives only in Vercel env vars — never in Telico.

Salt docs used: https://salt-pos.com/api/v1/docs — Partner API v1.0.0.
Base: `https://salt-pos.com/api/v1`. Auth: `Authorization: Bearer <key>`
(Salt also accepts `x-api-key`). Money in store currency, decimals.
Salt computes order totals server-side when `totals` is omitted — this bridge
omits them, so Salt prices win.

## What is built

| Telico tool (Monika prompt) | Bridge endpoint | Salt call |
|---|---|---|
| `place_order` | `POST /api/place-order` | `POST /orders` (201, PENDING; idempotent via `Idempotency-Key` + `externalId`) |
| `get_previous_order` | `POST /api/get-previous-order` | `GET /orders?limit=200`, filter by customer phone, newest first; or `GET /orders/{id}` |
| `get_recent_orders` | `POST /api/get-recent-orders` | same list + filter, up to 3 |
| `update_order` | `POST /api/update-order` | `PATCH /orders/{id}` (status only) or `POST /orders/{id}/cancel` |
| (mapping helper) | `GET /api/menu?storeId=` | `GET /stores/{storeId}/menu` |

Telico GET tools carry no body and only fixed query params, so the lookup
tools are POSTs to this bridge — that is deliberate, not a mistake.

## Post-call middleman (no Power User needed)

Telico's Custom Function Tools need the Power User role, but Telico also
has a built-in **"Send post-call data to your own webhook"** switch: after
every call it POSTs the call's data to a URL we choose. This endpoint is
that middleman:

| Step | What happens |
|---|---|
| Caller dials +1 647-601-0200, Monika takes the order by voice | No tools needed — she already collects name, phone, dishes, spice, pickup/delivery, and Telico saves them as post-call fields + summary |
| Caller hangs up | Telico POSTs the post-call data to `POST /api/telico-post-call` |
| Middleman parses the order | `lib/postcall.js` reads the structured fields (Customer Name/Phone, Requested Dish / Item, Pickup or Delivery) or the free-text summary, matches dishes against the 20-item menu (aliases included: "Butter Chicken", "Mango Lassi"), spice Mild/Medium/Spicy ("regular"/"normal" = Medium) |
| Salt order placed | `POST /orders`, idempotent via `externalId` + `Idempotency-Key` from the Telico call_id, so a retried webhook cannot double-order |

**Safety — log-only by default.** `POST_CALL_MODE` env var: unset (or `log`)
means parse + log what WOULD be ordered, place nothing. Set
`POST_CALL_MODE=live` in Vercel only after the parsed orders in the
function logs have been checked against real calls. The endpoint always
answers HTTP 200. Calls with no items, no phone (non-dine-in), or marked
unsuccessful place nothing. Spice missing on a curry defaults to Medium
and is noted on the order.

**Wiring it up (in Telico):** on LLM 302, turn on "Send post-call data to
your own webhook" and set the URL to
`https://salt-pos-telico-bridge.vercel.app/api/telico-post-call`.
Telico's exact webhook payload shape is undocumented, so the parser is
defensive — it searches top-level and nested (`data` / `call` /
`post_call_data` / `fields`) objects and matches field names
case-insensitively.

## Verified Salt limitations (from the docs, Dec 24, 2026)

1. **No item changes on an existing order.** `PATCH /orders/{id}` changes
   status only. There is no endpoint to add/remove/replace an item or change
   a quantity. `update-order.js` returns a clear failure for item changes so
   Monika transfers to staff instead of claiming an update happened.
2. **No payments endpoint.** Salt records totals / an optional prepaid
   `totals` object; it does not charge or refund. Monika never takes payment.
3. **No customers endpoint.** Customer is only `{name, phone}` inside an order.
   Previous-order lookup is list + phone filter (above).
4. **Menu is read-only except availability.** No create/edit/delete of items.
   `lib/menu-map.json` must be filled from Salt's menu — see below.
5. **One API key = one merchant/store.** `GET /stores` returns a single store.

## Setup

1. Deploy this folder to Vercel (no dependencies, Node 18+).
2. In Vercel, set env vars: `SALT_API_KEY` (required), `SALT_STORE_ID`
   (Brampton store id, required for `/api/menu`).
3. Fill `lib/menu-map.json`: call `GET /api/menu?storeId=<id>`, then
   `GET /stores/<id>/menu/items/<itemId>` for each item, and fill
   `saltMenuItemId` for all 20 Monika items plus the spice modifier
   `optionId` for Mild / Medium / Spicy on the 6 curries
   (Chicken Tikka Masala, Dilli Wala Butter Chicken, Malai Kofta,
   Kadhai Paneer, Paneer Butter Masala, Lehsuni Dal Tadka).
   Until an item's id is filled, `place-order` refuses it with a named
   error instead of sending a bad order to Salt.
4. In va.telico.cloud, LLM 302 (IP Unblocker / Monika), add a Custom
   Function Tool per tool. Telico says custom functions need the Power
   User role — the account checked Dec 24, 2026 showed no Add Custom
   Function control, so this step needs a Power User account or Telico.
   - Name: `place_order` (exact tool name in the prompt), Description:
     trigger instruction, e.g. "Call only after complete readback and
     clear confirmation of a new pickup/delivery/dine-in order."
   - URL: `https://<your-vercel-domain>/api/place-order`, Method: POST,
     Headers: none (the Salt key is server-side in the bridge),
     Payload mode: Arguments + Telico call context (so `user_number`,
     `name`, `summary` are available), Request Body Parameters: the
     fields in `api/place-order.js` (`customer_name`, `customer_phone`,
     `order_type`, `table_number`, `delivery_address`, `items`,
     `allergies`, `special_instructions`), timeout default 120s.
   - Repeat for `get_previous_order`, `get_recent_orders`, `update_order`
     with their bridge URLs. `send_menu` / `send_reservation` are already
     covered by Telico's built-in static SMS tools on this LLM — do not
     rebuild them as custom functions.
   - Store Fields as Variables: map `order_id`, `status`, `total` from
     the bridge response for reuse in the prompt.
5. Test (no live call): call each bridge endpoint with curl and a test
   payload first; only then test via the assistant. A bridge failure
   always returns HTTP 200 `{success:false, message}` so Telico hands a
   usable result back to Monika instead of a blank tool error.

## Files

- `lib/salt.js` — Salt client + Telico response helpers
- `lib/menu-map.json` — 20 Monika menu items, prices, aliases, spice flags
- `api/place-order.js`, `api/get-previous-order.js`,
  `api/get-recent-orders.js`, `api/update-order.js`, `api/menu.js`
- `test/test.js` — offline checks (no Salt key needed): menu completeness,
  item lookup, and that place-order refuses an unmapped menu cleanly
