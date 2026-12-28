# Novellm Web版エディタ移植（web-ui）

Web版（`../../novellm-web`）のエディタコンポーネントを、アプリ同梱の静的ビルドで動かすための Vite SPA。
計画は `../PORTING-PLAN.md`。

## 構成

- コンポーネントはコピーせず、`vite.config.ts` の alias `@/` で `../../novellm-web/src` を相対参照する。
  Web版を直せば次回ビルドで反映される（同期作業なし）。ただしビルドには novellm-web が隣にあることが必要。
  CIで単独ビルドする場合は、novellm-web のチェックアウトを隣に置くか共通パッケージ化が要る（未対応）。
- `next/link` だけ `src/shims/next-link.tsx` でハッシュルーティングへ置換。コンポーネント本体は無変更。
- データ層は `src/data/api.ts` の fetch 差し替え層1枚。`/api/...` を IndexedDB（`novellm-webui`）で処理する。
  未対応エンドポイントは 501 を返す（AIチャット・人物/世界観・バックアップ等は第2段階）。
- 旧アプリUIの `localStorage novellm.works` は初回起動時に一方向移行する（episodes→units、body→TipTap docJson）。
  旧キーは消さない。移行済みフラグは IndexedDB の meta ストア。
- テーマ・フォントは Web版の localStorage キー（`novellm-theme` / `novellm-font`）をそのまま使う。全テーマ解放。

## ビルド

```sh
npm install
npm run build
```

成果物は単一HTML（JS/CSSインライン化済み、約860KB）で、以下へ配置・同期される。

- `app/src/main/assets/www/editor/index.html`（Android / Tauri）
- `desktop/www/editor/index.html`（Electron）
- `ios/Novellm/editor/index.html`（iOS）

単一HTML化は Android/iOS の `file://` で ES modules 外部読み込みが CORS で弾かれる問題の回避。
シェル変更（WebViewAssetLoader等）は不要だった。ただし Android/iOS 実機での読み込みは未検証。

## 旧UIとの切り替え

旧UI（`www/index.html`）は残してある。ヘッダーの「新エディタ」ボタンで `editor/index.html` へ、
新UIヘッダーの「旧UI」で戻る。どちらを既定にするかは検証後の判断。

## 検証

```sh
CHROME_EXE=<chromium実行ファイル> node scripts/verify.mjs
```

`file://` で旧UI→新エディタ遷移、旧データ移行、編集→自動保存→再読み込み保持、
テーマ切替と保持、新規作品作成、モバイル幅表示を確認する。
