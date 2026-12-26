# Embedded checkout: paying inside the shop's page

A shop can show the Anbarr Pay checkout inside its own page, so the buyer never leaves the shop and
never has to open the Anbarr Pay app. The frame is served from anbarrpay.com, so the phone number,
the code and the PIN the buyer types go to Anbarr Pay only. The shop's page and server never see them.

## Buyer's steps

1. Type the phone number or email of their Anbarr Pay account.
2. Type the 6-digit code Anbarr Pay sends. It goes by text to the number they typed when this
   deployment can send texts (`OTP_DELIVERY_WEBHOOK_URL` set), otherwise to the account's email.
3. See the shop, the amount and whether their balance covers it, then confirm with their PIN or a
   passkey. The payment settles through the same code as every other checkout, so DealGuard holds,
   releases and refunds work unchanged.

The frame never signs in to the account. It shows the buyer's first name and handle after the code,
says whether the balance is enough (never the balance itself) and keeps nothing on the device.

## For the shop

Create the checkout as usual with `POST /api/v1/checkout/sessions` and add `embedOrigin`, the origin
of the page that will show the frame:

```json
{ "amount": 120, "title": "Order 42", "escrow": true, "embedOrigin": "https://abumarketplace.shop" }
```

`embedOrigin` must be listed exactly in the API key's allowed origins. `*` is not enough. The answer
then carries `embedUrl` next to `checkoutUrl`. Show it in a frame:

```html
<iframe src="EMBED_URL" allow="publickey-credentials-get" title="Pay with Anbarr Pay"></iframe>
```

The frame posts messages to `embedOrigin` only:

| type | data |
| --- | --- |
| `anbarr:embed.ready` | none |
| `anbarr:embed.resize` | `{ height }` |
| `anbarr:payment.success` | `{ sessionId, reference, transactionId }` |
| `anbarr:payment.close` | none (buyer pressed Cancel) |

Check `event.origin` is Anbarr Pay's origin and `event.source` is the frame. Treat a success message
only as a hint to check the order on your own server: the signed `payment.succeeded` webhook (or a
`GET /api/v1/checkout/sessions/:id`) is what counts.

## Protections

- `GET /embed/checkout/:id` sets `Content-Security-Policy: frame-ancestors <embedOrigin>` per
  checkout, so no other site can frame it. A checkout created without `embedOrigin` cannot be framed
  at all on this path. In production the page also gets a strict script policy.
- Codes: at most 5 per checkout and 3 per phone or email in 15 minutes (counted in the database, so
  they hold across server instances), 5 wrong tries each, 10 minutes to use. Stored only as hashes.
- The answer to step 1 is the same whether or not the number or email has an account. A code is sent
  only when exactly one open account matches, and never to the shop's own account.
- The token from step 2 pays only this checkout, once, within 10 minutes, with at most 5 PIN or
  passkey tries. The account's own PIN lockout applies too.
- Per-device rate limits on each step.

## Not built (yet)

- "Remember this device" to skip the code next time. Shared phones are common, and browsers keep
  storage inside third-party frames separate per shop anyway. If added later it should skip only the
  code, never the PIN.
- The older `/?mode=gateway` page can still be framed by any site. It asks the buyer to sign in to
  their full account inside the frame. Once shops move to `embedUrl`, consider allowing it only as a
  full page.
