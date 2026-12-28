# Novellm Web版エディタ移植計画（第0段階調査）

調査日: 2026-12-28。コード変更なし。方針はMistral判定A（Web版コンポーネント再利用＋静的ビルド同梱、サーバーAPIをローカル保存＋ブリッジAIのデータ層へ差し替え）。

## 結論

移植は現実的。エディタ関連コンポーネントは全てクライアントコンポーネントで、サーバー依存はページ層（認証ガード＋初期データ取得）に閉じている。最大の作業は fetch('/api/...') の散在（約70箇所）をローカルデータ層へ差し替えることで、次いでAI実行経路（サーバー側プロンプト構築＋BYOK復号）のクライアント移設。Next.js静的エクスポートは使わず、Viteでエディタ専用SPAを別ビルドするのが正解。

## 1. クライアント／サーバー依存

- エディタ関連は全て `"use client"` 1行目: works/（WorkEditor、WorksManager、CoverManager、DistributePanel、PublishPanel、DialogueSimulator、ProvenanceMeter、EditorBlockFrame）、editor/（NovelEditor、LayoutPanel、VoiceInput）、chat/WorkChat、characters/CharactersManager、world/WorldManager、expressions/ExpressionsManager、ruby/RubyPresetManager、byok/（AiModeSettings、ProviderSettings）。
- Server Actions は layout/AppHeader.tsx:60,89 のみ（ログアウト等）。Middleware なし。next/headers の使用はコンポーネント層になし。
- next/* 依存は薄い: `next/link`（WorkEditor、WorksManager、DialogueSimulator、VoiceInput、WorkChat）と `next/navigation` の useRouter（WorkChat:4）。SPA化では Link→a/自前ルーター、useRouter→状態遷移へ置換するだけ。
- サーバー依存はページ層に集中: src/app/works/page.tsx と works/[id]/*/page.tsx が async Server Component で getCurrentUserId()→未認証 redirect("/signin")、lib/*/store から初期データを取得して props で渡す。つまり「初期データの供給元」を差し替えればコンポーネントはそのまま動く設計になっている。

## 2. データアクセスの散在度

APIクライアント層はなく、コンポーネント内 fetch 直書きが約70箇所。ただし lib/layout/store.ts と lib/ai/client-executor.ts（callAiEndpoint）だけは集約済み。主なもの:

| ファイル | エンドポイント | 用途 |
|---|---|---|
| works/WorksManager.tsx:30,52 | POST /api/works、DELETE /api/works/:id | 作品作成・削除（一覧はprops初期値） |
| works/WorkEditor.tsx:129,377 | GET/POST /api/works/:id/units | 話一覧・話作成 |
| works/WorkEditor.tsx:248,345 | PUT/GET /api/units/:id/doc | 本文保存・取得（docJson=TipTap JSON） |
| works/WorkEditor.tsx:396,414 | PATCH/DELETE /api/units/:id | 話の改題・削除 |
| works/WorkEditor.tsx:441,454 | GET /api/units/:id/revisions、POST .../restore | 履歴一覧・復元 |
| editor/NovelEditor.tsx:345,387 | GET /api/ruby-presets?workId=、POST /api/ruby-presets/apply | ルビ辞書取得・適用 |
| chat/WorkChat.tsx:612,664 | PUT/DELETE /api/works/:id/chat-history | チャット履歴保存・削除 |
| chat/WorkChat.tsx:637-638 | GET /api/byok/providers?kind=text、/api/ai/settings | プロバイダ・AI設定取得 |
| chat/WorkChat.tsx:684,871,900,781 | settings-docs作成、distribute/apply、units/:id/doc | 設定資料の保存・振り分け適用 |
| chat/WorkChat.tsx:700-831 | callAiEndpoint 経由 /api/ai/{distribute,consistency,proofread,assist,generate,chat} | AI実行（後述） |
| characters/CharactersManager.tsx:111,179,201,225 | /api/characters 系、/api/ai/image、/api/images/:id | 人物CRUD・画像生成 |
| world/WorldManager.tsx:102,175,192,263 | /api/world/terms、/api/world/timeline | 用語・年表CRUD |
| expressions/ExpressionsManager.tsx:120,186,208 | /api/expressions 系 | 表現CRUD・使用箇所 |
| ruby/RubyPresetManager.tsx:169-259 | /api/ruby-presets 系 | ルビ辞書CRUD・適用 |
| byok/ProviderSettings.tsx:83-277 | /api/byok/{providers,test,models} | BYOK登録・接続テスト・モデル一覧 |
| byok/AiModeSettings.tsx:36 | /api/ai/settings | AIモード設定 |
| works/DistributePanel.tsx:160-476 | settings-docs、units、publishing | 振り分け・公開設定 |
| works/PublishPanel.tsx:33 / ProvenanceMeter.tsx:31 | /api/works/:id/{publishing,provenance} | 公開・AI生成度 |
| lib/layout/store.ts:55,75 | レイアウトAPI（layoutApiUrl） | エディタレイアウト保存（localStorage併用か要確認） |

差し替え戦略: fetch を直接書き換えるのではなく、**fetch の差し替え層（インターセプタ）** を1枚入れるのが最小工数。window.fetch をラップし、`/api/...` への相対リクエストをローカルデータ層（IndexedDB）で処理して Response 互換オブジェクトを返す。コンポーネント無変更で済み、Web版との差分も最小。型は lib/works/types.ts 等の Row 型（WorkRow、UnitRow、DocState{docJson,plainText,charCount}、RevisionRow）をそのままローカルスキーマに使う。

## 3. エディタ画面の構成

- /works: AppHeader＋WorksManager（initialWorks props）。
- /works/[id]: AppHeader＋WorkEditor（work、initialUnits、initialDoc、initialUnitId、plan、initialDistributeDocId）。WorkEditor 内で NovelEditor（TipTap）＋FormatToolbar、DistributePanel、PublishPanel、ProvenanceMeter、EditorBlockFrame（レーン配置）を組み立て。
- /works/[id]/chat: AppHeader＋WorkTabs＋WorkChat（work、units、characters、terms、timeline、documents、chatHistory をサーバーで一括取得）。
- 他タブ: characters / world / expressions / ruby / settings / cover / dialogue が各マネージャを単独表示。
- SPA化ではこの「ページ＝初期データ取得＋コンポーネント配置」を、クライアント側ルーター（ハッシュルーティング推奨。file:// でも動く）＋ローカルDB読み出しに置き換える。AppHeader（Server Action含む）と認証・課金・公開系（PublishPanel、DistributePanelのpublishing、ProvenanceMeter）はアプリ版では外すか無効化する。

## 4. テーマ・フォント・レイアウト

- テーマ: lib/theme.ts（プリセット10種、localStorageキー novellm-theme / novellm-font、data-theme/data-font属性）＋layout/ThemeToggle.tsx（281行、localStorage直読み書き）＋app/globals.css（1539行、Tailwind v4 `@import "tailwindcss"`、[data-theme]ごとのCSS変数remap）。サーバー依存はベータ限定テーマ判定とサイト既定テーマのみで、アプリ版では全テーマ解放でよい。
- フォント: 端末フォント3種（外部読み込みなし）＋Google Fonts 4種（cssUrl遅延読み込み、SIL OFL）。オフライン同梱するならWebフォントはファイル同梱が必要（日本語フォントは数MB級×4で重い）。第1段階は端末フォントのみ、Webフォントはオンライン時遅延読み込みのままが現実的。
- レイアウト: editor/LayoutPanel.tsx（478行）＋lib/layout/（types/css/store/repository）＋lib/works/editor-layout（レーン配置、localStorageキーあり）。保存先APIは lib/layout/store.ts に集約済みで差し替え容易。
- 資産: public/novellm-logo.png、og.png。フォントファイルの同梱は現状なし。

## 5. AIチャット接続

- WorkChat は callAiEndpoint（lib/ai/client-executor.ts）経由で /api/ai/{chat,assist,generate,proofread,consistency,distribute} を叩く。応答はNDJSONストリーム（pingハートビート＋最終行JSON）で、トークン単位のストリーミング表示ではない。つまりブリッジ http（非ストリーミング、status＋bodyText）で代替可能。
- 重要な既存資産: client-executor には既に「クライアント直接呼び出し」経路がある。サーバーが clientCall を返すと、ブラウザから直接プロバイダの /chat/completions を叩いて結果をサーバーへ戻す（callClientProvider）。プロンプト構築（lib/ai/chat.ts、assist.ts、prompts.ts 等）とBYOKキー復号（lib/byok/store.ts＋lib/crypto/key-vault、サーバーDBに暗号化保存）はサーバー側。
- アプリ版での代替: プロンプト構築 lib/ai/* は純粋関数中心なのでクライアントへ移設し、実行は (a) BYOK: アプリ版既存設定（novellm.settings の baseUrl/apiKey/model/protocol）＋ブリッジ http 中継、(b) OpenCode: 127.0.0.1:4097 へブリッジ経由、の2経路に接続する。BYOKキーはアプリ版現行どおり localStorage 保存（Web版の暗号化DBとは別物になる。端末内保存である旨の表示が要る）。
- チャット履歴は /api/works/:id/chat-history と lib/ai/chat-history.ts（localStorage併用）。ローカルDBへ移す。

## 6. 静的エクスポート可否とビルド方式

- next.config.ts は Cloudflare Workers（OpenNext）前提で、headers()、serverExternalPackages: better-sqlite3、turbopackルールを含む。output:'export' は API Routes・認証・動的ルート（works/[id]）と衝突し、全体の静的化は不可。エディタだけ切り出すなら Next の枠組み自体が邪魔。
- 推奨: **Vite＋React でエディタ専用SPAを別ビルド**。novellm-web の src/components と src/lib の必要部分を共有（コピーではなく、novellm-app 側に web-ui/ を作り、ビルド時に novellm-web から取り込むか、将来的に共通パッケージ化）。Tailwind v4 は Vite プラグイン（@tailwindcss/vite）で globals.css をそのまま使える。
- 依存の重さ: @tiptap/* 一式（エディタ本体、必須）、react 19。next、next-auth、stripe、better-sqlite3、drizzle、@simplewebauthn はアプリ版では不要。zod は検証部品として残してよい。バンドルは TipTap 込みで数百KB級の見込み（実測は第1段階）。
- ルーティングはハッシュ方式（#/works/:id 等）。file:// と Tauri のカスタムプロトコル両対応のため、履歴APIパスルーティングは避ける。

## 7. アプリ側の受け入れ条件

- Android: MainActivity.java:83 が file:///android_asset/www/index.html を loadUrl。allowFileAccess 有効、DomStorage 有効。www配下の相対パス（./assets/...）は解決できる。ただし file:// オリジンでは ES modules の CORS 制約（type=module の外部ファイル読み込みが opaque origin で弾かれる場合がある）と fetch の相対解決に注意。Vite の出力を単一ファイル寄り（inlineDynamicImports 等）にするか、WebViewAssetLoader で https://appassets.androidplatform.net 配下に載せるのが安全。後者はシェル変更が必要だが確実。
- iOS: ContentView.swift:50 が loadFileURL(..., allowingReadAccessTo: 親ディレクトリ)。同ディレクトリ配下の相対資産は読める。WKWebView の file:// でも module CORS は同様に注意。iOSはOpenCode不可（BYOKのみ）の既存制約はそのまま。
- Tauri: frontendDist が www を指し、カスタムプロトコルで配信されるため複数ファイル・module とも問題なし。Electron（desktop/main.js:144 loadFile）も同様に相対解決可。
- 結論: 資産は www/ 配下に置き、相対パス参照に統一。Androidだけ WebViewAssetLoader 化を第1段階の検証項目に入れる（駄目なら単一HTMLバンドル化に倒す）。
- 既存データ互換: アプリ版 localStorage は novellm.works（[{id,title,memo,episodes:[{id,title,body,updatedAt}]}]、本文はプレーンテキスト）、novellm.settings（presetId/baseUrl/apiKey/model/protocol）、novellm.chats、novellm.ocFreeModels。Web版は WorkRow/UnitRow/DocState（docJson=TipTap JSON）。移行は「episodes→units、body→docJson変換（段落分割）」の一方向変換を初回起動時に実行し、旧キーは残す（削除しない）。settings は BYOK設定へ引き継ぐ。テーマ・フォントのキー（novellm-theme等）は新規。

## 8. 移植計画

### 第1段階: 編集・保存・テーマのオフライン動作ゲート

- Vite SPA雛形（novellm-app/web-ui/）: ハッシュルーター、AppHeader代替の簡易ヘッダ、WorksManager＋WorkEditor＋NovelEditor＋ThemeToggle を取り込み、next/link・useRouter 置換。
- fetch差し替え層＋IndexedDBデータ層: /api/works、/api/works/:id/units、/api/units/:id/doc、/api/units/:id、revisions、ruby-presets（読み取り＋適用）、layout保存。公開・課金・認証系エンドポイントはスタブ（無効化表示）。
- 旧データ移行（novellm.works→IndexedDB、settings引き継ぎ）。
- www への配置と3シェル（Android/iOS/Tauri）での読み込み検証。AndroidはWebViewAssetLoader要否を判定。
- 規模感: 新規コードはデータ層＋雛形で中規模。コンポーネント自体はほぼ無変更。
- ゲート条件: オフラインで作品作成→話追加→本文編集→自動保存→再起動後も残る、テーマ切替が効く、新規作成モーダル相当が動く。PC・モバイル幅で実画面確認。

### 第2段階: レイアウト・人物/世界観・AIチャット

- LayoutPanel＋editor-layout の完全動作、CharactersManager、WorldManager、ExpressionsManager、RubyPresetManager、DialogueSimulator の取り込みと対応APIのローカル化。画像生成（/api/ai/image、CoverManager）はブリッジ経由の外部API＋ローカル保存（IndexedDBにBlob）で代替。
- WorkChat 取り込み: プロンプト構築 lib/ai/* のクライアント移設、callAiEndpoint の差し替え（BYOKブリッジ http／OpenCode 4097）、チャット履歴・設定資料・振り分け適用のローカル化。ProviderSettings/AiModeSettings はアプリ版設定（novellm.settings）へ接続し直す。
- 規模感: 第1段階より大きい。特にAI実行経路と設定資料まわり。
- ゲート条件: BYOKとOpenCode両経路でチャット・校正・続き生成が通る、人物・年表が保存される、レイアウトが再起動後も保持される。

### リスク

- file:// での ES modules / fetch 制約（Android/iOS）。対策は WebViewAssetLoader 化か単一バンドル化を第1段階冒頭で実測判定。
- TipTap の docJson と旧プレーンテキスト本文の変換でルビ・傍点等の記法が落ちる可能性。変換は段落単位で保守的に行い、旧データは消さない。
- Web版とアプリ版でコンポーネントが二重管理になる。取り込み方式（ビルド時コピー＋差分はfetch層とルーターだけに閉じる）を守り、コンポーネント本体へアプリ固有分岐を入れない。
- BYOKキーの localStorage 平文保存はWeb版（暗号化DB）より弱い。端末内保存である旨を表示し、将来的にシェル側の安全な保管（Keychain等）への移行を別途検討。
- バンドルサイズ増によるAPK・インストーラ肥大。TipTap込みでも数百KB級の見込みだが第1段階で実測する。

### 検証方法

- 各段階でブラウザ実測（PC 1100x800／モバイル 390x844）＋Tauri Linuxビルド＋Android APK実機確認。iOSはビルド可否まで。
- データ移行は旧形式のサンプル（作品・話・設定・チャット）を用意して変換結果を目視確認。
- オフライン検証はネットワーク遮断状態で編集・保存・再起動を通す。
