# Getting Anbarr Pay into the stores

Do these in order. Steps 1 and 2 take the longest, so start them first.

## 1. Register the company

Both stores want wallet apps to come from a registered company. Register the business in Freetown
with the Corporate Affairs Commission or the Office of the Administrator and Registrar General;
they will tell you which fits. Then ask the Bank of Sierra Leone which licence a wallet like this
needs, or whether you can work under a licensed partner. The stores can ask for that paper.

Keep the exact company name and address. They must be written the same way everywhere below.

## 2. Get a D-U-N-S number (free)

Go to https://www.dnb.com, search for "Get a D-U-N-S Number", and apply with the company name and
address. It can take up to 30 days. Do not pay a middleman.

## 3. Finish these on the website

- [ ] Support email and phone on the Help page (they are empty now).
- [ ] The registered company name on the Terms and Privacy pages.
- [x] A way to delete an account, inside the app (your account > Delete account) and on a web
      page: https://anbarrpay.com/delete-account.
- [ ] Ask a lawyer to confirm how long payment records must be kept after an account is deleted.
      The pages say 5 years; the number is `RECORDS_KEPT_YEARS` in `src/config/company.ts`.

## 4. Open a Google Play account ($25, once)

1. Go to https://play.google.com/console/signup and sign in with the company's Google account.
2. Choose **An organization**, not Yourself.
3. Enter the D-U-N-S number, company name and address.
4. Pay the $25 and send the papers Google asks for.

## 5. Put the app in Play Console

1. **Create app**: name Anbarr Pay, App, Free.
2. **Test and release > Testing > Internal testing > Create new release**. Upload `app-release.aab`.
3. Add your own email as a tester and install the app from the link Google gives you.
4. **App integrity > App signing**: copy the SHA-256 fingerprint and give it to Claude to add to
   the website. Fingerprint unlock works in the Play version only after this.
5. **Grow users > Store presence > Main store listing**: paste from `LISTING.md`.
6. **App content**: fill in every form.
   - Privacy policy: https://anbarrpay.com/privacy
   - App access: give Google a test wallet to sign in with. Make one just for them.
   - Ads: no.
   - Financial features: choose mobile payments and digital wallets, money transfer.
   - Data safety: match the Privacy page (name, phone, email, ID details, payment history).
   - Account deletion: https://anbarrpay.com/delete-account (payment records are kept for 5 years).
7. **Production > Create new release**, choose only Sierra Leone as the country, send for review.

## 6. iPhone, after Android

1. Join at https://developer.apple.com/programs/enroll as an organization ($99 a year, uses the
   same D-U-N-S number).
2. Use a Mac, or a cloud Mac service such as Codemagic, with the steps in `../README.md`.
3. Test on a real iPhone, then send it for review in App Store Connect.

Google Play's own menus move around. If a name here does not match, use the search box at the top
of Play Console.
