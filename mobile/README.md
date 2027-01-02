# Anbarr Pay phone app

Android and iPhone apps (`com.anbarrpay.app`) around the live site, built with Capacitor. The
screens come from https://anbarrpay.com, so a website update reaches the app without a new store
version. A new store version is only needed when something in this folder changes.

| What | How it works in the app |
| --- | --- |
| Pay / Dial now | Android opens the dialler with the code filled in. iPhones do not open codes with `*` or `#`, so the button copies the code instead. |
| Other websites, WhatsApp | Open in their own app or the browser. |
| Back button (Android) | Closes what is open, then returns to Accounts, then leaves the app running. See `src/lib/nativeApp.ts`. |
| Fingerprint and Face ID | The website's own passkeys. Needs the site to name the app: `public/.well-known/assetlinks.json` (Android), `apple-app-site-association` (iPhone, below). Until then people use their PIN. |
| anbarrpay.com links | Open in the app, using the same two files. |
| Google sign-in | The site shows no Google button today. Google blocks its sign-in page inside apps like this one, so if the button returns, hide it when `isNativeApp()` is true, or use a native Google sign-in plugin. |
| Status bar and phone buttons (Android) | The wallet sits between the phone's status bar (clock, battery) and its Back, Home and Recent apps buttons, never under them. The strip behind the clock is a deeper teal than the header, and a thin line marks where the wallet ends above the buttons; that strip follows the wallet's light or dark look. See `keepPageClearOfSystemBars` in `MainActivity.java`. |
| No internet | `www/offline.html`, with a Try again button. |

## Build for Android

Needs JDK 21, Node 24 and the Android SDK (`C:\Users\<you>\Android\Sdk`, named in
`android/local.properties`).

```powershell
cd mobile
npm ci
npx cap sync android
cd android
.\gradlew.bat assembleDebug    # test app: app\build\outputs\apk\debug\app-debug.apk
.\gradlew.bat bundleRelease    # for Google Play: app\build\outputs\bundle\release\app-release.aab
```

Before each new upload to Google Play, raise `versionCode` by 1 in `android/app/build.gradle`.

### The signing key

Run this once. It makes the key in `C:\Users\<you>\AnbarrPay-signing`, outside the project, and
adds the key's public fingerprint to `public/.well-known/assetlinks.json`.

```powershell
powershell -ExecutionPolicy Bypass -File mobile\scripts\make-signing-key.ps1
```

**Back up that whole folder in two places.** Never put it in the project, an email or a chat.
Google Play re-signs the app with a second key of its own. After the first upload, copy its
SHA-256 from Play Console > Test and release > App integrity > App signing, and add it to
`sha256_cert_fingerprints` in `assetlinks.json` and to `APP_CERTIFICATES` in
`server/passkeyOrigin.ts` (a test checks the two match). Without both, fingerprint unlock and links
do not work in the version people download from Google Play.

## Build for iPhone

Needs a Mac with Xcode (or a cloud Mac such as Codemagic) and an Apple Developer membership. This
project was prepared on Windows and **has never been built or run on an iPhone**.

1. `cd mobile`, `npm ci`, `npx cap sync ios`, `npx cap open ios`.
2. In Xcode: App > Signing & Capabilities > choose the company team.
3. Serve `public/.well-known/apple-app-site-association` (no file ending) as `application/json`,
   with the 10-character Team ID in place of `TEAMID`. Add the header in `vercel.json`.

```json
{
  "applinks": { "details": [{ "appIDs": ["TEAMID.com.anbarrpay.app"], "components": [{ "/": "/*" }] }] },
  "webcredentials": { "apps": ["TEAMID.com.anbarrpay.app"] }
}
```

4. Try on a real iPhone: sign in, Face ID, Add Money, a fundraiser link, the photo picker.
5. Product > Archive > Distribute App.

Apple can turn down apps it sees as only a website (guideline 4.2). Push notifications would make
the iPhone app stronger before it is sent in.
