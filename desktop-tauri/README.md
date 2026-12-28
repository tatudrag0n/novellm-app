# Novellm Desktop (Tauri v2)

既存の Electron シェル（`desktop/`）を置き換える軽量デスクトップシェルです。UI 正本（`app/src/main/assets/www/index.html`）をコピーせず直接参照します。

## 構成

- `desktop-tauri/src-tauri/tauri.conf.json`: `frontendDist` が `../../app/src/main/assets/www` を参照
- `desktop-tauri/src-tauri/src/bridge.js`: `initialization_script` として注入され、`window.NovellmNative` と外部リンク抑止・`oc-progress` イベント中継を提供
- `desktop-tauri/src-tauri/src/http_proxy.rs`: CORS 回避用の HTTP 中継（`http`/`https` 以外および不正リダイレクトは拒否）
- `desktop-tauri/src-tauri/src/opencode.rs`: OpenCode `v1.19.6` のダウンロード・展開（OS 標準 `tar -xf`）・設定生成・起動/ヘルスチェック/停止
- `desktop-tauri/src-tauri/src/lib.rs`: Tauri アプリ初期化・ウィンドウ生成・`share_text` / `save_file` / `open_external`
- `.github/workflows/tauri.yml`: Windows（NSIS + ポータブル exe）および Linux（AppImage）ビルド用 CI（既存 `release.yml` は未変更）

## 依存クレート選定理由

- 採用: `tauri 2`, `serde`, `serde_json`, `reqwest 0.12`（`rustls-tls`, `charset`, `http2`）, `tokio`（`sync`, `time`, `fs`, `io-util`）, `rfd 0.15`（`gtk3`）, `tauri-plugin-clipboard-manager 2`, `tauri-plugin-opener 2`
- **`tauri-plugin-dialog` を不採用とし `rfd` を直接利用した理由**: Tauri v2 の `tauri-plugin-dialog` は通常 `window.confirm` を自動上書きしませんが、不要なプラグイン権限・ラッパー層を削り、UI 側の独自モーダルや `window.confirm` と絶対に競合させない構成とするため、`save_file` 専用に `rfd::FileDialog` をメインスレッド実行しています。
- **`tokio`**: `tauri` / `reqwest` が内部で依存済みのため、新規クレートは増やさず必要な feature のみ有効化しています。
- **`reqwest` の `rustls-tls`**: Linux で OpenSSL 依存を不要にし、Windows でも `ring` バックエンドで安定ビルドできるようにしています。`charset` は Shift_JIS 等の本文デコード互換のため有効化しています。

## 前提条件

- Rust（stable）と Cargo
- Node.js 20 以降（`@tauri-apps/cli` 実行用）
- **Windows**: Visual Studio C++ Build Tools、Windows 10/11 標準の `System32\tar.exe`（zip / tar.gz 対応）
- **Linux（Ubuntu 22.04 相当）**:
  ```bash
  sudo apt-get update
  sudo apt-get install -y \
    libwebkit2gtk-4.1-dev build-essential curl wget file \
    libxdo-dev libssl-dev libayatana-appindicator3-dev \
    librsvg2-dev libgtk-3-dev patchelf
  ```

## アイコン生成（必須）

リポジトリ内の正本ロゴ `app/src/main/assets/www/novellm-logo.png` から生成します（生成物は Git 管理外）。

```bash
cd desktop-tauri
npx --yes @tauri-apps/cli@^2 icon icon-source.png
```

※ 正本ロゴは 600x152 で正方形ではないため、透明余白で 1024x1024 に整えた `desktop-tauri/icon-source.png` をアイコン生成元にしています。ロゴを差し替えたら `icon-source.png` も作り直してください。

## 開発起動

```bash
cd desktop-tauri
npx --yes @tauri-apps/cli@^2 dev
```

バンドラは使用せず、`../../app/src/main/assets/www/index.html` を直接読み込みます。

## ビルド

- Windows（NSIS インストーラ + ポータブル exe）:
  ```bash
  cd desktop-tauri
  npx --yes @tauri-apps/cli@^2 build --bundles nsis
  ```
  - NSIS インストーラ: `src-tauri/target/release/bundle/nsis/Novellm_0.3.0_x64-setup.exe`
  - ポータブル exe 単体: `src-tauri/target/release/novellm-desktop.exe`
- Linux（AppImage）:
  ```bash
  cd desktop-tauri
  APPIMAGE_EXTRACT_AND_RUN=1 npx --yes @tauri-apps/cli@^2 build --bundles appimage
  ```
  - AppImage: `src-tauri/target/release/bundle/appimage/*.AppImage`

## WebView2 未導入時の挙動（Windows）

- **NSIS インストーラ**: `tauri.conf.json` に `bundle.windows.webviewInstallMode.type = "downloadBootstrapper"` を設定済みです。WebView2 Runtime が入っていない Windows 環境では、インストール時にマイクロソフト公式の Bootstrapper を自動ダウンロードして WebView2 を導入します（インターネット接続が必要）。
- **ポータブル exe 単体**: インストーラを経由しないため自動導入は行われません。Windows 11 および最新の Windows 10 には標準搭載されていますが、未導入環境では起動時に WebView2 エラーになるため、通常配布には NSIS インストーラを推奨します。

## Electron 版からのデータ移行について

- **Electron 版からのデータ移行は自動では行われません。**
  - アプリ識別子（`com.mct.novellm.desktop`）や保存ディレクトリ（Windows: `%APPDATA%\com.mct.novellm.desktop\`, Linux: `~/.local/share/com.mct.novellm.desktop/`）、および WebView ストレージ（WebView2 / WebKitGTK の `localStorage`・`IndexedDB`）が Electron（Chromium）と完全に別環境のためです。
  - OpenCode バイナリ・設定は `opencode/` 配下に再セットアップされ、執筆データが必要な場合は旧 Electron 版から手動でエクスポート／保存し、Tauri 版でインポートしてください。

## セキュリティ上の仕様

- `http_request` は `http://` / `https://` 以外のスキーム（`file://` 等）および不正スキームへのリダイレクトを拒否します。
- 認証情報（ヘッダー値、URL クエリ文字列、`serve.log` 生内容）はエラーメッセージやログに出力しません。
- OpenCode 子プロセス起動時、`OPENCODE_API_KEY` を含む認証系環境変数を除去して起動します。
