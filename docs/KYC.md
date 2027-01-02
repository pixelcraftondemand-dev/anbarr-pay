# ID checks (KYC)

Customers start on the standard tier (2,500 per transaction, 5,000 a day, 25,000 balance). To reach the
verified tier they send their ID details from the app, and the account moves up only when the check is
approved. There are three ways to run the check, chosen by environment variables. All of them are off
until you turn them on, so the live site keeps working as it does today.

| Mode | What the customer does | Who decides |
| --- | --- | --- |
| Typed details (default) | Types their ID number, name, date of birth and address | An admin, in the console |
| In-app photos | Also photographs the front and back of the ID and takes a selfie that follows on-screen prompts | An admin, looking at the photos |
| Didit | After the typed details, opens Didit, which scans the ID, checks liveness and matches the face | Didit, with an admin for anything unclear |

## In-app photos

Set `KYC_PHOTO_CAPTURE=true` and `KYC_MEDIA_KEY` (32 random bytes, base64: `openssl rand -base64 32`).

- The ID screen uses the back camera with a card-shaped guide and checks each shot for darkness, blur
  and glare before the customer can use it. If the camera is blocked it falls back to the phone's own
  camera app.
- The selfie uses the front camera. The server hands out a signed challenge: face the camera, then turn
  left and right in a random order, within 3 minutes. Each frame is uploaded with the challenge, and the
  check is refused unless all three frames arrived in that order.
- This is weaker than a provider's liveness check. The server proves the frames were taken live and in
  order, but it does not judge whether the face is real or matches the ID. The admin does that by eye:
  the console shows the ID next to the three selfies and the order the customer was asked to follow.
- Photos are JPEG only, up to 1.5 MB, with camera metadata (EXIF, including location) stripped. They are
  encrypted with AES-256-GCM before they reach the database and are only served to signed-in admins
  through the console, which logs every view. There are no public links.
- Photos taken but never sent are deleted after a day. Photos from a declined or replaced check are
  deleted 30 days after the decision. Photos from an approved check are kept as the verification
  record; set how long to keep them to match your AML retention duty.
- The Android app needs a new store build to use the camera inside the app (the manifest now asks for
  the camera permission). Until then the file fallback still works there. iOS already has the camera
  text.

## Didit

1. Make an account at didit.me and build a workflow with ID verification, passive liveness and face
   match. Sierra Leone national ID, passport, driving licence and voter card are supported.
2. In the console, add a webhook to `https://anbarrpay.com/api/webhooks/kyc/didit` and copy its secret.
3. Set `KYC_PROVIDER=didit`, `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID` and `DIDIT_WEBHOOK_SECRET`.
4. Optional: `KYC_AUTO_DECIDE=true` lets a clean result decide without an admin. A result counts as clean
   only when Didit approves and the ID number it read matches the one the customer typed, with no name
   or date of birth mismatch. Everything else stays in the console for an admin, with Didit's findings
   shown next to the check.

Only the customer's account id is sent to Didit when the session is made; Didit collects the ID and
selfie itself. Webhooks are checked with the `X-Signature-V2` HMAC and a 5 minute timestamp window, and
repeat events are ignored. Didit's list price is about $0.33 per full check, with $10 of free checks a
month on its free plan; check current prices before going live.

## Consent and data

The photo step asks the customer to agree before anything is sent, and explains that photos are only for
checking the ID, seen only by the people who check IDs, and deleted 30 days after an ID is not accepted.
Only the fields needed for the check are collected. Sierra Leone's data protection law was still a bill when
this was written; have the wording reviewed before launch.
