# 同梱・取得する第三者ソフトウェア

## APKに同梱（app/src/main/jniLibs/arm64-v8a/）

- proot 5.1.107.105（Termuxパッケージ由来、libproot.so / libproot-loader.so）
  - ライセンス: GPL-2.0-or-later。ソース: https://github.com/termux/proot
- libtalloc 2.6.0（Termuxパッケージ由来、libtalloc.so）
  - ライセンス: LGPL-3.0-or-later。ソース: https://talloc.samba.org/
- libandroid-shmem 0.7（Termuxパッケージ由来、libandroid-shmem.so）
  - ライセンス: Apache-2.0。ソース: https://github.com/termux/libandroid-shmem

いずれも改変なしで同梱しています（libproot.soは依存ライブラリ名の
文字列のみ書き換え。DT_NEEDEDの `libtalloc.so.2` を `libtalloc.so` に変更）。

## 初回セットアップ時にダウンロード（APKには含まれない）

- Alpine Linux minirootfs 3.25.0 aarch64
  - https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/aarch64/
- OpenCode 1.19.6（公式 opencode-linux-arm64-musl.tar.gz）
  - ライセンス: MIT。ソース: https://github.com/anomalyco/opencode
  - 公式バイナリを改変せずそのまま実行します
