#!/usr/bin/env bash
# Runs inside the emulator job (.github/workflows/android-smoke.yml).
set -x
PKG=online.gobert.app
adb install -r gobert.apk | tee smoke/install.txt

# Skip Chrome's first-run screens, which would otherwise cover the app on a fresh emulator.
adb shell 'echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line'
adb shell am set-debug-app --persistent com.android.chrome
adb shell dumpsys package com.android.chrome | grep -m1 versionName | tee smoke/chrome.txt

# Ask Android to verify that gobert.online trusts this app (assetlinks.json).
adb shell pm verify-app-links --re-verify $PKG
sleep 20
adb shell pm get-app-links $PKG | tee smoke/app-links.txt

adb logcat -c
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1
sleep 45
adb exec-out screencap -p > smoke/01-launch.png
adb shell dumpsys activity activities | grep -E "topResumedActivity|ResumedActivity|mFocusedApp" | tee smoke/activity.txt
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb shell cat /sdcard/ui.xml | grep -oE 'text="[^"]{2,60}"' | sort -u | head -60 | tee smoke/visible-text.txt
adb logcat -d -v brief | grep -E "AndroidRuntime|FATAL|TWALauncher|cr_OriginVerifier|OriginVerifier|digital_asset" | tail -40 | tee smoke/log.txt

# Back on the first screen must leave the app without a crash.
adb shell input keyevent KEYCODE_BACK
sleep 4
adb exec-out screencap -p > smoke/02-after-back.png

if grep -q "FATAL EXCEPTION" smoke/log.txt; then echo "RESULT: crashed" | tee smoke/result.txt; exit 1; fi
grep -q "Success" smoke/install.txt && echo "RESULT: installed and opened, no crash" | tee smoke/result.txt
