#!/usr/bin/env bash
# Installs ./gobert.apk on the running emulator, opens it and FAILS unless GoBert is really
# on screen. Evidence goes to ./smoke (text + screenshots).
#   REQUIRE_VERIFIED=1  also require that gobert.online trusts the app (real signing key):
#                       Android link verified and no browser address bar.
set -x
PKG=online.gobert.app
mkdir -p smoke
FAILED=0
fail() { echo "FAIL: $1" | tee -a smoke/result.txt; FAILED=1; }
pass() { echo "PASS: $1" | tee -a smoke/result.txt; }

adb install -r gobert.apk | tee smoke/install.txt
grep -q Success smoke/install.txt && pass "installs" || fail "does not install"

# Emulators are slow: a frozen launcher can cover the app with "Pixel Launcher isn't
# responding". Hide system dialogs; freezes of GoBert or its browser still fail below.
adb shell settings put global hide_error_dialogs 1

# Skip Chrome's first-run screens, which would otherwise cover the app on a fresh emulator.
adb shell 'echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line'
adb shell am set-debug-app --persistent com.android.chrome
adb shell dumpsys package com.android.chrome | grep -m1 versionName | tee smoke/chrome.txt

# Ask Android to check that gobert.online trusts this app (assetlinks.json).
adb shell pm verify-app-links --re-verify $PKG
sleep 20
adb shell pm get-app-links $PKG | tee smoke/app-links.txt

adb logcat -b all -c
adb shell am start -W -n $PKG/com.google.androidbrowserhelper.trusted.LauncherActivity | tee smoke/start.txt
sleep 45
adb exec-out screencap -p > smoke/01-launch.png
adb shell dumpsys activity activities | grep -E "topResumedActivity|mFocusedApp" | tee smoke/activity.txt
# The page may still be loading, and uiautomator can fail while the screen is animating: retry.
for i in 1 2 3 4 5 6; do
  adb shell rm -f /sdcard/ui.xml
  adb shell uiautomator dump /sdcard/ui.xml
  adb shell cat /sdcard/ui.xml > smoke/ui.xml
  grep -qE "Où allez-vous|Where to" smoke/ui.xml && break
  sleep 10
done
echo "screen read on attempt $i" | tee smoke/attempts.txt
grep -oE '(text|content-desc)="[^"]{2,80}"' smoke/ui.xml | sort -u | head -80 | tee smoke/visible-text.txt

# Android's dedicated crash buffer, never truncated.
adb logcat -b crash -d -v brief > smoke/crash.txt
adb logcat -d -v brief | grep -E "TWALauncher|OriginVerifier" | tail -30 > smoke/log.txt
if grep -q "$PKG" smoke/crash.txt; then fail "the app crashed (see crash.txt)"; else pass "no crash"; fi

adb logcat -d -v brief | grep -E "ANR in " > smoke/anr.txt
if grep -qE "ANR in ($PKG|com\.android\.chrome)" smoke/anr.txt; then fail "GoBert or its browser froze (see anr.txt)"; else pass "no freeze"; fi

# A Trusted Web Activity shows its content in a browser activity inside GoBert's own task.
if grep "topResumedActivity" smoke/activity.txt | grep -qE "com\.android\.chrome|$PKG"; then
  pass "GoBert is in the foreground"
else
  fail "GoBert is not in the foreground"
fi
if grep -qE "Où allez-vous|Where to|GoBert" smoke/visible-text.txt; then pass "the GoBert page is displayed"; else fail "the GoBert page is not displayed"; fi

if [ "$REQUIRE_VERIFIED" = "1" ]; then
  grep -q "gobert.online: verified" smoke/app-links.txt && pass "gobert.online trusts the app" || fail "gobert.online does not trust the app"
  # Only meaningful when the browser is actually showing GoBert.
  if ! grep -q 'package="com.android.chrome"' smoke/ui.xml; then
    fail "cannot check the address bar: the browser is not on screen"
  elif grep -qE 'resource-id="com.android.chrome:id/(url_bar|toolbar)"' smoke/ui.xml; then
    fail "a browser address bar is visible"
  else
    pass "full screen, no address bar"
  fi
fi

# Map diagnostics (information only, never fails the test).
if [ "$DIAG" = "1" ]; then
  adb forward tcp:9222 localabstract:chrome_devtools_remote
  timeout 90 node mobile/android/diag.mjs > smoke/diag.json 2> smoke/diag-errors.txt
fi

# Back, then reopening, must not crash either.
adb shell input keyevent KEYCODE_BACK
sleep 4
adb shell am start -W -n $PKG/com.google.androidbrowserhelper.trusted.LauncherActivity
sleep 15
adb exec-out screencap -p > smoke/02-reopened.png
adb logcat -b crash -d -v brief > smoke/crash.txt
if grep -q "$PKG" smoke/crash.txt; then fail "crashed after back and reopen"; else pass "back and reopen work"; fi

cat smoke/result.txt
exit $FAILED
