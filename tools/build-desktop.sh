#!/bin/sh
# Windows / Linux版（Electron）をビルドする。
# UI本体はAndroid版と共通。ビルド時にAndroid assetsから同期する。
set -eu
cd "$(dirname "$0")/.."
VERSION="${1:-0.2.0}"
cp app/src/main/assets/www/index.html desktop/www/index.html
cp app/src/main/assets/www/novellm-logo.png desktop/www/novellm-logo.png
cd desktop
[ -d node_modules ] || npm install --no-audit --no-fund
npx electron-packager . Novellm --platform=linux --arch=x64 --out=dist --overwrite \
  --ignore=node_modules --ignore=dist --ignore='novellm-v.*.zip'
npx electron-packager . Novellm --platform=win32 --arch=x64 --out=dist --overwrite \
  --ignore=node_modules --ignore=dist --ignore='novellm-v.*.zip'
cd dist
zip -qr "../novellm-v${VERSION}-linux-x64.zip" Novellm-linux-x64
zip -qr "../novellm-v${VERSION}-windows-x64.zip" Novellm-win32-x64
echo "desktop/novellm-v${VERSION}-linux-x64.zip"
echo "desktop/novellm-v${VERSION}-windows-x64.zip"
