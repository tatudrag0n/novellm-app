#!/bin/bash
# Novellm アプリ版ビルド。Gradle/AGPを使わず、JDKとAndroid SDK build-toolsだけでAPKを作る。
# 使い方: tools/build.sh [versionName]
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:-0.1.0}"
export JAVA_HOME="${JAVA_HOME:-$HOME/workspace/android-build/jdk-21.0.13.1+2}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/workspace/android-build/android-sdk}"
BT="$ANDROID_HOME/build-tools/36.0.0"
PLATFORM="$ANDROID_HOME/platforms/android-36/android.jar"
export PATH="$JAVA_HOME/bin:$BT:$PATH"

KEYSTORE="signing/novellm.keystore"
EXPECTED="signing/expected-signer-sha256.txt"
if [ ! -f "$KEYSTORE" ]; then
  echo "署名鍵がありません: $KEYSTORE" >&2
  echo "初回は tools/make-key.sh で作成してください（鍵を失うと上書きインストールできなくなります）" >&2
  exit 1
fi
if [ ! -f "$EXPECTED" ]; then
  echo "signer期待値がありません: $EXPECTED" >&2
  exit 1
fi
# パスワードは環境変数か signing/keystore-password.txt（chmod 600、gitignore済み）から読む
if [ -z "${NOVELLM_KEYSTORE_PASSWORD:-}" ] && [ -f signing/keystore-password.txt ]; then
  NOVELLM_KEYSTORE_PASSWORD="$(cat signing/keystore-password.txt)"
fi
: "${NOVELLM_KEYSTORE_PASSWORD:?NOVELLM_KEYSTORE_PASSWORD が必要です}"

rm -rf build && mkdir -p build/compiled build/classes build/dex dist
# リソース
aapt2 compile --dir app/src/main/res -o build/compiled/res.zip
aapt2 link -o build/unsigned.apk \
  -I "$PLATFORM" \
  --manifest app/src/main/AndroidManifest.xml \
  -A app/src/main/assets \
  --version-code "$(echo "$VERSION" | awk -F. '{printf "%d%02d%02d", $1, $2, $3}')" --version-name "$VERSION" \
  build/compiled/res.zip
# Java
find app/src/main/java -name '*.java' > build/sources.txt
javac --release 17 -classpath "$PLATFORM" -d build/classes @build/sources.txt
d8 --lib "$PLATFORM" --output build/dex $(find build/classes -name '*.class')
# dexをAPKへ
(cd build/dex && zip -q ../unsigned.apk classes.dex)
# ネイティブライブラリ（proot一式）を無圧縮で入れる。nativeLibraryDirへ展開され実行可能になる
if [ -d app/src/main/jniLibs ]; then
  mkdir -p build/lib
  cp -r app/src/main/jniLibs/* build/lib/
  (cd build && zip -q -0 -r unsigned.apk lib)
fi
zipalign -f -p 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks "$KEYSTORE" --ks-pass "pass:$NOVELLM_KEYSTORE_PASSWORD" \
  --ks-key-alias novellm --key-pass "pass:$NOVELLM_KEYSTORE_PASSWORD" \
  --out "dist/novellm-v${VERSION}.apk" build/aligned.apk
# signer照合
ACTUAL="$(apksigner verify --print-certs "dist/novellm-v${VERSION}.apk" | grep -i 'SHA-256 digest' | head -1 | awk '{print $NF}' | tr '[:upper:]' '[:lower:]' | tr -d ':')"
WANT="$(tr -d '[:space:]:' < "$EXPECTED" | tr '[:upper:]' '[:lower:]')"
if [ "$ACTUAL" != "$WANT" ]; then
  echo "signer不一致: actual=$ACTUAL expected=$WANT" >&2
  exit 1
fi
echo "BUILD_OK dist/novellm-v${VERSION}.apk signer=$ACTUAL"
ls -lh "dist/novellm-v${VERSION}.apk"
