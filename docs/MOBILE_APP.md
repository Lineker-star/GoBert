# GoBert mobile app

One code base: the web app in `apps/web`. The phone apps are thin shells around it, so a
website deployment updates every platform at once.

| Platform | Shell | Status |
|---|---|---|
| Android (APK from gobert.online, or Play Store) | `mobile/android`: Trusted Web Activity, app id `online.gobert.app` | Version 1.0.0 published at `/downloads/gobert.apk` |
| iPhone / iPad | Add to Home Screen today; a Capacitor shell for the App Store | Not started |

## How the Android app works

- It opens `https://gobert.online/fr` full screen in the phone's browser engine, so GPS, camera
  uploads, CAPTCHA and sign-in behave as they do on the website.
- Android hides the address bar only if the site vouches for the app:
  `apps/web/public/.well-known/assetlinks.json` lists the signing key's SHA-256 fingerprint.
- A new APK is needed only when the shell changes (icon, name, Android version, permissions).

## The signing key

Kept **outside this public repository** in `GoBert-signing-key` next to the project folder
(`gobert-release.p12` and `password.txt`, readable only by the owner's Windows account).

- Back up the whole folder in two safe places. If it is lost, phones that installed the APK can
  never be updated: users would have to uninstall and reinstall.
- Never commit it, upload it, or send it by email or chat.

## Publishing a new APK

1. In `mobile/android/app/build.gradle.kts`, increase `versionCode` and `versionName`, then push
   to `main`. The "Android build (unsigned)" workflow attaches the unsigned files to the
   `android-unsigned` prerelease.
2. Download `gobert-unsigned.apk`, `gobert-unsigned.aab` and `SHA256SUMS.txt`, and check them
   with `sha256sum -c SHA256SUMS.txt`.
3. Sign the APK with JDK 21 and Google's
   [apksig](https://maven.google.com/web/index.html#com.android.tools.build:apksig) jar:

   ```bash
   KEY="../GoBert-signing-key"
   java -cp apksig.jar mobile/android/sign/Sign.java gobert-unsigned.apk gobert.apk \
     "$KEY/gobert-release.p12" "$KEY/password.txt" 24
   ```

   It must print `verified=true` and the fingerprint listed in `assetlinks.json`.
4. Copy it to `apps/web/public/downloads/gobert.apk`, then update the version, size and checksum
   in `apps/web/lib/app-release.ts`. `pnpm test` fails if they don't match the file.
5. Push. After the deployment, run:

   ```bash
   cd apps/web && SHOT_BASE=https://gobert.online node scripts/check-install.mjs
   ```

   Then run the "Android smoke test" workflow. It installs the public APK on an emulator.

For the Play Store, sign the bundle instead:

```bash
jarsigner -keystore "$KEY/gobert-release.p12" -storetype PKCS12 \
  -storepass:file "$KEY/password.txt" gobert.aab gobert
```

## Play Store signing

Google Play re-signs apps with its own "app signing key". When creating the app:

- **Recommended:** choose to provide your own app signing key and give Play this one. The APK
  from the website and the Play version then share one signature and can update each other.
- **If Play generates the key instead:** copy its SHA-256 fingerprint (Play Console → App
  integrity) and **add** it to `assetlinks.json` next to the existing one. Otherwise the Play
  version shows an address bar. People with the website APK must uninstall it before installing
  from Play.
