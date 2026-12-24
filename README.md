# Novellm（アプリ版）

AIがエディタの中で動く小説執筆エディタ。Androidアプリ版です。
Web版: https://novellm.mct-official.com

投稿サイトではありません。書いた原稿はカクヨム記法・なろう記法・Markdown・平文で
書き出して、カクヨムや小説家になろう等の投稿先へ持っていく前提です。

## 特徴

- ローカルファースト。原稿・設定メモ・チャット履歴は端末内だけに保存され、
  オフラインでも執筆できます。アカウントもサーバーも不要です
- BYOK（Bring Your Own Key）。APIキーは端末内に保管され、選んだプロバイダーへ
  端末から直接送られます。Novellmのサーバーには送られません
- OpenCode無料モデル搭載。キーもアカウントも不要で、初回セットアップ
  （約80MBのダウンロード）で端末内にAlpine環境と公式OpenCode本体を構築し、
  proot内で `opencode serve` を動かして無料モデルを使います。
  無料モデルは期間限定で顔ぶれが変わり、一部モデルは送信データが
  モデル改善に使われる場合があります。認証なしで起動するため
  有料モデルには接続しません
- 対応プロバイダー: OpenCode無料モデル / OpenCode Go / OpenAI / Anthropic / Google Gemini / Mistral /
  xAI (Grok) / DeepSeek / OpenRouter / LM Studio / Ollama / カスタム（OpenAI互換）
- モデル一覧取得、接続テスト、AIチャット（校正・設定の矛盾チェック・
  キャラ同士の会話シミュレーション・続きの案）
- ルビは `|基底《ルビ》`、圏点は `《《ことば》》` と本文に書けます。
  書き出し時に各形式へ変換されます

## インストール

### Android

GitHub ReleasesのAPKをダウンロードしてインストールしてください（サイドロード）。
Playストアでは配布していません。

ReleasesのAPK（`novellm-vX.Y.Z-android-ci-signed.apk`）はGitHub Actionsが
実行ごとに生成した一時鍵で署名したものです。作者の署名鍵はリポジトリに
含めていないため、作者署名APKとは署名が異なります。作者署名版が入っている
端末へ上書きインストールはできず、入れ替える場合は一度アンインストールが
必要です（端末内の原稿・設定は消えます。先に書き出してください）。
同じCI製APK同士でも、Releaseごとに鍵が変わるため上書き更新はできません。

### Windows / Linux

GitHub Releasesの `novellm-vX.Y.Z-windows-x64.zip` /
`novellm-vX.Y.Z-linux-x64.zip` を展開して、中の `Novellm.exe`（Windows）/
`Novellm`（Linux）を実行してください。Electron製です。

- コード署名をしていないため、WindowsではSmartScreenの警告が出ます。
  「詳細情報」→「実行」で起動できます。Microsoft Storeでは配布していません
- OpenCode無料モデルも使えます。初回セットアップで公式OpenCodeバイナリを
  ダウンロードしてユーザーデータフォルダ内に配置し、`opencode serve` を
  ローカルで動かします。認証なしで起動するため有料モデルには接続しません
- 原稿・設定メモ・チャット履歴・APIキーはアプリのユーザーデータフォルダ
  （Windows: `%APPDATA%\novellm`、Linux: `~/.config/novellm`）内の
  localStorageに保存されます。書き出しは保存ダイアログ、共有は
  クリップボードへのコピーになります

### iPhone

App Storeでは配布していません（Apple Developer Program未加入のため）。
選択肢は2つあります。

1. **PWAとして使う（推奨）**: Web版 https://novellm.mct-official.com を
   Safariで開き、「ホーム画面に追加」してください。ただしWeb版は
   アカウント制で、原稿はサーバー側に保存されます
2. **未署名IPAをサイドロードする**: `ios/` にWKWebViewシェルのソースと、
   GitHub Actionsで未署名IPAをビルドするワークフロー
   （`.github/workflows/ios-ipa.yml`、公開リポジトリでは無料）があります。
   IPAはAltStore等で各自のApple IDを使って署名して導入します。
   無料Apple IDでは7日ごとに再署名が必要で、同時に3アプリまでという
   制約があります
   - iOSでは実行ファイルの同梱・ダウンロード実行ができないため、
     OpenCode無料モデルは使えません。BYOKでAPIキーを登録してください
   - 原稿・APIキーはアプリ内のlocalStorage（端末内）に保存されます。
     書き出しは共有シート経由になります

プラットフォーム間の原稿の行き来は、書き出し（カクヨム記法・なろう記法・
Markdown・平文）と取り込みで行ってください。自動同期はありません。

## ビルド

Gradleを使わず、JDK 21とAndroid SDK（platforms;android-36、build-tools;36.0.0）だけで
ビルドできます。

```sh
tools/make-key.sh   # 初回のみ。signing/ に署名鍵を作る
tools/build.sh 0.2.0
```

署名鍵（`signing/*.keystore`）とパスワードはリポジトリに含めないでください。
鍵を失うと、既存インストールへの上書き更新ができなくなります。

Windows / Linux版（Node.jsが必要。Linux上からWindows版もパッケージできます）:

```sh
tools/build-desktop.sh 0.2.0
# desktop/novellm-v0.2.0-linux-x64.zip と
# desktop/novellm-v0.2.0-windows-x64.zip ができる
```

iPhone版はmacOS＋Xcodeが必要です。GitHub Actionsのワークフロー
（`.github/workflows/ios-ipa.yml`）で未署名IPAをビルドできます。

## 構成

- `app/src/main/java/com/mct/novellm/MainActivity.java` … 最小シェル。
  WebView表示と、AIプロバイダーへのHTTPブリッジ（CORS回避）、共有・ファイル保存
- `app/src/main/assets/www/index.html` … アプリ本体（単一ファイルのWebアプリ）
- `app/src/main/java/com/mct/novellm/OpenCodeManager.java` … OpenCode搭載
  （proot＋Alpine rootfsのセットアップと `opencode serve` の起動管理）
- `app/src/main/jniLibs/arm64-v8a/` … proot一式（THIRD_PARTY.md参照）
- `tools/` … ビルドと署名鍵作成のスクリプト
- `desktop/` … Windows / Linux版（Electron）。`main.js` と `preload.js` が
  Android版と同じ `NovellmNative` ブリッジを提供する。`www/` はビルド時に
  Android assetsから同期されるコピー
- `ios/` … iPhone版（SwiftUI＋WKWebView）。XcodeGenの `project.yml` 付き

## ライセンス

MIT License（LICENSE参照）。同梱・取得する第三者ソフトウェアはTHIRD_PARTY.md参照
