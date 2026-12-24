#!/bin/bash
# 初回のみ: プロジェクト配下 signing/ に署名鍵を作る（runbooks/android-signing.md）
set -euo pipefail
cd "$(dirname "$0")/.."
export JAVA_HOME="${JAVA_HOME:-$HOME/workspace/android-build/jdk-21.0.13.1+2}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/workspace/android-build/android-sdk}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/build-tools/36.0.0:$PATH"
mkdir -p signing
if [ -f signing/novellm.keystore ]; then
  echo "既に鍵があります。上書きしません。" >&2; exit 1
fi
PASSWORD="$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 32)"
printf '%s' "$PASSWORD" > signing/keystore-password.txt
chmod 600 signing/keystore-password.txt
keytool -genkeypair -keystore signing/novellm.keystore -alias novellm \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PASSWORD" -keypass "$PASSWORD" \
  -dname "CN=Novellm, O=MCT, C=JP" >/dev/null
chmod 600 signing/novellm.keystore
# signer期待値を保存（鍵そのものとパスワードはgitignore対象）
TMP="$(mktemp -d)"
keytool -exportcert -keystore signing/novellm.keystore -alias novellm \
  -storepass "$PASSWORD" -file "$TMP/cert.der" >/dev/null 2>&1
sha256sum "$TMP/cert.der" | awk '{print $1}' > signing/expected-signer-sha256.txt
rm -rf "$TMP"
echo "KEY_CREATED signing/novellm.keystore"
echo "signer SHA-256: $(cat signing/expected-signer-sha256.txt)"
