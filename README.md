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

GitHub ReleasesのAPKをダウンロードしてインストールしてください（サイドロード）。
Playストアでは配布していません。

## ビルド

Gradleを使わず、JDK 21とAndroid SDK（platforms;android-36、build-tools;36.0.0）だけで
ビルドできます。

```sh
tools/make-key.sh   # 初回のみ。signing/ に署名鍵を作る
tools/build.sh 0.2.0
```

署名鍵（`signing/*.keystore`）とパスワードはリポジトリに含めないでください。
鍵を失うと、既存インストールへの上書き更新ができなくなります。

## 構成

- `app/src/main/java/com/mct/novellm/MainActivity.java` … 最小シェル。
  WebView表示と、AIプロバイダーへのHTTPブリッジ（CORS回避）、共有・ファイル保存
- `app/src/main/assets/www/index.html` … アプリ本体（単一ファイルのWebアプリ）
- `app/src/main/java/com/mct/novellm/OpenCodeManager.java` … OpenCode搭載
  （proot＋Alpine rootfsのセットアップと `opencode serve` の起動管理）
- `app/src/main/jniLibs/arm64-v8a/` … proot一式（THIRD_PARTY.md参照）
- `tools/` … ビルドと署名鍵作成のスクリプト

## ライセンス

MIT License（LICENSE参照）。同梱・取得する第三者ソフトウェアはTHIRD_PARTY.md参照
