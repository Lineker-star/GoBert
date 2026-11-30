/**
 * The Android app offered for download (public/downloads/gobert.apk).
 * Update these values with every new APK: __tests__/app-release.test.ts fails if they
 * no longer match the file. See docs/MOBILE_APP.md.
 */
export const ANDROID_APP = {
  // The version in the URL makes every phone and cache fetch the new file after a release.
  url: "/downloads/gobert.apk?v=1.0.0",
  fileName: "gobert.apk",
  version: "1.0.0",
  minAndroid: "7.0",
  bytes: 488824,
  sha256: "facb97a5f23852930260c8bdf2191e3c10b3a0e2abd51af519046784b8ee25e9",
} as const;
