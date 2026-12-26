# Merchant payouts

A merchant that is turned on for payouts can send money from its own Anbarr Pay balance to
someone else: either to another Anbarr Pay wallet, or to an Orange Money or Afrimoney number.
ABU Marketplace uses this to pay its sellers when they withdraw their earnings.

All calls use the merchant's secret key: `Authorization: Bearer sk_anbarr_...`.

## Turning it on

Payouts are off for every merchant until an admin turns them on. In the admin console, open
Payments, then Merchant payouts, type the merchant's @handle, email or account id and press
Allow payouts. Remove takes the merchant off again. Both are written to the console's log, and
the list is kept in the `payout_merchants` table, created when the app starts.

Merchants can also be named in `MERCHANT_PAYOUTS_ALLOWED` (a comma-separated list of account
ids, emails or handles). The console shows those too, but they can only be changed in Vercel.
A merchant on either list may pay out. Other settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MERCHANT_PAYOUTS_ALLOWED` | empty | Merchants allowed to pay out, besides those added in the console |
| `MERCHANT_PAYOUT_MAX_SLE` | 50000 | Largest single payout, in SLE |
| `MERCHANT_PAYOUT_DAILY_MAX_SLE` | 500000 | Most a merchant can pay out in 24 hours, fees included |
| `MONIME_ALLOWED_USERS` | existing | Mobile money payouts also need the merchant's email here until `MONIME_OPEN_TO_ALL=true` |

The merchant's KYC tier limits still apply on top of these. A merchant on the standard tier can
send at most SLE 2,500 per payout and SLE 5,000 per day, so a marketplace account should be
verified.

The `merchant_payouts` and `merchant_wallet_links` tables are created when the app starts
(`server/migrations.ts`), the same way as the other mobile money tables.
`supabase/migrations/20261225000000_merchant_payouts.sql` holds the same SQL for anyone who
prefers to run it by hand.

## Link a wallet first

Before paying someone's Anbarr Pay wallet, ask them to confirm which account is theirs. A phone
number alone is not enough: numbers get passed on, and more than one account can hold the same
number in different spellings.

`POST /api/v1/wallet-links` with `{ "account": "077 123456", "reference": "abu-seller-42" }`. The
account can be a phone number, email or `@handle`. If exactly one open account matches, the request
appears in that account's Anbarr Pay app, where its holder approves it with their PIN or declines
it. The answer is always 201 with a pending link, whether one account matched, several did or none
did, so the endpoint cannot be used to find out who has an account. When several accounts share a
phone number, nobody is asked and the link expires.

```json
{
  "walletLink": {
    "id": "WL-...",
    "object": "wallet_link",
    "status": "pending",
    "reference": "abu-seller-42",
    "account": null,
    "createdAt": "...",
    "expiresAt": "...",
    "decidedAt": null
  }
}
```

A request stays open for 30 minutes. Poll `GET /api/v1/wallet-links/:id` until `status` is
`approved`, `declined` or `expired`. Once approved, `account` shows the wallet's `@handle` and name,
so the shop can show the seller which wallet it will pay. Keep the link id with the seller's
record and pay through it. `DELETE /api/v1/wallet-links/:id` revokes a link, after which it pays
nobody. Only merchants turned on for payouts can ask for links, and a link is visible and usable
only by the merchant that asked for it.

## Create a payout

`POST /api/v1/payouts` with an `Idempotency-Key` header. Sending the same key again returns the
same payout (HTTP 200) and moves no money. Reusing the key for a different payout returns 409.

```json
{
  "amount": 250,
  "destination": { "type": "mobile_money", "phone": "+23276123456" },
  "feeBearer": "merchant",
  "reference": "abu-withdrawal-8f2c",
  "description": "ABU Marketplace earnings",
  "recipientName": "Aminata K.",
  "metadata": { "withdrawal_id": "8f2c" }
}
```

For a wallet, use `{ "type": "anbarr_wallet", "linkId": "WL-..." }` with an approved wallet link.
The payout goes to the account that approved the link and to no other. A link that is pending,
declined, expired or revoked pays nothing (409).

`{ "type": "anbarr_wallet", "account": "@handle" }` also works with an email or `@handle`. A phone
number works there only when exactly one account has it; otherwise the payout is refused with 404
and nobody is paid. Use a link for anyone you pay more than once.

`reference` is optional but recommended. While a payout with that reference is pending, processing
or completed, another payout with the same reference is refused with 409, even under a new key.
After a payout fails, the reference can be used again.

### Fees

- Anbarr Pay wallet: free, and completed at once.
- Mobile money: the usual 1% cash-out fee. With `feeBearer: "merchant"` (the default) the phone
  gets the full amount and the merchant pays amount plus 1%. With `feeBearer: "recipient"` the
  merchant pays the amount and the phone gets the amount less 1%.

`GET /api/v1/payouts/quote?amount=250&destination=mobile_money&feeBearer=recipient` shows the
amount, fee and debit before paying.

### Statuses

`pending` (recorded, not yet handed to the network), `processing` (with the network), `completed`,
`failed`. A failed mobile money payout gives the merchant back the amount and the fee.

## Look up payouts

- `GET /api/v1/payouts/:id`
- `GET /api/v1/payouts?reference=...&status=...&limit=50&offset=0`

A merchant only ever sees its own payouts.

## Webhooks

`payout.completed` and `payout.failed` are sent once per payout, signed like the other webhook
events. Endpoints created from now on subscribe to them by default. An older endpoint whose URL is
the API key's own webhook URL receives them too, so a shop does not need to change its settings.

```json
{
  "type": "payout.failed",
  "data": {
    "id": "PAYOUT-...",
    "status": "failed",
    "amount": 99,
    "fee": 1,
    "debit": 100,
    "reference": "abu-withdrawal-8f2c",
    "failureReason": "provider_account_blocked",
    "destination": { "type": "mobile_money", "network": "orange", "phone": "+23276•••456" }
  }
}
```

## Errors

| Status | When |
| --- | --- |
| 400 | Bad body, unsupported number, amount over the per-payout limit, paying yourself |
| 402 | Merchant balance too low |
| 403 | Payouts not turned on, over the daily limit, over a KYC limit, or mobile money not open to this merchant |
| 404 | No single wallet matches the account, the wallet link or payout is not yours |
| 409 | Key reused for a different payout, reference already paid, the wallet link is not approved, or the recipient's wallet cannot take the amount |
| 410 | The linked account was closed |
