#!/usr/bin/env bash
# 手动构建 APK（不依赖 Gradle）：aapt2 → javac → d8 → jar → zipalign → apksigner
set -e
cd "$(dirname "$0")"

TOOLS="<tools>/android"
SDK="$TOOLS/sdk"
BT="$SDK/build-tools/34.0.0"
PLAT="$SDK/platforms/android-34/android.jar"
PLAT_W=$(cygpath -w "$PLAT")
D8JAR_W=$(cygpath -w "$BT/lib/d8.jar")
SIGNER_W=$(cygpath -w "$BT/lib/apksigner.jar")
KEYSTORE_W=$(cygpath -w zhixia.keystore)
APK_W=$(cygpath -w zhixia.apk)
JAVA_HOME="$TOOLS/jdk/jdk-17.0.21.1+2"
JAVA="$JAVA_HOME/bin/java.exe"
JAVAC="$JAVA_HOME/bin/javac.exe"
JAR="$JAVA_HOME/bin/jar.exe"
KEYTOOL="$JAVA_HOME/bin/keytool.exe"

rm -rf build
mkdir -p build/gen build/classes build/dex

echo "[1/7] aapt2 compile"
"$BT/aapt2.exe" compile --dir res -o build/res.zip

echo "[2/7] aapt2 link"
"$BT/aapt2.exe" link -o build/app-unsigned.apk -I "$PLAT_W" --manifest AndroidManifest.xml build/res.zip --java build/gen --min-sdk-version 24 --target-sdk-version 34 --version-code 13 --version-name 1.12

echo "[3/7] javac"
"$JAVAC" -source 8 -target 8 -encoding UTF-8 -classpath "$PLAT_W" -d build/classes build/gen/com/qwengirl/zhixia/R.java java/com/qwengirl/zhixia/UrlPolicy.java java/com/qwengirl/zhixia/MainActivity.java 2>&1 | grep -v "warning:" || true

echo "[4/7] d8"
"$JAVA" -cp "$D8JAR_W" com.android.tools.r8.D8 --lib "$PLAT_W" --min-api 24 --output build/dex build/classes/com/qwengirl/zhixia/*.class

echo "[5/7] add classes.dex"
"$JAR" uf build/app-unsigned.apk -C build/dex classes.dex

echo "[6/7] zipalign"
"$BT/zipalign.exe" -f 4 build/app-unsigned.apk build/app-aligned.apk

echo "[7/7] sign"
if [ ! -f zhixia.keystore ]; then
  "$KEYTOOL" -genkeypair -keystore "$KEYSTORE_W" -alias zhixia -keyalg RSA -keysize 2048 -validity 10000 -storepass zhixia123 -keypass zhixia123 -dname "CN=Zhixia, OU=App, O=Qwengirl, L=Hangzhou, ST=Zhejiang, C=CN" >/dev/null 2>&1
fi
"$JAVA" -jar "$SIGNER_W" sign --ks "$KEYSTORE_W" --ks-pass pass:zhixia123 --key-pass pass:zhixia123 --out "$APK_W" build/app-aligned.apk
"$JAVA" -jar "$SIGNER_W" verify --print-certs "$APK_W" | head -3
ls -la zhixia.apk
