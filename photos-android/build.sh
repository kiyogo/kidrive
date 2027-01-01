#!/usr/bin/env bash
# Build APK trên Ubuntu/Debian/WSL, không cần Android Studio.
#   sudo apt install aapt apksigner zipalign dalvik-exchange libandroid-23-java android-framework-res default-jdk-headless
set -euo pipefail
cd "$(dirname "$0")"
FW=/usr/share/android-framework-res/framework-res.apk
SDK=/usr/share/java/com.android.android-23.jar
[ -d node_modules ] || npm ci --ignore-scripts --legacy-peer-deps
node tools/web.mjs
rm -rf build && mkdir -p build/classes build/dex
javac -nowarn -Xlint:-options -source 8 -target 8 -encoding UTF-8 -bootclasspath "$SDK" -d build/classes $(find stubs app/java -name '*.java')
# Chỉ đóng gói lớp của app; stubs/ chỉ để biên dịch.
rm -rf build/classes/android
dalvik-exchange --dex --min-sdk-version=24 --output=build/dex/classes.dex build/classes
aapt package -f -M app/AndroidManifest.xml -S app/res -A app/assets -I "$FW" -0 arsc -F build/raw.apk
(cd build/dex && aapt add ../raw.apk classes.dex >/dev/null)
if [ ! -f keys/kidrive.keystore ]; then
  mkdir -p keys
  keytool -genkeypair -keystore keys/kidrive.keystore -storepass kidrive -keypass kidrive -alias kidrive -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=KiDrive" >/dev/null 2>&1
fi
zipalign -f -p 4 build/raw.apk build/KiDrive.apk
apksigner sign --ks keys/kidrive.keystore --ks-pass pass:kidrive --min-sdk-version 24 --v1-signing-enabled false build/KiDrive.apk
apksigner verify --min-sdk-version 24 build/KiDrive.apk
ls -lh build/KiDrive.apk
