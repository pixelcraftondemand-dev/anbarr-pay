# Merchant payouts

A merchant that is turned on for payouts can send money from its own Anbarr Pay balance to
someone else: either to another Anbarr Pay wallet, or to an Orange Money or Afrimoney number.
ABU Marketplace uses this to pay its sellers when they withdraw their earnings.

All calls use the merchant's secret key: `Authorization: Bearer sk_anbarr_...`.

## Turning it on

Payouts are off for every merchant until its account is named in `MERCHANT_PAYOUTS_ALLOWED`
(a comma-separated list of account ids, emails or handles). Other settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MERCHANT_PAYOUTS_ALLOWED` | empty | Merchants allowed to pay out |
| `MERCHANT_PAYOUT_MAX_SLE` | 50000 | Largest single payout, in SLE |
| `MERCHANT_PAYOUT_DAILY_MAX_SLE` | 500000 | Most a merchant can pay out in 24 hours, fees included |
| `MONIME_ALLOWED_USERS` | existing | Mobile money payouts also need the merchant's email here until `MONIME_OPEN_TO_ALL=true` |

The merchant's KYC tier limits still apply on top of these. A merchant on the standard tier can
send at most SLE 2,500 per payout and SLE 5,000 per day, so a marketplace account should be
verified.

The `merchant_payouts` table is created when the app starts (`server/migrations.ts`), the same way
as the other mobile money tables. `supabase/migrations/20261225000000_merchant_payouts.sql` holds
the same SQL for anyone who prefers to run it by hand.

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

For a wallet, use `{ "type": "anbarr_wallet", "account": "+23277123456" }`. The account can be the
wallet's phone number, email or `@handle`.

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
| 404 | No wallet matches the account, or the payout is not yours |
| 409 | Key reused for a different payout, reference already paid, or the recipient's wallet cannot take the amount |
