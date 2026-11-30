/**
 * The Android app offered for download (public/downloads/gobert.apk).
 * Update these values with every new APK: __tests__/app-release.test.ts fails if they
 * no longer match the file. See docs/MOBILE_APP.md.
 */
export const ANDROID_APP = {
  // The version in the URL makes every phone and cache fetch the new file after a release.
  url: "/downloads/gobert.apk?v=1.0.1",
  fileName: "gobert.apk",
  version: "1.0.1",
  minAndroid: "7.0",
  bytes: 505208,
  sha256: "e57f9540b51af27dc8fcf517f0657421a336573d715e46646b8fa0941ca4ddf2",
} as const;
