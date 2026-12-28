# One-time codes on WhatsApp

Anbarr Pay can send its 6-digit codes as WhatsApp messages from its own business number, through
Meta's WhatsApp Cloud API. It is off until the settings below are added in Vercel.

## What goes by WhatsApp

| Code | Typed by the customer | With WhatsApp on |
| --- | --- | --- |
| Forgot password, by phone | a phone number | WhatsApp. If WhatsApp refuses, the screen asks for the email address instead (no fallback, so a stranger cannot learn whether the number has an account). |
| Forgot PIN on the lock screen | picks "WhatsApp code" | WhatsApp to the account's phone. If WhatsApp refuses, the code goes to the account's email and the screen says so. |
| Pay inside a shop (embedded checkout) | a phone number | WhatsApp. If WhatsApp refuses, the code goes to the account's email; the page tells the buyer to look in their email if nothing comes on WhatsApp. |
| Anything typed as an email | an email | Email, as before. |

Codes are unchanged otherwise: 6 digits, kept only as a salted hash, 10 minutes, 5 wrong tries.

## Limits in the code

- At most `WHATSAPP_CODES_PER_NUMBER_HOUR` (default 5) code messages per number per hour, on top of
  the per-IP limits on the code routes. The count lives in each server instance, so on Vercel it is
  a brake, not an exact quota.
- Meta accepting a message is not the same as the phone getting it. A number that is not on WhatsApp
  is only reported later, in a status webhook, which this change does not handle yet. The screens
  above tell the customer to use email if nothing arrives.

## Settings

| Variable | Value |
| --- | --- |
| `WHATSAPP_CODES` | `on` (anything else keeps WhatsApp off) |
| `WHATSAPP_TOKEN` | permanent system user token with `whatsapp_business_messaging` |
| `WHATSAPP_PHONE_NUMBER_ID` | Phone number ID of the Anbarr Pay number |
| `WHATSAPP_CODE_TEMPLATE` | approved authentication template name, for example `anbarr_pay_code` |
| `WHATSAPP_TEMPLATE_LANGUAGE` | the template's language code, `en` by default |
| `WHATSAPP_API_VERSION` | Graph API version, `v26.0` by default |
| `WHATSAPP_CODES_PER_NUMBER_HOUR` | optional, default 5 |

The same names (`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_LANGUAGE`,
`WHATSAPP_API_VERSION`) are used by ABU Marketplace for its own number.

## The template

Create it in WhatsApp Manager > Message templates > Create template > Authentication:

- Name: `anbarr_pay_code`, language English.
- Code delivery: Copy code, button text "Copy code".
- Add the security recommendation, and the expiry footer with 10 minutes.

Meta writes the text itself: "123456 is your verification code. For your security, do not share
this code." and "This code expires in 10 minutes." Links, pictures and emojis are not allowed.
