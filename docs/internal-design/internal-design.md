# 内部設計書

| 項目 | 内容 |
|---|---|
| 文書種別 | 内部設計書 |
| バージョン | 0.36.2 |
| 最終更新日 | 2026-12-25 |
| 対象システム | symqsl |

本文書は、実装担当（Claude Codeを含む）がソフトウェア内部の仕様を管理するための正本です。API仕様（外部から見た振る舞い）は[外部設計書](../external-design/external-design.md)、実務的な作業ガイドは`CLAUDE.md`を参照してください。

## 1. モジュール構成

秘密鍵を扱うトランザクションの構築・署名はサーバー（`src/`）ではなくCLIクライアント（`client/`）の責務であり、両者は別プロセス・別ビルド（`client/tsconfig.json`は型検査専用、`npm run typecheck:client`）として扱う。`client/`はサーバーとは独立に`symbol-sdk`でトランザクションを構築・署名し、symqsl APIへHTTPでアクセスするだけのクライアントであり、`src/`のモジュールをインポートするのは`qsl/message.ts`・`qsl/types.ts`（メッセージのエンコード・型定義）と`http/signatureBase.ts`・`http/contentDigest.ts`（HTTPリクエスト署名の正規化、§7参照）、`directory/callsign.ts`（コールサインの正規化とメタデータのキー、§6.8参照）、`directory/attestation.ts`（証明・取り消しの値の符号化と厳格な復号、§6.10参照）の6つのみ。

```
src/
  config.ts            環境変数の読み込み
  envParsers.ts        環境変数の値の解析（純粋関数。config.tsから分離し、副作用無しにテストできるようにする）
  app.ts               Expressアプリの組み立て（リクエスト本文は20KBまで・圧縮不可）、エラーハンドラ、認証・レート制限の配線、全レスポンスのセキュリティヘッダー、閲覧用Webページの静的配信（APIルーティングの後）
  index.ts             サーバー起動エントリポイント
  http/
    signatureBase.ts     RFC 9421署名対象文字列と、アカウント登録の署名対象文字列（registrationChallengeMessage、§7.4）の構築（client/も利用、純粋関数）
    contentDigest.ts      Content-Digestヘッダー値の計算（client/も利用、純粋関数）
  routes/
    qsl.ts               HTTPルーティング（QSLカード）
    accounts.ts           HTTPルーティング（アカウント登録）
    callsigns.ts          HTTPルーティング（コールサインの自己申告と一覧〔§6.8参照〕、第三者による証明・取り消しの送信と一覧〔§6.10参照〕）
    validation.ts        リクエスト入力値の検証（ValidationError）
    httpErrors.ts         ConflictError/NotFoundError/GoneError/ServiceUnavailableError
    chain.ts               GET /transactions/:hash/status・GET /balances/:address（読み取りの枠を共有。TODO-058）
    concurrencyLimiter.ts  同時実行数の上限（全体・キーごと。POST /qslの確定待ち、§6.2参照）
  qsl/
    types.ts            QslCardData / QslCardView / PendingQslCardView 型定義
    message.ts           QslCardData ⇔ SYMBOLメッセージバイト列の相互変換、承認時の厳密な復号（client/も利用）
    qslService.ts         ユースケース（作成・承認・参照・ネットワークパラメータ提供）の実装
  directory/
    callsign.ts          コールサインの正規形・基本のコールサイン・メタデータのキー・自己申告の値の符号化と厳格な復号（client/も利用、純粋関数、§6.8参照）
    directoryService.ts  自己申告の検証・中継と、コールサインの自己申告の一覧（§6.8参照）
    attestation.ts       証明・取り消しの値の符号化と厳格な復号、証明のキー（client/も利用、純粋関数、§6.10）
    attestationService.ts 証明・取り消しの検証・中継と、証明と取り消しの一覧（§6.10）
  symbol/
    restClient.ts          Symbol REST Gatewayへのfetchラッパー（部分トランザクション・アカウントメタデータ・アカウント情報の取得を含む）
    networkInfo.ts          通貨モザイクID・ジェネレーションハッシュシード・メッセージの最大長・ネットワーク識別子・期限関連の設定値のキャッシュ取得、推奨・最低手数料乗数とネットワーク時刻の都度取得
    transactionPayload.ts    署名済みトランザクションペイロードの解析・ハッシュ算出・署名検証・アグリゲートv3の埋め込みトランザクションの読み取り（symbol-sdk非依存、§6.2参照）
    chainReads.ts            トランザクションの状態と、アカウントの通貨の残高の読み取り（形の決まった項目だけを返す。TODO-058）
    address.ts               公開鍵からのアドレス算出（SHA3-256＋RIPEMD-160、node:crypto）と、16進・base32表記のアドレスの正規化（symbol-sdk非依存、§6.4参照）
  auth/
    ed25519.ts              node:cryptoによるEd25519署名検証（§7参照）
    headerParser.ts          固定サブセットのSignature-Input/Signature/Content-Digestパーサー
    nonceCache.ts            リプレイ防止用ノンスキャッシュ（インメモリ）
    rateLimiter.ts           固定ウィンドウのレート制限
    fairShareLimiter.ts      サーバー全体の1分あたりの上限の公平な配分（TODO-062。§7.5）
    requestVerifier.ts        署名検証4ステップのオーケストレーション
    middleware.ts             Express用ミドルウェアファクトリ
    accountRegistry.ts        アカウントレジストリ（node:sqlite）
    errors.ts                 AuthenticationError（401）/RateLimitError（429）
    clientKey.ts              接続元ごとのレート制限・同時実行数の上限のキー（IPv4のアドレス、またはIPv6の/64）と、サーバー全体の上限の予約の単位（IPv4のアドレス、またはIPv6の/48）。§7.5
    requestContext.ts          Express.Requestの型拡張（rawBody、auth）

client/
  facade.ts             ネットワーク（testnet／mainnet）ごとのSymbolFacadeの取得（既定はtestnet）
  ed25519Backend.ts     `cli.ts`が最初に読み込むモジュール（`facade.ts`・`signatureCheck.ts`も読み込むため、`cli.ts`以外の入口でも効く）。`SYMBOL_SDK_NO_WASM`を設定し、`symbol-sdk`の鍵の導出・署名・検証を、WebAssembly版（`curve25519-dalek` 3.2.0を含む。RUSTSEC-2024-0344）ではなくJavaScriptの実装（tweetnacl-jsの改変版）で行わせる（TODO-080）。`ed25519Backend.test.ts`が、RFC 8032のテストベクトルと、`node:crypto`・WebAssembly版との鍵・署名の一致を確かめる
  signatureCheck.ts     CLIが行う署名の検証（`verifyTransactionSignature`・`verifySignature`）。JavaScriptの実装の検証は、WebAssembly版とSymbolのノードが拒否する入力（位数の小さい公開鍵・位数の小さい成分を含む公開鍵・標準形でない公開鍵の符号化・S = 0）を受け入れる（単位元を公開鍵とすると、R = 単位元・S = 0が任意のメッセージで検証を通る）。これらを先に拒否してからsymbol-sdkの検証を呼ぶ（TODO-080、リスクR9）。公開の値だけを扱うので、点の演算はBigIntによる素朴な実装で、実行時間の一定は求めない。`qslCard.ts`・`attestationVerify.ts`・`attestationBuilder.ts`の検証はすべてこれを通す
  transactionBuilder.ts   トランザクションの構築・署名（旧 src/symbol/transactionBuilder.ts）
  qslCard.ts              QSLカードのアグリゲートの唯一の形（createQslAggregate）と承認前の検証（verifyPendingQslCard）。署名・鍵の読み込みを行わない（TODO-066。§4）
  adif.ts                 QslCardData ⇔ ADIF形式の相互変換（純粋関数）
  apiClient.ts            symqsl APIへのfetchラッパー（時間制限と応答の大きさの上限。§3）。署名の要らない要求だけ
  signedApi.ts            署名付きの要求（POST /qsl・POST /qsl/:hash/approve・POST /callsigns/claims・POST /callsigns/attestations・POST /callsigns/revocations。httpSignature.tsで署名。TODO-066）
  outbox.ts               送ったカードの手元の記録（TODO-059。§6.9）
  attestationBuilder.ts   第三者による証明・取り消しの組み立てと署名（TODO-023。§6.10）
  attestationVerify.ts    証明の唯一の形（createAttestationAggregate）と、確定した証明・取り消しの検証。署名を行わない（TODO-066。§6.10）
  attestationJudgment.ts  証明済みかの判断（純粋関数。§6.10）
  cardVerification.ts     getが承認済みのカードに行う、検証する側のための確認（純粋関数。TODO-064）。`--server`がループバック以外のときの、判断がサーバーの報告に依存する旨の注意（`remoteServerVerdictNote`、TODO-072の(3)）。`--server`がループバック以外への平文の`http://`のときに、サーバーと通信するすべてのコマンドが最初に表示する警告（`plainHttpServerWarning`。`cli.ts`の`serverUrlFrom`が`checkServerUrl`を通して表示する。`checkServerUrl`は、`http(s)://<ホスト>`の形でないアドレスと、メインネットでの手元以外への平文の`http://`を拒否する。`apiClient.ts`はリダイレクトに従わない〔`redirect: 'error'`〕。TODO-089）
  attestationCheck.ts     証明と取り消しの照会と判断
  trustedAttestors.ts     信用する証明者の手元の記録
  calendar.ts             確かめる日時の予定のファイル（.ics）の作成（純粋関数。TODO-060 (4)）
  ownerOnlyFile.ts        手元の記録のファイルの安全な読み書き（knownCallsigns.ts・outbox.tsが共有）
  chainStatus.ts          残高が費用に足りるかの確認と、アナウンスしたトランザクションの状態の解釈（純粋関数。TODO-058）
  approvalNotice.ts       カードの送信の後に表示する、相手局への依頼文と確かめる日時（純粋関数。§6.9参照）
  callsignResolution.ts    コールサインの自己申告の一覧の確かめ直しと、宛先の解決（§6.8参照）
  knownCallsigns.ts        過去に受け入れたコールサインごとの公開鍵の記録（§6.8参照）
  httpSignature.ts          HTTPリクエスト署名ヘッダーの構築（§7参照）
  consent.ts              署名の前のy/Nの確認の規則（「y」「yes」だけを承諾とし、`--yes`が無ければ端末を必要とする。純粋関数。TODO-030 (b)。`--yes`を受け付けるのは`approve`・`claim`・`attest`だけで、`create`は受け付けない。`create`は担保・手数料の上限の確認を常に行うため）
  signingAccount.ts       メインネットで環境変数の鍵により`create`が署名してよいかの判断（`mainnetAccountDecision`、純粋関数。TODO-058 (3)）
  keyInput.ts             秘密鍵の読み取り（環境変数優先で、使ったことを表示する。無ければrawモードで読む伏せ字の入力欄。キー処理は純粋関数`applyMaskedInput`）。鍵はCLIの引数からは受け取らない（シェルの履歴やプロセスの一覧に残るため）。readlineの`_writeToOutput`を消して伏せる方式には戻さない（実際の端末でプロンプトの表示まで消えるため）。署名するコマンドは、y/Nの確認より前に鍵を求める
  pollUntil.ts            条件が満たされるまで一定間隔で問い合わせる（`claim`の確定待ち）
  displaySafe.ts           承認前に表示するQSO内容の制御文字・書式文字のエスケープ
  spendingLimits.ts        サーバー提供パラメータの検証と、手数料・ハッシュロック量の上限チェック、ネットワークの一致確認（§6.5参照）
  submissionFile.ts        `create`が保存し`resubmit`が読む、署名済みの申請のファイル形式（`symqsl-submission-v1`）の書き出しと検証（TODO-036）
  cli.ts                  エントリポイント（create/resubmit/approve/pending/get/register/claim/lookup/outbox/attest/attestorsサブコマンド。`--network`でネットワークを選択。`--version`は`client/`の1つ上の`package.json`の版を表示する。TODO-069）
  cliArgs.ts              cli.tsの引数の解析（コマンドごとの既知のオプションだけを受け付け、重複、値の代わりのオプション、ハイフン1つやダッシュで始まる引数、余分な引数を拒否する。TODO-087）
  tsconfig.json           型検査専用（`../src/qsl/{message,types}.ts`・`../src/http/{signatureBase,contentDigest}.ts`・`../src/directory/{callsign,attestation}.ts`を含めてrootDirを repo root にする）
  tsconfig.build.json     単独パッケージ用のビルド設定（`tsconfig.json`を継承し、テストを除いて`../dist-cli/package`へ出力する）
  webDisplay.test.ts      web/display.js の表示用関数が CLI の displaySafe と一致することの検証
  version.test.ts         リポジトリと単独パッケージの版の一致と、`--version`の表示の検証（TODO-069）
  commands/               読み取りのコマンド（get・pending・outbox・lookup・attest check）の処理。構造化した結果を返し、出力しない（CLIが使い、予定のMCPのモードも使う。TODO-066。§6.11）
  mcp/                    （予定、TODO-066）MCPサーバーのモード（`symqsl mcp`）。参照系のツールだけ。commands/を使い、鍵の読み込み・署名のモジュールは使わない（§6.11）

web/                    閲覧専用のWebページ（TODO-031）。ビルド不要・依存パッケージ無しの素のES Module。サーバーが`/`で配信する（`WEB_UI_ENABLED`）
  index.html              ページ本体（インラインスクリプト無し。CSPで`script-src 'self'`に限定）
  app.js                  `GET /qsl/:hash`・`GET /qsl/pending`の呼び出しと表示（表示はtextContentのみ。古い応答による上書きを防ぐ）。ページ自身の日英の文言は、英語の部分を`lang="en"`の要素に入れる（`bilingual`）。サーバーから来た文字列は`element`だけを通す。保留中の一覧の注記は`aria-describedby`で入力欄に結びつける（TODO-045）
  display.js              表示用の純粋関数（`displaySafe`: client/displaySafe.tsと同じ規則に加えて改行もエスケープ、`decodeMessage`: 表示専用の寛容な復号）
  style.css               スタイル（ライト・ダーク両対応）

packaging/cli/          CLIクライアントの単独パッケージ（npmパッケージ`symqsl`）の`package.json`（`bin: symqsl`、依存は版を固定した`symbol-sdk`、`bundleDependencies`で依存一式を同梱）と`README.md`。`stub/`に、`symbol-crypto-wasm-node`の代わりに同梱する本プロジェクトのパッケージ（`symbol-sdk`が読み込む名前だけを持ち、関数は呼ばれると例外を投げる。`client/wasmStub.test.ts`。TODO-068の(6)）。`third-party/`に、同梱物の一覧`inventory.json`（パス・版・ライセンス・例外・取り除くファイル・取り込まれたコード・代わりのパッケージ〔`replacedBy`〕。TODO-068）と、配布物に文面の無いライセンスの文面（`licenses/`）
scripts/
  build-cli-package.mjs  `npm run build:cli`の本体。リポジトリの`package.json`と`packaging/cli/package.json`の`version`が同じであることを確かめ（版番号は1つ。TODO-069）、`client/tsconfig.build.json`でビルドし、`packaging/cli/`の2ファイルと`LICENSE`を加え、リポジトリの`package-lock.json`から`npm-shrinkwrap.json`を作って依存一式を同梱し、同梱物を`packaging/cli/third-party/inventory.json`と照合し（版・ライセンスの記載・許可リスト）、CLIが読み込まないブラウザ用のビルドを取り除き、ライセンスの無い`symbol-crypto-wasm-node`を本プロジェクトの代わりのパッケージ（`packaging/cli/stub/`）に置き換え、`THIRD_PARTY_NOTICES.md`を作り、ファイル一覧を検証して`dist-cli/`に`npm pack`する（技術者向け文書§2.4）。`--release`は作業ツリーの汚れ、タグ・版の食い違い、`main`に無いコミット、`CHANGELOG.md`の記載の不足（`changelog.mjs`）を拒否する
  changelog.mjs          `build:cli -- --release`が使う`CHANGELOG.md`の検査。その版の`## [<版>] - YYYY-MM-DD`の節（実在する日付）がちょうど1つと、タグ`cli-v<版>`へのリンクの定義（`releases/tag/`か、それで終わる`compare/`）があること、日付が実行の日の翌日より後でないこと、その節が`[Unreleased]`の公開前の文言（「To be released」等）を残していないことを確かめる（TODO-069。`changelog.test.mjs`）
  versioning.mjs         版と変更履歴の検査（TODO-082）。版の付いた文書の冒頭の版・最終更新日と最後の履歴の行の一致、履歴の昇順と日付、英訳の「Translated from」と翻訳の履歴、`todo/`（IDの重複、状態と表、並び順、アーカイブ済みのTODOへの節のリンク、完了の一覧とアーカイブの対応）、パッケージの版の一致。基準のコミットとの差分では、中身が変わった文書の版が上がっていること、コミット済みの履歴の行とアーカイブの行が書き換えられていないことを確かめる。`bumpDocument`は版・最終更新日・履歴の行をまとめて更新する（`versioning.test.mjs`）
  check-versioning.mjs   `npm run check:versioning`。作業ツリー（`--staged`ならgitのインデックス）の追跡対象のファイルに`versioning.mjs`の検査を行う。`--base <コミット>`で差分の検査も行う（CIは直前のコミットかPRの基準と、pre-commitフックはpush済みのコミット〔upstream。無ければ`HEAD`〕と比べ、pushしていないコミットのamendを拒否しない）。追跡対象のシンボリックリンクは読まない
  doc-bump.mjs           `npm run doc:bump -- <文書> <patch|minor|major> "<要約>"`。版を上げ、英訳があれば追随が要ることを示す
  install-hooks.mjs      `npm run hooks:install`（任意、クローンごとに1回）。pre-commitフックと、それが実行する検査のスクリプトを`.git/`に複製して入れる。追跡対象のディレクトリを`core.hooksPath`にすると、checkoutしたブランチが自分のフックを実行させられるため使わない。検査のスクリプトが変わったとき、およびNode.jsを更新したときは、`main`で入れ直す（フックは入れたときの`node`の絶対パスを使い、それが無ければ`PATH`の`node`で動いて入れ直しを案内する。複製が`HEAD`の検査のスクリプトと違えば警告する）
  todo.mjs / todoEdit.mjs `npm run todo`。`todo/`の行の追加・状態の変更・追記・完了（アーカイブへの移動とリンクの付け替え）・中止。結果が`check-versioning`の規則を新たに破るときは書き込まない
  verify.mjs             `npm run verify`。CIの検査を順に実行し、失敗したものの出力の末尾だけを表示する
  review-log.mjs         `npm run review:log`。QA・セキュリティレビューの実施記録に行を加え、文書の版を上げる
  upstream-status.mjs    `npm run upstream:status`。上流待ちのTODOが確かめる、上流のissueの状態とパッケージの版（本文は表示しない）
```

依存の向き: `routes` → `qsl` → `symbol`（サーバー側）。`routes`は認証ミドルウェア（`auth/middleware.ts`）を経由し、`app.ts`がそれを組み立てる。`client/`は`qsl/message.ts`・`qsl/types.ts`・`http/signatureBase.ts`・`http/contentDigest.ts`・`directory/callsign.ts`・`directory/attestation.ts`のみをサーバー側から借用し、それ以外はサーバーから独立している。`qsl`層は`symbol`層の関数シグネチャにのみ依存し、`symbol-sdk`の型を直接扱わない（`qslService.ts`が唯一の橋渡し）。`auth`層は`symbol-sdk`に依存しない（Ed25519検証はNode組み込みの`node:crypto`で行う。§7参照）。`symbol/transactionPayload.ts`も同じ理由で`symbol-sdk`を使わず、署名検証には`auth/ed25519.ts`を再利用する（`symbol`層から`auth`層への唯一の依存）。

## 2. データモデル

### 2.1 QslCardData（`qsl/types.ts`）

外部設計書の[データ定義](../external-design/external-design.md#2-データ定義-qslcarddata)と同一。TypeScriptの`interface`として定義し、JSON化してSYMBOLトランザクションのメッセージに格納する。

### 2.2 QslCardView（`qsl/types.ts`）

`GET /qsl/:hash`のレスポンス形状。`state`は次の3値のいずれか。

| state | 意味 | 判定条件（`qslService.getQslCard`） |
|---|---|---|
| `awaiting_approval` | 承認待ち | `transactionStatus.group` が `unconfirmed` または `partial` |
| `approved` | 承認済み・確定 | `transactionStatus.group` が `confirmed`、かつ確定済みトランザクションがQSLカードの形（§6.4）。形が違えば状態を返さず409 |
| `rejected_or_expired` | 却下または期限切れ | `transactionStatus.group` が `failed` |

## 3. メッセージ変換規約（`qsl/message.ts`）

SYMBOLの転送トランザクションのメッセージは生バイト列である。本システムは先頭1バイトを「マーカーバイト」として使用する。

| マーカーバイト | 意味 |
|---|---|
| `0x00` | 続くバイト列がUTF-8の平文（本システムではQSLカードのJSON） |
| `0x01`（本システムでは未使用） | SYMBOLの慣習で「`MessageEncoder`による暗号化」を示す |

`encodeQslMessage`は `[0x00, ...UTF8(JSON.stringify(data))]` を生成し、`decodeQslMessage`はその逆変換を行う。マーカーバイトが`0x00`以外の場合は例外を送出する（暗号化メッセージのデコードは非対応）。

## 4. SYMBOLトランザクション構築（`client/transactionBuilder.ts`）

構築・署名はCLIクライアント側の処理であり、サーバー（`src/`）はこれらの関数を一切呼び出さない。

| 関数 | 役割 |
|---|---|
| `accountFromPrivateKey(facade, privateKeyHex)` | 秘密鍵から`SymbolAccount`を導出 |
| `buildQslAggregateBonded(...)` | QSLデータを埋め込んだ`transfer_transaction_v1`を**2本**作成し、`aggregate_bonded_transaction_v3`（V1/V2は非推奨のため最新版を使用）にラップして発行局が署名。戻り値は`{payloadJson, hash}` |
| `buildHashLockTransaction(...)` | `hash_lock_transaction_v1`を作成・署名。`mosaic`には通貨モザイクID、`hash`には対象アグリゲートのハッシュを指定 |
| `verifyPendingQslCard(...)`（`client/qslCard.ts`） | 承認前の検証（リスクR9、TODO-032）。2026-11-26に、`createQslAggregate`とともに署名を行わない`client/qslCard.ts`へ移した（TODO-066）。`GET /qsl/:hash/pending`の値と、承認局自身の公開鍵から、`buildQslAggregateBonded`と共通の`createQslAggregate`でアグリゲートを組み立て直し、ハッシュが承認対象と一致し、発行局の署名が正しい場合にのみ`{ok: true, message}`を返す。不一致・不正な値は例外ではなく`{ok: false, reason}`で返す |
| `buildQslApprovalCosignature(...)` | `SymbolFacade.cosignTransactionHash`（静的メソッド）でデタッチドコサインを生成し、`.toJson()`でREST送信用オブジェクトに変換 |

手数料は`calculateTransactionFee(transaction, feeMultiplier, cosignatureCount)`（`symbol-sdk/symbol`が提供）で算出し（QSLアグリゲートは、後から付く交信相手局のコサイン1件分〔`QSL_REQUIRED_COSIGNATURES`〕を含める。ノードはコサインを含む大きさで手数料を判定するため。TODO-033）、`transaction.fee = new models.Amount(fee)`で設定する。デッドラインは、ハッシュロックが`facade.now().addHours(2)`（すぐに確定すればよいため）、アグリゲートが`facade.now().addHours(approvalHours)`である。`approvalHours`は`approvalWindowHours(ハッシュロック期間, network)`で求める（TODO-040）。`network`は`GET /network/params`の`maxApprovalWindowHours`（ノードの`maxBondedTransactionLifetime`から1時間を引いた値）と`blockGenerationTargetSeconds`で、`checkNetworkParams`が正の整数であることを検証する。承認期限は、上限（`maxApprovalWindowHours`と47時間の小さい方）と、ハッシュロック期間（ブロック数×ブロック時間。ブロック時間は`blockGenerationTargetSeconds`と30秒の小さい方）から1時間を引いた時間の、短い方とする。サーバーの値は信用せず、期限を短くする方向にだけ使うためである。承認期限が2時間未満になる場合、CLIは作成を拒否する（サーバーの11項目目の下限は1時間だが、構築から検証までに時間が経つため、境界付近の期限は拒否されうる。分かりやすいエラーで早めに止める）。クライアントの余裕（1時間）は、サーバーの12項目目の余裕（10分）より意図的に大きい。両者が同じだと、端末の時計がわずかに進んでいるだけで常に拒否されるためである。表示する承認期限は、署名したアグリゲートの期限そのもの（`BuiltTransaction.deadline`）から求める。アグリゲートの期限が交信相手局の承認期限そのものであり、ハッシュロックより長くしても、ハッシュロックが切れた時点で承認待ちのアグリゲートは消えるためである。CLIは`create`の出力に承認期限を表示する。`CosignatureJson`型はサーバー側`src/symbol/restClient.ts`の同名の型とは独立に、このファイル内で定義している（クライアントはサーバー専用モジュールをimportしない）。

**承認前の検証を「組み立て直してハッシュを照合する」方式にした理由**: コサインはアグリゲートに埋め込まれた全てのトランザクションへの同意である。そのため承認局は、承認対象がQSLカード以外のもの（例: 承認局の口座から発行局への送金）を含まないことを確かめてからコサインしなければならない。サーバーから受け取ったトランザクションの一覧を読んで判定する方式では、サーバーやノードが一覧を偽れば判定も偽られる。組み立て直す方式なら、アグリゲートの形はクライアント自身が決める（`createQslAggregate`、受信者は承認局自身の公開鍵）。サーバーから受け取る値（発行局の公開鍵・署名・最大手数料・期限・メッセージ）がどう偽られても、ハッシュはクライアントがローカルで計算するため、承認対象と同じハッシュになるのは、承認対象が実際にその形である場合に限られる。ハッシュには`transactionsHash`（埋め込みトランザクションのマークルルート）と`payload_size`が含まれるため、埋め込みトランザクションの追加・変更は必ずハッシュの不一致になる。`buildQslAggregateBonded`と`verifyPendingQslCard`が同じ`createQslAggregate`を使うため、「発行局が作る形」と「承認局が受け入れる形」がずれることはない。

**ハッシュの照合の後の、メッセージの厳密な復号（`src/qsl/message.ts`の`decodeQslMessageStrict`）**: ハッシュの照合は「何に署名するか」を固定するが、「利用者に何を見せるか」は別の問題である。`decodeQslMessage`（参照用）は寛容で、不正なUTF-8を置換文字にし、BOMを黙って除き、重複したキーは後のものを採る。そこで承認時には`decodeQslMessageStrict`を使い、不正なUTF-8・BOM・必須項目の欠落と空の値（空文字列・空白だけ。TODO-035 (7)）・未知の項目・`comment`以外の非ASCII文字を拒否する。さらに、`encodeQslMessage`で符号化し直したバイト列が元と一致することを求め、重複したキーや書式の揺れも排除する。表示では`client/displaySafe.ts`がエスケープを行う（対象は後述）。CLIのエラー出力（`main().catch`）も`displaySafe`を通し、4000文字を超える部分は省く（`cutShort`）。CLI自身のエラーメッセージには、意図して複数行のもの（`resubmit`の案内等）があるため、改行は残す。その代わり、信頼できない文字列は、メッセージに入る箇所で1行にする（TODO-035 (5)）。サーバーのエラー本文は`displaySafeLine`（`displaySafe`に加えて改行もエスケープし、500文字を超える部分は省いて、その文字数を示す）を通し、厳密な復号（`decodeQslMessageStrict`・`decodeCallsignClaimStrict`）は、JSONの解析エラーで解析器のメッセージ（発行局のバイト列を改行ごと引用する）を使わない。`pending`の各行と、`get --format adif`の警告で示す値（`JSON.stringify`で囲み、200文字まで）も同じく1行にする。`pending`は、カードのIDが16進数64桁でない項目を表示せずに読み飛ばす。サーバーやカードから来た値をエラーメッセージに入れる箇所（サーバーのネットワーク名・`GET /network/params`の値・カードの状態・ADIFに変換できない日時）は、`quoted`（`JSON.stringify`した値を`displaySafeLine`で1行にし、200文字まで）を通す。symqsl APIへの要求（`client/apiClient.ts`の`apiRequest`）は、既定で30秒（`GET /qsl/pending`・`GET /callsigns/:callsign`・`GET /callsigns/attestations`は、サーバーがノードへ順に問い合わせるため180秒、`POST /qsl`はハッシュロックの確定を待つため300秒）で打ち切り、応答の本文は1 MiBまでしか読まない。成功の応答の本文が空かJSONでなければ、エラーにする（TODO-058 (5)）。未知の項目名やJSONの解析エラーの抜粋、HTTPのエラー本文など、発行局・サーバー・ノードが制御できる文字列がエラーメッセージに含まれうるためである。CLIは発行局のアドレスと公開鍵も表示し、`fromCallsign`は未検証の自己申告であると明示する（コールサインと鍵の対応はTODO-023）。参照（`GET /qsl/:hash`）では、チェーン上に既にある記録をそのまま返す必要があるため、寛容な`decodeQslMessage`を使い続ける。作成側では、CLIの`create`が署名する前に`assertApprovableQslCardData`（`isQslCardData`と、`decodeQslMessageStrict(encodeQslMessage(data))`）で同じ規則を検証する。承認側だけを厳しくすると、作成はできても誰も承認できないカードが生まれ、ハッシュロックが没収されるためである。続けて`assertQsoDateTimeIsUtc`（`client/cardVerification.ts`。どちらも`client/cli.ts`の`checkedForApproval`から呼ぶ）で、`qsoDateTimeUtc`が実在するRFC 3339のUTCの日時（`YYYY-MM-DDTHH:MM[:SS[.小数]]Z`。`utcInstantMs`）であることを確かめ、そうでなければ署名せずに止まる。`get`はそのようなカードについて、検証する側に受け付けないよう警告する（§6）ため、作れても使えないカードのためにハッシュロックを預けることになるからである（2026-11-27のQA）。`displaySafe`は、一般カテゴリCc・Cf・Zl・Zpの全ての文字（サロゲートペアで表される文字を含む）を、`JSON.stringify`の整形用の改行を除いてエスケープする。

**`buildQslAggregateBonded`が2本の埋め込みトランザクションを持つ理由（重要・セキュリティ上の設計）**: SYMBOLのアグリゲートトランザクションが要求する「必要なコサイン（cosignature）」は、埋め込みトランザクションの**署名者**から決まる。単純な転送トランザクションでは受取人は署名者にならないため、1本目（発行局が署名、QSLデータをメッセージに埋め込んだ発行局→相手局の転送）だけでは、発行局が自分自身の署名だけでアグリゲートの必要署名をすべて満たしてしまい、相手局のコサイン（＝承認）が構造的に不要になってしまう。これは2026-09-13の`security-critic`初回セキュリティレビュー（TODO-011）でCritical指摘として発見された。対策として、**相手局を署名者とする、モザイク無し（無価値）・メッセージ無しの「確認応答」転送（相手局→発行局）を2本目として埋め込む**。これにより相手局がアグリゲートの必須コサイン者に構造的に組み込まれ、「相手局が承認するまで確定しない」という要求仕様（FR-1/FR-2）が実際にオンチェーンで強制される。`client/transactionBuilder.test.ts`でこの構造（2本目の署名者が相手局であること）を検証している。

## 5. ADIF変換（`client/adif.ts`）

CLIクライアント限定の機能（要求仕様書FR-5、TODO-009/TODO-010）。純粋関数のみで構成され、ネットワークI/Oを伴わない。

- `parseAdifRecords(adifText)` — ADIFテキストを`<TAG:LENGTH>VALUE`単位で先頭から走査し、`AdifRecord`（フィールド名を大文字に正規化したオブジェクト）の配列を返す。**`<EOR>`・`<EOH>`はADIF仕様上`:LENGTH`を持たない裸のタグ**であり、実装時に見落として全レコードが0件になるバグを一度作り込んだ（テストで検出・修正済み）。ヘッダー（`<EOH>`より前のフィールド）は破棄する。ヘッダーが無いファイル（先頭が直接`<`で始まる）にも対応する。**`LENGTH`はADIF仕様上バイト数であり、JS文字列の文字数ではない**（日本語等のマルチバイト文字を含む`COMMENT`等で両者は一致しない）。文字数で読み取ると値の境界がずれて後続タグごと壊れうるため、`Buffer.from(adifText, 'utf8')`の`latin1`表現（1バイト=1文字で、タグ構文自体は常にASCIIなので安全）でタグ位置を特定し、値は元のバイト列から`LENGTH`バイトだけ切り出してUTF-8デコードする。`LENGTH`が入力の残りバイト数を超える場合は、サイレントに切り詰めず明確なエラーを送出する（これも上記のバグと同種の「サイレントにレコードが消える」失敗を防ぐため）。`qslCardDataToAdifRecord`側も`value.length`ではなく`Buffer.byteLength(value, 'utf8')`でタグの`LENGTH`を算出する。
- `qslCardDataFromAdifRecord(record, options?)` — ADIFの標準フィールド名から`QslCardData`への対応:
  - `CALL`→`toCallsign`、`STATION_CALLSIGN`（無ければ`options.fromCallsign`、両方無ければエラー）→`fromCallsign`。`CALL`は相手局、`STATION_CALLSIGN`は自局なので取り違えないこと。
  - `QSO_DATE`（YYYYMMDD）＋`TIME_ON`（HHMMまたはHHMMSS、ADIFの日時は仕様上UTC）→`qsoDateTimeUtc`（`YYYY-MM-DDTHH:MM:SSZ`。`TIME_ON`がHHMMなら秒は`00`）。`QSO_DATE`が数字8桁（`^\d{8}$`）でない値、`TIME_ON`が数字4桁か6桁（`^\d{4}(\d{2})?$`）でない値は、切り出すと崩れた日時が署名されるため、エラーにする（`adifDateTimeToIso`。2026-11-27のQA）。その日時が実在するか（2月30日・24時等）は、次の`create`の確認で調べる。
  - `BAND`・`MODE`・`RST_SENT`・`RST_RCVD`→`band`・`mode`・`rstSent`・`rstReceived`。`QslCardData`側は自由文字列でバリデーションを持たないため、取り込み時はADIF標準のバンド表記（例: `"40m"`）をそのまま保持し、本プロジェクトのサンプル表記（例: `"7MHz"`）には変換しない。
  - `MY_GRIDSQUARE`（自局のグリッドロケータ）→`gridLocator`。ADIFの`GRIDSQUARE`（相手局のグリッドロケータ）ではないことに注意（`gridLocator`のドキュメンテーションコメントが「発行局＝自局」を指すため）。
  - `COMMENT`または`NOTES`→`comment`。
  - `FREQ`→`frequencyMhz`（`FREQ`はADIF上、送信局・受信局の区別を持たない項目）。
  - `MY_DXCC`・`MY_CQ_ZONE`・`MY_ITU_ZONE`→`dxccEntity`・`cqZone`・`ituZone`（いずれも任意項目）。`MY_GRIDSQUARE`と同様、ADIFの`MY_`接頭辞付き項目（自局側）を使う——接頭辞無しの`DXCC`・`CQZ`・`ITUZ`は`CALL`と対になる**相手局側**の項目であり、取り違えると実際のDXペディション局が自局のADIFをエクスポートした際に相手局側のエンティティ・ゾーンが自局のものとして記録されてしまう（2026-09-22、`qa-critic`のCritical指摘で発覚・是正）。DXペディション運用でDXCC/ゾーン別の賞への申請時にコールサインからの自動判定では曖昧になりうる（特別記念局・抹消エンティティ・係争地域等）ため、コールサインからの導出は行わず、ADIF側の値をそのまま透過する。通常のQSOでは省略してよい
- `qslCardDataToAdifRecord(data)` — 上記の逆変換。`qsoDateTimeUtc`の秒は省略可（`create`・`get`が受け付ける形）で、秒が無ければ`TIME_ON`はHHMMの4桁、あればHHMMSSの6桁（小数は捨てる。2026-11-27のQA）。ADIF仕様上ヘッダーは省略可（ファイル先頭が`<`ならヘッダー無しと解釈される）なので、単一レコードのエクスポートにヘッダーは付与しない。`BAND`だけは`adifBandFor`でADIFのBand列挙値に変換する（TODO-055。`"7MHz"`のような値は規格外で、ロギングソフトが取り込みを拒むかバンドを失うため。TODO-002の実証で発見）。規則: (1) `band`がADIFのバンド名（大文字小文字を問わない）ならそれ。(2) `band`が単位付きの周波数（`kHz`・`MHz`・`GHz`）なら、ADIF 3.1.4のバンドの下限・上限に入るバンド、無ければ慣用の呼び方の表（`"10MHz"`→`30m`、`"18MHz"`→`17m`、`"24MHz"`→`12m`、`"5MHz"`→`60m`、`"1200MHz"`→`23cm`、`"5600MHz"`→`6cm`、`"135kHz"`→`2190m`）。(3) それでも決まらなければ`frequencyMhz`がバンドの範囲に入るバンド。(4) 決まらなければ`BAND`を出力せず、`get --format adif`が警告する。バンド名の中の空白は無視する（`"70 cm"`）。慣用の呼び方の表には、`"500kHz"`→`560m`、`"220MHz"`→`1.25m`、`"900MHz"`→`33cm`も含む。読み取りの経路はチェーン上のデータを緩く復号するため、文字列でない`band`・`frequencyMhz`は「決まらない」として扱う。`band`と`frequencyMhz`のバンドが食い違う場合も、`get`が警告する（`adifBandForFrequency`）。値が表示可能なASCII文字（0x20〜0x7E、ADIFのString）だけでない項目は出力しない（日本語の`comment`は.adiの形式では書けず〔`COMMENT_INTL`は.adiでは使えない〕、symqslのCLIを通らずに作られたカードの制御文字を端末に出さないため。qa-critic・security-criticの指摘、2026-11-15）。値が文字列でない項目（他のクライアントが作ったカードの数値・配列・オブジェクト。読み取りの経路は緩く復号するため、ありうる）も、文字列に変換せずに同じく出力しない（以前はここで異常終了した。qa-critic、G4のレビューのラウンド2）。出力しない項目の名前は`adifFieldsLeftOut`が返し、`get --format adif`が標準エラー出力に警告する（全項目は`--format adif`無しのJSONで見られる）。

`client/cli.ts`は`create`コマンドで`--qsl-data`の代替として`--adif-file`（＋任意の`--from-callsign`）を受け付け、パース結果が1件でない場合はエラーにする。どちらのファイルも`decodeUtf8Input`（`client/adif.ts`）で読み、UTF-8として不正なバイト列があれば、置換文字に置き換えずに拒否する（先頭のBOMは除く）。ロギングソフトはADIFをShift_JISで書き出すことがあり、寛容に読むと、文字化けした`COMMENT`が署名されて恒久的な記録になり、バイト数のずれで後続の項目も壊れうるためである（qa-critic、G4のレビュー、2026-11-15、High）。エラーのメッセージは、UTF-8への変換（ロギングソフトの出力の設定や`iconv -f SHIFT_JIS -t UTF-8`）を案内する（現行のQSLカードの動作。複数件の記録と照合による確認は、要求仕様書FR-6〔未実装、[TODO-048](../../todo/TODO.md)〕で扱う）。`get`コマンドは`--format adif`で承認済みカードをADIF出力する（未承認の場合はエラー）。

## 6. ユースケース実装（`qsl/qslService.ts`）

### 6.1 `getNetworkParams()`

`networkInfo`から通貨モザイクID・推奨手数料乗数・期限関連の設定値（`getDeadlineLimits`。1時間キャッシュする。単調な時計・壁時計のどちらかで1時間が過ぎるか、壁時計が戻されたら取り直す。単調な時計だけではホストが休止していた時間を数えず、壁時計だけでは戻されたときに古い値を使い続けるため）・メッセージの最大長・ネットワークを並行取得し（最低手数料乗数は`POST /qsl`の検証〔§6.2〕でのみ使う）、`config`のハッシュロック量/期間と合わせて返す。期限関連の設定値からは、`maxApprovalWindowHours`（`maxBondedTransactionLifetime`から1時間を引いた時間数）と`blockGenerationTargetSeconds`を求め、`maxMessageSize`・`network`はそのまま返す。クライアントの`GET /network/params`呼び出しに対応する。ルート（`src/app.ts`）は、接続元IP単位のレート制限（`READS_PER_IP_PER_MINUTE`、`GET /qsl/:hash`・`GET /qsl/:hash/pending`・`GET /transactions/:hash/status`・`GET /balances/:address`と共通のインスタンス）を先に確かめ、次にサーバー全体の上限（`READS_PER_MINUTE`、既定600回/分、同じ5つ〔`GET /transactions/:hash/status`・`GET /balances/:address`を含む〕で共通のインスタンス）を消費する。接続元を多数使い分けても、ノードへの負荷が一定以上にならないようにするためである（security-critic、G6のレビューのラウンド2）。

### 6.2 QSLカードの作成（`validateQslSubmission`・`relayQslCard`）

クライアントが既に構築・署名した`signedHashLockPayload`・`signedAggregatePayload`と、それぞれのハッシュを受け取るだけで、サーバー側でのトランザクション構築・署名・アカウント導出は行わない。

作成処理は、検証（`validateQslSubmission`）と中継（`relayQslCard`）の2つの関数に分かれている。ルートハンドラは、検証を通過した後でだけ同時実行数の枠を取り、枠の中で中継を呼ぶ。こうすることで、検証で拒否されるリクエストが枠を占有することはない。

0. `validateQslSubmission`は、受け取った値の整合性を検証する（リスクR7、TODO-015）。検証項目は[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)の15項目で、1つでも満たさなければ`InvalidQslSubmissionError`（`status`=400）を送出し、どのトランザクションもアナウンスしない。検証は2段階である。まず`assertQslSubmissionShape`が、プロセス存続中キャッシュする値（`QslNetworkContext`: ジェネレーションハッシュシード・通貨モザイクID・メッセージの最大長・ネットワーク。`currentQslNetworkContext`）だけで、ハッシュ・署名・ハッシュロックの対象と通貨モザイク・カードの形・署名者・`keyid`を確かめる（ノードへの都度の問い合わせ無し）。通過したら、ルートハンドラが渡す`beforeNodeQueries`を呼ぶ（サーバー全体の受付数の上限`QSL_CREATIONS_PER_MINUTE`を消費し、超えれば`RateLimitError`〔429〕を送出する）。その後に`currentSubmissionContext`で`SubmissionContext`を用意し（最低手数料乗数〔`/network/fees/transaction`〕、ネットワーク時刻〔`/node/time`〕、ハッシュロックの状態〔`/transactionStatus`〕の読み取りの問い合わせが3回発生する）、`assertConsistentQslSubmission`で残りの項目（8項目目の量・期間、9〜13項目目）を確かめる（`assertConsistentQslSubmission`は最初に`assertQslSubmissionShape`をもう一度呼ぶ）。形の不正なリクエストや別のネットワーク向けのリクエストが、ノードへの問い合わせと全体の枠を使わないようにするためである（security-critic、G6のレビュー、2026-11-15、High。TODO-035の(1)・(8)）。ハッシュ算出・署名検証は`symbol/transactionPayload.ts`が行う。これは`symbol-sdk`の`SymbolFacade.hashTransaction`・`verifyTransaction`と同じバイト範囲（アグリゲートは`transactionsHash`までで、v3以降は`payload_size`を含む。埋め込みトランザクションとコサインは含まない）を、`node:crypto`のSHA3-256とEd25519で再実装したものである。SDKとのずれは、`symbol/transactionPayload.test.ts`が実際のSDKで構築したトランザクションと突き合わせて検出する。ジェネレーションハッシュシードは`networkInfo.getGenerationHashSeed`がノードの`/network/properties`（`network.generationHashSeed`）から取得し、プロセス存続中キャッシュする。8〜12項目目の比較対象（通貨モザイクID、`config`のハッシュロック量・期間、ノードの`/network/fees/transaction`から都度取得する最低手数料乗数、ノードの`/node/time`から都度取得するネットワーク時刻、ノードの`/network/properties`から取得し1時間キャッシュする期限関連の設定値〔`getDeadlineLimits`。古い値は保証金の没収につながるため、プロセスの存続中ではなく1時間ごとに取り直す〕）と合わせて`SubmissionContext`にまとめて`assertConsistentQslSubmission`に渡す（テストでは`createApp`の`submissionContextProvider`で差し替えられる。差し替え関数は申請の内容を引数に受け取る）。13〜15項目目は`assertQslAggregateShape`が、`transactionPayload.embeddedTransactions`でアグリゲートv3の埋め込みトランザクション（署名者・種別・バージョン・ネットワーク・宛先アドレス・モザイク数・メッセージ）を読み取って確かめる。`embeddedTransactions`は、各埋め込みトランザクション（パディングを除く）のSHA3-256から`symbol-sdk`の`MerkleHashBuilder`と同じ方法でマークルルートを計算し、署名の対象である`transactionsHash`と一致することを確かめる（埋め込みトランザクションはアグリゲートのハッシュ・署名に直接含まれないため、照合が無いと署名後に差し替えられる）。予約フィールドとパディングが0であること、`payload_size`の後ろに何も無い（まだコサインが付いていない）ことも確かめる。アグリゲート自体・埋め込みトランザクション・宛先アドレスのネットワークの識別バイトは、`SubmissionContext.network`（`networkInfo.getNetworkIdentifier`）から求めたバイト（testnet 0x98、mainnet 0x68）と一致しなければならない。13項目目の手数料は、ペイロードの大きさにコサイン1件分（`COSIGNATURE_SIZE`=104バイト）を加えた大きさで判定する（TODO-033）。宛先アドレスは`symbol/address.ts`で公開鍵から算出して比較する。メッセージの最大長は`networkInfo.getMaxMessageSize`（`plugins.transfer.maxMessageSize`、無ければ1024、形式が不正なら取得を失敗させる）から取得する。`SubmissionContext.hashLockConfirmed`は、`/transactionStatus`でハッシュロックが確定済みと分かった場合に`true`となり（404は未知として`false`）、このとき10項目目（ハッシュロックの期限）と、8項目目の量・期間とこのサーバーの設定との比較、9項目目（ハッシュロックの手数料）を確かめない（再送、TODO-036。確定済みのハッシュロックは変えられず、別の設定のサーバーへの再送を妨げないため。security-criticラウンド3の指摘）。12項目目は、このサーバーの設定ではなく、ハッシュロック自体に書かれた期間を使う。`assertConsistentQslSubmission`は、両ペイロードの署名者の公開鍵を返す。署名者と、リクエスト署名の`keyid`との照合（7項目目）は、ルートハンドラが`req.auth`（署名検証済みの場合のみ設定される）から`expectedSignerPublicKey`を渡したときだけ行う。
1. `relayQslCard`は、ハッシュロックを`announceTransaction`でアナウンスし、`waitForConfirmation`で確定を待つ（既定タイムアウト60秒、4秒間隔でポーリング。期限は単調な時計で測る。壁時計で測ると、時計が進められたとき、ロックがまだ確定しうるのに待つのをやめてしまうため）。Symbol REST Gatewayへの各リクエストには10秒のタイムアウトがある（`restClient.ts`）。アナウンスがタイムアウト・`429`・`5xx`・接続の切断（undiciの`TypeError: fetch failed`）になっても、ノードには届いている可能性があるため中断せず、ポーリングに進む（`isTransientNodeError`）。ポーリング中の404（アナウンス直後で、ノードがまだそのハッシュを把握していない）・タイムアウト・`429`・`5xx`・接続の切断は「まだ確定していない」とみなし、60秒の期限まで問い合わせを続ける（TODO-034・TODO-038）。ここで中断すると、アナウンス済みのハッシュロックが確定しても、アグリゲートがアナウンスされず、ハッシュロック量が没収されるためである。`failed`の状態とその他のエラーでは直ちに中断する。
2. アグリゲートボンデッドを`announcePartialTransaction`でアナウンスする。ここからはハッシュロック量が拘束されているため、一時的な失敗（`isTransientNodeError`。タイムアウト・`429`・`5xx`・接続の切断）は2秒間隔で、合計3回まで試みる（テストでは間隔を`retryDelayMs`で短縮できる）。ハッシュロックのアナウンスが受け付けられた後（またはタイムアウト・`429`・`5xx`・接続の切断で、届いた可能性がある場合）の失敗（確定待ちの失敗を含む）は、すべて`AggregateRelayError`（`status`=502）にする。ハッシュロックのアナウンス自体への一時的でない`4xx`は、何もロックされていないため、そのまま返す。確定待ちで`TransactionFailedError`になった場合は、`/transactionStatus`をもう一度確かめ、確定していればアグリゲートのアナウンスに進む（別のサーバーからの再アナウンスと確定が重なると、確定済みのハッシュに失敗の状態が記録されうるため。security-criticラウンド3の指摘）。`4xx`をそのまま返すと、クライアントが「何もアナウンスされていない」と誤解して保存ファイルを消しうるためである。メッセージは、再送で完了できる場合（確定を確認できなかった、一時的な失敗が続いた）は再送（CLIの`resubmit`）を促し、できない可能性が高い場合（ノードがハッシュロックの`failed`〔`TransactionFailedError`〕を報告した、ノードまたは前段のプロキシがアグリゲートを拒否した）はその旨を示す。CLIは、どの場合も保存ファイルを残す。再送では、ルートハンドラが`validateQslSubmission`の返す`hashLockConfirmed`を`relayQslCard`に渡し、確定済みのハッシュロックは再アナウンスも確定待ちもしない（TODO-036。期限切れのハッシュロックを再アナウンスすると、確定済みのハッシュについてノードが失敗の状態を記録しうるため。security-criticラウンド2の指摘）。
3. `{aggregateTransactionHash, hashLockTransactionHash}`（入力でクライアントから受け取った値をそのまま）を返す。

`src/routes/qsl.ts`のハンドラは、検証の後、次の順で処理する。

1. 処理中のハッシュロックのハッシュ（大文字に正規化）を集合で保持し、同じハッシュのリクエストが処理中であれば`ConflictError`（409）を返す。同じ申請を繰り返し送ることで、同一の確定待ちを重複させ、枠を埋めることを防ぐ。集合からの削除は`finally`で行う。
2. `relayQslCard`の呼び出しを、2つの`ConcurrencyLimiter`（`routes/concurrencyLimiter.ts`）で二重に包む。外側のキーは接続元（`clientKey(req)`。§7.5。全体の上限`MAX_CONCURRENT_QSL_CREATIONS`、キーごとの上限`MAX_CONCURRENT_QSL_CREATIONS_PER_IP`、既定2）、内側のキーは`validateQslSubmission`が返した署名者の公開鍵（全体の上限`MAX_CONCURRENT_QSL_CREATIONS`〔既定10〕、キーごとの上限`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`〔既定2〕）である。どちらかが上限に達していれば、`relayQslCard`を呼ばずに`ServiceUnavailableError`（503、`Retry-After: 30`）を返す（内側の`tryRun`の結果を、そのまま外側の`tryRun`の結果として返す。外側・内側のどちらかの結果が`undefined`なら、枠が取れなかったとして503にする）。新しい署名の鍵は費用をかけずに作れるが、接続元IPはそうではないため、署名者ごとの上限に加えて接続元IPごとの上限を設ける（security-critic、G6のレビュー、2026-11-15）。

上限を超えた分を待ち行列に入れないのは、待ち行列自体が新たな資源消費の経路になるためである。これらの上限はレート制限（§7.5、呼び出し元ごと）とは独立している。全体の上限は、多数の呼び出し元からの確定待ちがサーバー全体で積み上がることを防ぐ。署名者ごと・接続元IPごとの上限は、1つのアカウント・1つの接続元が全体の枠を占有することを防ぐ。これらの上限の設定値は、レート制限・リプレイ許容時間・チャレンジ有効期限の設定値と同じく、起動時に正の整数であることを検証する（`config.ts`の`positiveIntegerEnv`）。不正な値で上限が無効にならないようにするためである。また`HASH_LOCK_DURATION_BLOCKS`がCLIの既定の許容範囲（1440〜5760ブロック、§6.5）の外にある場合は、起動時に警告を出す。待機時間（60秒・4秒間隔）は変更していない。ハッシュロックの確定には少なくとも1ブロック（約30秒）かかるため、短縮すると正常なリクエストが失敗するからである。

**設計上の注意**: ハッシュロックが確定する前にアグリゲートボンデッドをアナウンスすると、ノードに拒否される（SYMBOLの仕様）。そのため手順1・2の順序を変えてはならない。

### 6.3 `approveQslCard(cosignature)`

クライアントが既に構築・署名した`cosignature`を`announceCosignature`でアナウンスするのみ。承認対象の内容の検証は、コサインを構築する前にCLIクライアントが行う（§4の`verifyPendingQslCard`、§6.6、リスクR9、TODO-032）。サーバー側では承認対象の内容を検証しない。サーバーが検証しても、利用者の資金を守る判断をサーバーに委ねることになるためである。

`src/routes/qsl.ts`のハンドラは、アナウンスの前に次の順で確かめる（[外部設計書 3.4節](../external-design/external-design.md#34-post-qslhashapprove--qslカードの承認)）。

1. `requireCosignature`（`routes/validation.ts`）が形式を確かめ、`{version, signerPublicKey, signature, parentHash}`の4項目だけから新しいオブジェクトを作り直す（`version`は1〜20桁の10進数の文字列。リクエストのその他の項目はノードへ中継しない）。`cosignature.parentHash`が`:hash`パスパラメータと一致することも確かめる。
2. `signature`が、`signerPublicKey`による`parentHash`（32バイト）へのEd25519署名として正しいことを`src/auth/ed25519.ts`で確かめる（正しくなければ`ValidationError`、400）。不正なコサインが、ノードへの問い合わせと全体の枠を使わないようにするためである。
3. リクエスト署名が検証済み（`req.auth`がある）場合は、`signerPublicKey`が`keyid`と一致することを確かめる（一致しなければ400）。
4. サーバー全体の受付数の上限（`QSL_APPROVALS_PER_MINUTE`、既定60回/分）を消費する（超えれば429）。

### 6.4 `getQslCard(aggregateTransactionHash)`

`getTransactionStatus`の結果で分岐し、`confirmed`の場合のみ`getConfirmedTransaction`で本体を取得して`extractConfirmedQslCard`で検証・デコードする。`extractConfirmedQslCard`は、確定済みトランザクションが§4の`createQslAggregate`と同じ構造であることを確かめる（外部設計書3.5節の条件(1)〜(5)）。アグリゲートボンデッドであること、埋め込みがちょうど2本の転送でモザイクを送らないこと、メッセージ付きの1本（QSLデータ）の署名者がアグリゲートの署名者S（発行アカウント）で宛先がもう1本の署名者R（承認アカウント）のアドレスであること、メッセージ無しの1本（確認応答）の署名者RがSと異なり宛先がSのアドレスであること。2本は**役割で区別**する（固定位置を仮定しない）。アグリゲートと2本の転送の`network`の値は、サーバーのノードのネットワーク（`getNetworkIdentifier`）のバイト（メインネット104、テストネット152）と一致しなければならない。アドレスは`symbol/address.ts`で公開鍵から算出し（ネットワークバイトは同じくノードのネットワークのものを使う。以前はQSLデータの宛先アドレスの先頭バイトを使っていた。TODO-064 (6)）、REST Gatewayが返す表記が16進（48桁）・base32（39文字）のどちらでも比較できるよう正規化する。満たさない場合は`NotAQslCardError`（409）を送出する。この検証が無いと、1つのアカウントだけで、QSLカード風の転送を1本含むアグリゲート（コンプリートを含む）を確定させ、「承認済み」と表示させることができた（TODO-031のセキュリティレビュー指摘、High）。Rが確定済みアグリゲートの埋め込みの署名者であることからRのコサインはコンセンサスが保証するため、コサイン一覧は確かめない。結果の`QslCardView`には`issuerPublicKey`（S）・`approverPublicKey`（R）・`network`・`messageHex`（QSLデータのメッセージの生のバイト列。検証する側が厳密な規則を自分で適用するため。16進数でなければ409。TODO-064 (1)）を含める。メッセージの復号は寛容な`decodeQslMessage`を使う（読み取り経路は承認時の厳密な規則を課さず、チェーン上の内容をそのまま返す）。ただし、復号に失敗した場合や`isQslCardData`の型を満たさない場合は409とする（502や、型を満たさない`data`を「承認済み」として返さないため。security-criticラウンド2の指摘）。

### 6.5 CLIの支出上限チェック（`client/spendingLimits.ts`）

`client/cli.ts`の`create`は、`GET /network/params`のレスポンスを信用せずに検証する（リスクR8、TODO-016）。検証は2段階で、どちらで止まってもサーバーには何も送信しない。

1. `checkNetworkParams`は、トランザクションを構築する前に、各フィールドの型・形式（10進数の非負整数、小数点以下6桁までのXYM量）を検証する。そのうえで、ハッシュロック量を上限と、期間を上限・下限と比較する。XYM量は浮動小数点演算を使わず、10進数の文字列からマイクロXYMの`bigint`へ正確に変換する。
2. `assertTotalFeeWithinLimit`は、トランザクションを構築・署名した後、送信の前に、ハッシュロックとアグリゲートの手数料の合計（`BuiltTransaction.fee`）を上限と比較する。手数料はトランザクションのサイズに依存するため、構築前の手数料乗数だけでは正確に判定できない。
3. `checkNetworkParams`は、最初に`assertServerNetwork`で、サーバーの`network`が利用者の選んだネットワーク（`--network`／`SYMQSL_NETWORK`、既定`testnet`）と一致することを確かめる（`network`の無いサーバーは、どちらのネットワークでも拒否する。以前は`testnet`とみなしていた。TODO-064 (7)）。`approve`・`pending`・`resubmit`・`claim`・`lookup`・`register`・`get`・`outbox`・`attest create|cosign|revoke|check`も、`assertServerNetwork`を直接呼ぶ（読み取りのコマンドは`client/commands/common.ts`の`checkServer`を通して）（`get`は、別のネットワークのカードを、利用者が選んだネットワークのカードとして示さないため。2026-11-22、検証手順書のqa-criticの指摘）。また、`maxMessageSize`は1024を上限とし（サーバーは制限を厳しくする方向にだけ影響できる）、`create`は`assertQslMessageFits`（`src/qsl/message.ts`）で符号化後のメッセージのバイト数をこれと比較する。

上限の既定値は`DEFAULT_SPENDING_LIMITS`で定める。手数料の合計は1 XYM（アグリゲートとハッシュロックの合計サイズは、コサインを含めない場合〔CLIが手数料を計算する基準と同じ〕、最小のQSLカードで約0.66KB、メッセージ上限〔1024バイト〕近くまでコメントを書いたQSLカードで約1.54KBである。1 XYMに収まる手数料乗数は、前者でおよそ1500まで、後者でおよそ650までであり、通常の推奨値〔100前後〕を大きく上回る）、ハッシュロック量は10 XYM（SYMBOLがアグリゲートボンデッド1件に要求する額）、期間の上限は5760ブロック（ネットワークの最大ロック期間、約48時間）、期間の下限は1440ブロック（約12時間）である。下限は、交信相手局が承認する前にハッシュロックが期限切れとなり、ロックしたXYMが没収されることを防ぐ。CLIの`--max-fee-xym`・`--max-hash-lock-xym`・`--max-hash-lock-duration-blocks`・`--min-hash-lock-duration-blocks`で変更できる。超過時は`SpendingLimitError`で終了する。確認プロンプトで続行させる方式は採らない。対話の無いスクリプトからの実行でも、上限を超える支出が起こらないようにするためである。

### 6.6 `getPendingQslCard(aggregateTransactionHash)`

`GET /qsl/:hash/pending`（[外部設計書 3.8節](../external-design/external-design.md#38-get-qslhashpending--承認待ちのqslカードの確認情報)）に対応する。`restClient.getPartialTransaction`でノードの`/transactions/partial/{hash}`を取得し（部分トランザクションプールに無ければノードの404がそのまま返る）、承認局のCLIが検証に使う項目（発行局の公開鍵・署名・最大手数料・期限・メッセージ）だけを取り出して返す。

- 埋め込みトランザクションが2本で、メッセージ付きが1本でなければ`NotAQslCardError`（`status`=409）を送出する。メッセージの有無は`extractConfirmedQslCard`と同じく、`message`フィールドが無いか空文字列なら「無し」とみなす。
- Symbol REST Gatewayへのリクエストは、`restClient.ts`で一律10秒のタイムアウトを設けている（`AbortSignal.timeout`）。
- 各項目の形式（16進数、10進数）を検証し、ノードの応答が想定外の形式なら`Error`（502）とする。16進数の項目は大文字に正規化する。
- これはあくまで粗い形の確認であり、承認してよいかの判断はクライアントの`verifyPendingQslCard`が行う（§4）。
- ルートは、接続元IP単位のレート制限（`READS_PER_IP_PER_MINUTE`、`GET /network/params`・`GET /qsl/:hash`・`GET /transactions/:hash/status`・`GET /balances/:address`と共通のインスタンス）を先に確かめ、ハッシュの形式を検証した後に、サーバー全体の上限（`READS_PER_MINUTE`、同じ5つ〔`GET /transactions/:hash/status`・`GET /balances/:address`を含む〕で共通のインスタンス）を消費する（形式の不正なリクエストは全体の枠を消費しない）。

### 6.7 `listPendingQslCards(address)`

`GET /qsl/pending`（[外部設計書 3.9節](../external-design/external-design.md#39-get-qslpending--自分宛ての承認待ちqslカードの一覧)）に対応する（TODO-040）。`restClient.listPartialTransactions`でノードの`/transactions/partial?address=…&pageSize=20&pageNumber=…&order=desc`を、最大3ページ取得する（ページが20件に満たなければそこで止める）。各要素の`meta.hash`（64桁の16進数のものだけ）について、`getPendingQslCard`を5件ずつ`Promise.allSettled`で並行して呼び、成功したものだけを返す（ノードが`pageSize`を守らなくても、1ページあたり20件で打ち切る）。QSLカードの形でないもの（`NotAQslCardError`）とプールから消えたもの（404）は黙って読み飛ばし、それ以外の理由で取得に失敗したものは読み飛ばしたうえで`truncated: true`にする（そのカードが自局宛てだった可能性を否定できないため）。3ページ目も20件で埋まっていた場合も`truncated: true`を返す。

ルートは、接続元IP単位の`FixedWindowRateLimiter`（`PENDING_LIST_PER_IP_PER_MINUTE`、既定5回/分）、サーバー全体の`FairShareRateLimiter`（`PENDING_LIST_PER_MINUTE`、既定20回/分。§7.5）、`ConcurrencyLimiter`（全体4件、接続元IPあたり1件、超過時は503）で負荷を抑える。順序は、接続元IP単位の上限、`address`の形式の検証、同時実行の枠の確保、全体の上限の消費である（全体の上限は枠の中で消費するため、不正な`address`のリクエストと503になるリクエストは消費しない。接続元IP単位の上限を全体の上限より十分小さくして、1つの接続元が全体の枠を使い切れないようにする。TODO-043）。接続元のキーは`clientKey(req)`（§7.5）で、リバースプロキシの配下では`TRUST_PROXY`（Expressの`trust proxy`）の設定が必要である。`/pending`のルートは、`/:hash`より前に登録する（後に登録すると`pending`がハッシュとして扱われるため）。

CLIの`pending`コマンドは、公開鍵からアドレスを導出してこのエンドポイントを呼ぶ。返ってきた各カードに`approve`と同じ検証（`verifyPendingQslCard`と`decodeQslMessageStrict`）を行い、通過したものだけを、発行局のアドレス・承認期限・QSO内容とともに表示する。通過しないものは承認できない旨を表示し、`truncated`の場合は一覧が不完全でありうる旨を警告する。自局が発行したカード（署名者が自局）は表示しない。発行局やサーバーが制御できる文字列を含むため、出力は標準出力・標準エラー出力とも`displaySafe`を通す。

### 6.8 コールサインの対応表の第1段階（`src/directory/`・`client/callsignResolution.ts`、TODO-049）

[設計検討書](../architecture/design-study-log-matching-and-directory.md) 3章のうち、自己申告（3.3節）と、自己申告だけによる`create --to-callsign`の解決（3.6節の、証明が無い場合の行）を実装する。第三者による証明（3.4・3.5節）は§6.10で実装した（2026-11-22）。信用する証明者が無ければ、解決した公開鍵は常に「未検証」である。

- **`directory/callsign.ts`**（`client/`と共有、純粋関数、`symbol-sdk`非依存）: 正規形`canonicalCallsign`（英字と数字だけ、両方を含む3〜16文字。英小文字だけを大文字にし、全角や他の文字体系の文字は拒否する）、基本のコールサイン`baseCallsign`（判断事項D3の規則。`/`で区切った最大3つの部分のうち、数字の後に英字で終わる完全なコールサインで正規形のものを候補とし、1つならそれ、複数なら最も長いもの。同じ長さで並べば`undefined`で、自動の照合・解決をしない。テスト用の例は`callsign.test.ts`）、`metadataKey`（`symbol-sdk` v3の`metadataGenerateKey`と同じ算出。`callsign.test.ts`が照合する）、自己申告の値の符号化と厳格な復号（`decodeCallsignClaimStrict`。項目は`type`・`network`・`callsign`のちょうど3つで、再符号化で同じバイト列になること）。
- **`symbol/transactionPayload.ts`**: 埋め込みのアカウントメタデータ（種類`0x4144`）を`kind: 'accountMetadata'`として読む（記録先のアドレス、キー、値の長さの差分〔符号付き16ビット〕、値）。
- **`directory/directoryService.ts`**: `assertCallsignClaimSubmission`が、[外部設計書 3.10節](../external-design/external-design.md#310-post-callsignsclaims--コールサインの自己申告未検証)の7項目を検証する（比較に使う値は`ClaimSubmissionContext`として注入でき、テストではノードに接続しない）。検証は2つに分かれる。`assertCallsignClaimShape`は、キャッシュ済みの生成ハッシュシードとネットワーク（`ClaimNetworkContext`）だけで、手数料と期限以外をすべて確かめる。`assertClaimFeeAndDeadline`は、その都度取得する最低手数料乗数・ノード時刻と、キャッシュ済みの`maxTransactionLifetime`（`ClaimTimingContext`）で、手数料と期限を確かめる。`relayCallsignClaim`は検証済みのものを`PUT /transactions`でアナウンスするだけで、確定を待たない。`lookupCallsign`は、ノードの`/metadata?scopedMetadataKey=…&metadataType=0&pageSize=100`の1ページを読み、記録元と記録先が同じで、値が厳格に復号でき、コールサインとネットワークが一致するものについて、`/accounts/{address}`で公開鍵を取得し、公開鍵から導出したアドレスが一致するものだけを返す（最大10件。超えた場合、100件を読み尽くした場合、未登録〔404〕以外の理由で公開鍵の取得に失敗した場合は`truncated`）。ノードの応答の形は信用せず、オブジェクトでない要素は読み飛ばす。`/accounts/{accountId}`はアドレスをbase32でしか受け付けない（16進数には`409`を返す）ため、`address.ts`の`addressHexToBase32`で変換して問い合わせる。
- **`routes/callsigns.ts`**: `POST /callsigns/claims`（リクエスト署名のミドルウェアを通す。最初に接続元IP単位のレート制限〔`CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`、既定3。全体の上限より十分小さくする〕を確かめ、`assertCallsignClaimShape`を通ったものだけがサーバー全体の受付数の上限〔`CALLSIGN_CLAIMS_PER_MINUTE`〕を消費し、その後に手数料と期限のためにノードに問い合わせる）と`GET /callsigns/:callsign`（接続元IP単位とサーバー全体〔`CALLSIGN_LOOKUP_PER_MINUTE`〕のレート制限。正規形でないコールサインは`400`で、全体の枠を消費しない）。
- **`client/transactionBuilder.ts`の`buildCallsignClaimTransaction`**: 署名者1者のアグリゲートコンプリート（期限2時間）に、自局のアドレスを記録先とする新規のアカウントメタデータ1本を入れて署名する。
- **`client/callsignResolution.ts`**: `checkedClaims`がサーバーの応答の各要素を手元で確かめ直す（公開鍵の形式、公開鍵から導出したアドレスとの一致、値の厳格な復号、コールサインとネットワークの一致。重複する公開鍵は1つにまとめ、通らなかった件数を返す）。`resolveFromClaims`は、申告がちょうど1件で一覧が不完全でない場合だけ`unverified`、0件なら`none`、それ以外は`ambiguous`とする。
- **`client/knownCallsigns.ts`**: 利用者が過去に受け入れた、コールサインごとの公開鍵の記録（初回の利用時に信用する方式）。既定の場所は`$XDG_CONFIG_HOME/symqsl/known-callsigns-<network>.json`（未設定なら`~/.config/symqsl/`）で、`SYMQSL_KNOWN_CALLSIGNS_FILE`を設定した場合は、その値の末尾に`.<network>`を付けたファイルを使う（ネットワークごとに別のファイル）。シンボリックリンク、所有者が本人でないファイル、グループ・他人が書き込めるファイル、そのようなフォルダにあるファイルは読まずに拒否する（フォルダの確認は、ファイルがまだ無いときにも行い、1回目だけ通って2回目から拒否される事態を避ける。開いたファイル記述子で確かめ、確認と読み込みの間の置き換えを防ぐ。Windowsでは権限の表示が当てにならないため、所有者と権限の確認は行わず、シンボリックリンクの拒否だけになる）。公開の情報だけを持ち、所有者だけが読み書きできる権限（`0600`）で、一時ファイルからの置き換えにより書く。
- **`client/cli.ts`**: `claim <callsign>`は、自局の申告が既にあれば何もせず、他のアカウントの申告があれば知らせ、手数料の上限（`--max-fee-xym`）を確かめ、確認（`--yes`で省略）を経て送る。`lookup <callsign>`は、`baseCallsign`で基本のコールサインにしてから一覧を表示する。`create --to-callsign <callsign>`は、カードの`toCallsign`の基本のコールサインと一致することを確かめて解決する。秘密鍵は解決より前に読む（`claim`・`approve`と同じく、鍵の入力欄→y/Nの確認の順にそろえる。TODO-054。逆の順序だと、利用者がy/Nの確認〔入力が表示される〕で鍵の入力欄を待って迷い、鍵を貼るおそれがあった。TODO-002の実証で発見）。宛先の指定の誤り（`recipientFlagsError`）とコールサインの形式は、鍵を読む前に確かめる。`claim`は、確認の前に、サーバーが報告する残高（`GET /balances/:address`）が手数料に足りるかを確かめ、足りなければ何も送らずに止める（`assertBalanceCovers`、`client/chainStatus.ts`）。アナウンスの後は、トランザクションの状態（`GET /transactions/:hash/status`）を15秒ごとに最大2分問い合わせ、確定（`confirmed`）か拒否（`failed`）で待つのをやめる（`pollUntil`・`announcedOutcome`。アナウンスは確定ではなく、残高不足などでノードが拒否しても、以前は`announced`としか分からなかった。TODO-054・TODO-058 (1)）。拒否なら、サーバーの報告としてノードの状態のコードと、よくあるコードの説明（`failureHint`）を表示して終了コード1で終わる。サーバーが報告する状態は、`create`のやり直しを勧める根拠には使わない（偽りの「拒否」で2つ目のハッシュロックを預けさせうるため。`claim`のやり直しは、新規の記録しか受け付けられないため、既に確定していればノードが拒否し、手数料もかからない）。問い合わせはサーバーの読み取りの枠を使い、`429`を受けたらすぐ待つのをやめる。1回の問い合わせは15秒で打ち切る。`404`（ノードがまだハッシュを知らない）は「まだ」とみなす。状態はサーバーが報告するものであり、表示もそれを前提にする。`create`・`approve`・`claim`・`resubmit`・`register`は、署名に使うアカウントのアドレスを表示する（`resubmit`・`register`はTODO-058で追加）。メインネットで、鍵を環境変数から読んだ場合（`keyComesFromEnvironment`）、`create`は署名するアカウントの確認を求める（`--recipient-public-key`だけの`create`は確認なしにハッシュロックを預けるため。TODO-058 (3)）。端末があれば、そのアドレスで署名してよいかを尋ねる。端末が無ければ（スクリプトのほか、mintty、`-t`の無い`ssh`・`docker run -i`等）、黙って進まずに拒否し、`--expect-account <アドレス>`で事前に指定するよう求める（security-criticの指摘）。`--expect-account`を指定した場合は、どのネットワークでも、署名するアカウントと一致しなければ拒否する。判断は純粋関数`mainnetAccountDecision`（`client/signingAccount.ts`）で行う。`create`は、署名の後・送信の前に、残高がハッシュロック量と2つの手数料の合計に足りるかを確かめる（TODO-058 (2)）。サーバー側（`src/routes/chain.ts`・`src/symbol/chainReads.ts`）は、`GET /transactions/:hash/status`ではノードの`/transactionStatus/:hash`から形の決まった項目（`group`は4種のいずれか、`code`は英数字と`_`の100文字以内、`height`は10進数）だけを返し、`GET /balances/:address`ではアドレスを16進数に正規化してからbase32でノードの`/accounts/{address}`を読み、通貨モザイク（`getCurrencyMosaicId`）の量だけを合計する（ノードの`404`は残高0）。どちらも、接続元IP単位の読み取りの枠を先に、入力の形式を確かめた後にサーバー全体の枠を消費する。ノードのエラーは、その本文やパスを返さず、`404`は固定の文の`404`、それ以外は`502`にする（認証の要らない安い読み取りのため。security-criticの指摘）。`--to-callsign`とカードの`toCallsign`の食い違い（`toCallsignMismatch`）は、鍵を読む前に確かめる（TODO-058 (4)）。`create`は、送信中に中断（SIGINT）されると、サーバーが処理を続けハッシュロックが既に預けられている可能性があるため、`create`をやり直さず`get`で状態を確かめ、必要なら`resubmit`で送り直すよう案内し、終了コード130で終わる。`unverified`の場合は、アドレスと公開鍵、未検証であること、過去に受け入れた鍵と同じかどうかを表示し、対話での同意か`--accept-unverified`を要する（`--yes`はこの確認を省略しない。`create`は`--yes`を受け付けない）。過去に受け入れた鍵と異なる鍵に解決した場合は、`--accept-unverified`があっても拒否し、相手局に確かめたうえで`--recipient-public-key`で指定するよう求める。メインネットでは、`--accept-unverified`は過去に受け入れた鍵の再利用にだけ効き、初めての鍵には対話での同意を求める（端末が無ければ拒否）。`--recipient-public-key`で指定した鍵が申告の中にある場合も記録の対象とする（鍵が正当に変わった場合の受け入れ直し）。記録は、カードの送信が成功し、結果を表示した後にだけ行う。記録に失敗しても、送信は成功したと警告するだけにする（失敗に見えると、利用者が`create`をやり直し、同じ交信に2つ目のハッシュロックを預けてしまうため）。判断の部分は純粋関数`decideRecipient`（`callsignResolution.ts`）にあり、テストで各分岐を確かめる。ネットワークの設定の確認は、解決より前に行う。`--recipient-public-key`と併用した場合は、指定した鍵を使い、申告の中に無ければ警告する。サーバー・申告者が制御できる文字列は`displaySafe`を通して表示する。

### 6.9 承認期限の案内（`client/approvalNotice.ts`・`client/cli.ts`、TODO-060）

承認期限の運用ルール（[エンドユーザ向けの文書](../user-guide/user-guide.md)§6、公開基準G3）を、利用者が実際に読むCLIの表示で伝える。

- `create`・`resubmit`は、サーバーの`202`の後、`reportSent`で結果（標準出力のJSON。サーバーの応答を含むため`displaySafe`でエスケープする）を出す。サーバーが報告したカードのIDが手元で署名したものと違えば警告し、手元のIDを使うよう案内する。署名済みの申請のファイル（`symqsl-submission-<ID>.json`）は削除せず、別のサーバーまたはブロックエクスプローラーでカードが承認済みと確認できるか承認期限が過ぎるまで残すよう、また`get`でカードが見つからなければ`resubmit`で新たなハッシュロック無しに完了できることを、標準エラー出力に出す。`202`は、サーバーがアグリゲートを実際にアナウンスしたことを証明しないためである（故障した、または悪意のあるサーバーがハッシュロックだけをアナウンスしてアグリゲートを捨てた場合、ファイルが無いと別のサーバーから保証金を救えない。security-critic、G6のレビュー、2026-11-15、Medium）。`get`は、状態が`approved`で、IDが16進数64桁で、既定の名前（`symqsl-submission-`に大文字のIDの先頭16桁）の保存ファイルがカレントディレクトリにある場合に、このサーバーは承認済みと答えているので、そのことを別のサーバーまたはブロックエクスプローラーで確かめた後なら、そのファイルを削除してよい旨を出す（悪意のあるサーバーは、捨てたカードについても承認済みと偽って答えうるため。security-critic、G6のレビューのラウンド2）。その後、標準エラー出力に`approvalNoticeLines`の行を出す（`report`でエスケープする）。内容: (1) 期限までに承認されなければ失効し没収されること、承認待ちの一覧は取りこぼしがありうるため頼らないこと、(2) 相手局へそのまま送れる英文の依頼文（ネットワーク、UTCの承認期限〔分まで〕、`create`ではQSOの要約〔`toCallsign de fromCallsign`・日時・バンド・モード。どれかが英数字と`/:.+_-`だけの40文字以内でなければ出さない〕、カードのID、承認の準備の手順〔READMEの「Asked to approve a card?」の節、`APPROVE_GUIDE`〕、`npm run client -- approve <ID>`〔その節の手順に合わせたリポジトリの複製での形。共有できるサーバーなら`--server <URL>`と「自分のサーバーの起動は不要」の一文、メインネットなら`--network mainnet`を付ける。発行局が単独パッケージを使う場合は、下の`npx symqsl@<版> approve <ID>`の形。版を付けない`npx symqsl`は示さない〕、最初に秘密鍵を尋ねられるが手元から出ないこと、承認に費用もXYMも要らないこと〔カードの宛先のアカウントに資金があれば、先に移すことを検討するよう促す。承認できるのは宛先のアカウントだけで、承認の時点で別のアカウントには切り替えられないため〕、案内のアドレスを自分で確かめること〔よく似た偽のリポジトリへの誘導への対策。リンクではなく、リポジトリのアドレスと節の名前で示す。security-criticの指摘〕、同じ交信で新しいIDを送ったら新しいほうだけを承認すること、承認しない場合は知らせてほしい旨）、(3) 確かめる日時と、発行局自身の`get`のコマンド（既定以外のサーバーなら`--server`、メインネットなら`--network mainnet`を付ける）、(4) 期限までは同じ交信のカードを作り直さないこと（相手局が承認しないと伝えた場合を除く）。
- 文書とCLIの出力に、版を付けない`npx symqsl`を出さない（npmのレジストリにある最新の版、または同名の別物を実行させうるため）。CLIの案内は、リポジトリから実行していれば`npm run client --`、そうでなければ、自分の版を明示した`npx symqsl@<版>`とする（版は`package.json`から読み、版の形に合わなければ`npx --no-install symqsl`。TODO-097）。版を明示した形は、npxのキャッシュから実行する場合にも、作業中のディレクトリに`.tgz`から入れた同じ版を実行する場合にも合う（`npm help exec`。`--no-install`と版を付けない名前は、手元に入れた場合にしか合わない）
- 確かめる日時（`suggestedCheckTimes`）は、送信の時刻と承認期限の中間と、期限の3時間前。後者が前者より前になる短い承認期限では、中間だけにする。
- 送信の後（`afterSend`）、`create`・`resubmit`はカードのID・承認期限・送信の時刻・（`create`では）`toCallsign`を、手元の記録（`client/outbox.ts`、TODO-059）に加える。既定の場所は`$XDG_CONFIG_HOME/symqsl/outbox-<network>.json`（`SYMQSL_OUTBOX_FILE`を設定した場合は、その値の末尾に`.<network>`を付けたファイル）。読み書きは、`knownCallsigns.ts`と共通の`client/ownerOnlyFile.ts`で行う（シンボリックリンク、自分以外の所有、他者が書き込めるファイルやフォルダーを拒否し、開いた記述子で確かめ、書き込みは一時ファイルの改名で所有者だけにする）。同じIDは置き換える（`resubmit`。`resubmit`はコールサインを知らないため、`create`が記録した`toCallsign`を引き継ぐ）。`toCallsign`は英大文字・数字・`/`の32文字以内のものだけを記録する。記録や、`--ics`のファイルの書き出しに失敗しても警告だけにする（失敗に見えると、`create`をやり直して2つ目のハッシュロックを預けてしまうため）。
- `outbox`は、記録したカードごとに`GET /qsl/:hash`で状態を読み（`404`は`not_found`、その他の失敗は`unknown`）、承認期限と、承認待ちなら次に確かめる日時を、`displaySafe`でエスケープしたJSONで出す。`--prune`は、承認済みのカードと、承認期限を過ぎて`rejected_or_expired`か`not_found`のカードを記録から消す（`prunable`）。消す直前にファイルを読み直し、判定したIDだけを除く（`removeFromOutbox`。同時に動いた`create`が記録したカードを失わないため）。消したIDを表示し、別のサーバーかブロックエクスプローラーで確かめるよう案内する（状態はサーバーの報告であり、悪意のあるサーバーは「承認済み」と偽りうるため。security-criticの指摘）。記録は、時刻を`toISOString()`の形に直してから、読み戻せる形かを確かめ、そうでなければ記録しない（1件の不正な記録で、記録全体が読めなくならないため）。
- `--ics <ファイル>`（`create`・`resubmit`）は、送る前に、そのファイルが既に無いことと、フォルダーがあることを確かめる（書けないことが、ハッシュロックを預けた後の警告で初めて分からないように）。送信の後、確かめる日時ごとに15分の予定を書いたiCalendarのファイルを、`wx`（既存のファイルを上書きせず、シンボリックリンクをたどらない）で書き出す（`client/calendar.ts`の純粋関数`checkRemindersIcs`、TODO-060 (4)）。予定の説明には、承認期限と、確かめるコマンド（`issuerGetCommand`。依頼文の日時の行と同じもの）を書く。入れるのはASCIIだけで、RFC 5545のTEXTのエスケープと75オクテットの折り返しを行う。
- 依頼文は相手局のシェルに貼り付けられるものなので、サーバーのURLは`shareableServerUrl`を通ったものだけを載せる。条件は、`http:`・`https:`で、利用者名・パスワード・クエリ・フラグメントが無く、元の文字列が`PLAIN_SERVER_URL`（ホストは英数字・`.`・`-`か角括弧のIPv6、任意のポート、パスは英数字と`.`・`_`・`~`・`/`・`-`だけ）に合うこと（シェルが解釈する文字や改行を含まない）、かつ発行局の手元や構内のアドレスでないこと（最善の判定: `localhost`〔末尾の`.`も含む〕、`.localhost`・`.local`・`.lan`・`.internal`・`.home.arpa`で終わる名前、ドットの無い名前、`0.*`・`10.*`・`100.64〜127.*`・`127.*`・`169.254.*`・`172.16〜31.*`・`192.168.*`・`224.*`以上〔マルチキャスト・予約・ブロードキャスト〕、`::`で始まるIPv6〔ループバック・IPv4射影等〕・`64:ff9b:`〔NAT64〕・マルチキャスト・リンクローカル・サイトローカル・ユニークローカル）。IPv6のアドレスを含むURLは、角括弧がzshでグロブとして扱われるため、単一引用符で囲んで示す（許す文字に`'`は含まれない）。満たさない場合は、依頼文のコマンドに`--server`を付けない（security-criticの指摘）。相手局は、READMEの節の手順で自分のパソコンにサーバーを動かし、CLIの既定の`http://localhost:3000`で承認する（どのサーバーも同じチェーンにつながるため。公開テストネットサーバーはまだ無い、TODO-031の(c)）。発行局がCLIの単独パッケージを使っていて（`approverPackage`、`symqsl@<版>`の形に限る）、`--server`を付けられる場合は、依頼文は、相手局に同じ版を`npx symqsl@<版> approve <ID> --server <URL>`で実行させ、その前にSECURITY.mdの手順で版を確かめるよう求める（リポジトリの複製も手元のサーバーも要らない。TODO-097）。サーバーを付けられない場合は、手元のサーバーが要るため、リポジトリの複製の手順のままとする。発行局には、サーバーを依頼に含めなかった旨を案内する。発行局自身の`get`のコマンドでは、手元のアドレスはそのまま示すが、安全な文字でないURLは`<the server you used>`とする。
- カードのIDが16進数64桁でない場合は、依頼文を出さない（`create`ではありえず、`resubmit`はファイルの読み込みで拒否する。念のための防御）。`resubmit`のファイルの読み込み（`parseSavedSubmission`）は、2つのハッシュが16進数64桁であることと、承認期限が日時として読めることも確かめる。承認期限が日時として読めない場合は、その文字列を示さず（「作成時に表示された期限」とする）、確かめる日時も出さない。
- `get`は、最初に`GET /network/params`を読み、サーバーのネットワークが`--network`（既定はテストネット）と違う場合や、読み取りに失敗した場合は止まる（2026-11-22、TODO-044）。`get`（`--format json`）は、状態が`awaiting_approval`のとき、さらに`GET /qsl/:hash/pending`を読み、承認期限を`serverReportedApprovalDeadlineUtc`として出力に加え、標準エラー出力に「この日時を過ぎると、表示にかかわらず確定しない。信頼すべきは`create`が送信時に表示した期限」の旨を出す。期限の値はサーバーが報告したもので、表示にだけ使う（署名には使わない。項目名でもそれを示す）。ネットワークの時刻の起点はネットワークごとに違うため、変換は純粋関数`pendingDeadlineUtc`で行い、期限が20桁以下の10進数でない場合、日時にできない値の場合、`GET /qsl/:hash/pending`の読み取りに失敗した場合は、期限を出さずに理由を出す（`get`自体は失敗させない。`pendingDeadlineUtc`はネットワークの不一致も扱うが、`get`は先に止まるため、そこには至らない）。`get`の出力のJSONは、`pending`と同じく`displaySafe`でエスケープする（発行局が書いた内容を寛容に復号したものを含むため）。`displaySafe`はU+FFFFを超える文字（国旗の絵文字のタグ文字等）をサロゲートペアの`\uXXXX`2つで書くため、エスケープした後もJSONとして読める（qa-criticの指摘で、`\u{…}`の形から改めた。`web/display.js`も同じ）。
- `get`は、承認済みのカードを、受け取る側の検証に使えるように確かめる（TODO-064。純粋な関数は`client/cardVerification.ts`）。(a) カードの`network`が`--network`と違えば（無い場合も）止まる。(b) `strictCardData`: `messageHex`に`decodeQslMessageStrict`を適用し、さらにサーバーの`data`を`encodeQslMessage`で符号化したものがそのバイト列と一致することを確かめる。満たさなければ、JSONでは標準エラー出力に警告し（(c)と証明の判断は行わず、JSONの後に警告を繰り返す。寛容に読んだコールサインを「証明済み」と表示しないため。security-criticの指摘）、`--format adif`では出力しない（ADIFには厳密に復号したデータを使う）。これらの確認は、保存ファイルの削除の案内より前に行う。(c) `cardVerificationNotes`（厳密に復号したデータだけに適用する）: 交信日時がUTCの日時でない（存在しない日時を含む。`utcInstantMs`）、確定より後（警告）、確定より30日を超えて前（注記。証明は確定の時点で判断し、取り消しが遡れるのは30日まで）。コールサインが基本のコールサインと違えば、接頭部・接尾部は局の申告である旨を、基本のコールサインが定まらなければ証明できない旨を注記する。両方の基本のコールサインが同じなら警告する。(d) 証明の判断は`--format adif`でも標準エラー出力に出す。

### 6.10 第三者による証明（`src/directory/attestation*.ts`・`client/attestation*.ts`・`client/trustedAttestors.ts`、TODO-023）

[設計検討書](../architecture/design-study-log-matching-and-directory.md) 3.4〜3.7節を実装する（`log`系のコマンドへの表示は、TODO-048の実装の時に行う）。

- **共有の純粋関数（`src/directory/attestation.ts`、client/とサーバーが共有、symbol-sdkに依存しない）**: 証明の値（`encodeAttestation`・`decodeAttestationStrict`。項目は`type`・`network`・`callsign`・`method`〔1〜64文字の表示できるASCII〕・`validUntil`〔秒までのRFC 3339のUTC、`canonicalUtcSeconds`〕の順で固定し、再符号化でバイト列が一致することを求める）、取り消しのメッセージ（`encodeRevocation`・`decodeRevocationStrict`）、証明のキー（`attestationKey`: `metadataKey("symqsl/attestation/v1:" + コールサイン + ":" + validUntil)`）、取り消しが効く時刻（`revocationEffectiveMs`: `effectiveFrom`と、確定の時刻の30日前の遅いほう）。JSONの解析エラーでは、解析器のメッセージ（相手のバイト列を引用する）を使わない。
- **組み立て（`client/attestationBuilder.ts`）と検証（`client/attestationVerify.ts`）**: 2026-11-26に、共有の形と確定したものの検証を、署名を行わない`client/attestationVerify.ts`へ移した（TODO-066）。 許される唯一の形を`createAttestationAggregate`が作る（バージョン3のアグリゲートコンプリート、署名者は証明者、埋め込みは証明者が署名した`account_metadata_transaction_v1`ちょうど1本で、記録先は局のアドレス、キーは`attestationKey`、値の長さの差分は値の長さ）。証明者の`buildAttestationRequest`、局の連署の前の`checkAttestationRequest`、確定済みの証明の`verifyConfirmedAttestation`は、すべてこれで組み立て直す。`checkAttestationRequest`は、要求のファイル（`symqsl-attestation-request-v1`）の項目と、**局自身の公開鍵**から組み立て直し、そのハッシュがファイルのハッシュと一致し、証明者の署名が検証できる場合だけ受け入れる（埋め込みの追加、宛先の差し替え、値・手数料・期限の改ざんは、ハッシュが変わる）。手数料は、局の連署1つ分を見込んで`applyFee(…, 1)`で設定し、証明者が払う。期限は5時間後（`maxTransactionLifetime`の6時間以内）。`cosignAttestation`は`facade.cosignTransaction`で連署を加え、`attachSignature`で中継するペイロードを作る。取り消しは、証明者から局のアドレスへの、モザイクの無い`transfer_transaction_v1`（`buildRevocationTransfer`、期限2時間）。`verifyConfirmedAttestation`は、サーバーが返した項目から組み立て直してハッシュを照合し、証明者の署名と、局の連署（ちょうど1つ、局≠証明者）を検証する。`verifyConfirmedRevocation`は、宛先を判断する局のアドレスとして組み立て直し、ハッシュと署名を検証する。確定の時刻は、ブロックのネットワークの時刻をUnixの時刻に直して持つ。サーバーが報告する確定の時刻は、署名された期限より後や、期限の48時間より前、手元の時刻の10分より先なら、その要素を採らない（取り消しの確定の時刻を未来に偽って、効く時刻を先送りさせないため）。確定の高さと、確定したこと自体はサーバーの報告であり、第2段階（複数のサーバー・状態証明）までは、漏えいした証明者の鍵で作った証明を、打ち切りの高さより前に確定したと偽られうる（打ち切りの高さは、誠実なサーバーに対してだけ働く）。返ってきた取り消しのうち、メッセージが取り消しの形で始まる（`looksLikeRevocation`: `0x00`に続く`{"type":"symqsl-revoke-v1"`）もので、その証明者の打ち切りの高さ以下のものが検証できない場合と、証明・取り消しの一覧が打ち切られた場合は、その証明者の照会を不完全として扱う。証明者から局への普通の転送（XYMの送付、メモ等）は、取り消しではないため無視する（無視しないと、証明者がXYMを送っただけで、その局の証明が二度と使えなくなる。サーバーも同じ規則で除く）。取り消しが証明を打ち消すかは、高さと確定の時刻の両方で、証明のほうが後と言える場合だけ打ち消さない（高さはサーバーの報告にすぎないため）。判断する時刻が有限の値でなければ、何も証明済みとしない。
- **判断（`client/attestationJudgment.ts`、純粋関数`judgeAttestation`）**: 設計検討書 3.5節の1〜4。信用する証明者であり、検証済みで、確定の高さが判断する高さ（確定したカードではその高さ。現在の判断では制限なし）と証明者の打ち切りの高さ以下で、判断する時刻が`validUntil`以前であり、その時刻以前に効く取り消し（打ち切りの高さ以下のもの）が無いこと。高さはサーバーの報告であるため、確定したカードについて判断するときは、証明の確定の時刻（署名した期限で範囲が決まる）が判断する時刻以前であることも求める（TODO-064 (5)。現在の時点で判断するときは求めない。ノードの時計が手元より進んでいると、確定した直後の証明が一時的に数えられなくなるため）。取り消しの一覧が不完全なら、何も「証明済み」としない。
- **照会（`client/attestationCheck.ts`の`checkAttestations`）**: 信用する証明者（最大10）ごとに`GET /callsigns/attestations`を呼び、各要素を検証してから判断する。読めなかった・不完全だった証明者は`unknown`として表示する。打ち切りの高さを設定した証明者については、その値を`toHeight`として渡し、サーバーがノードの検索をその高さまでに限る（打ち切りの後の大量の転送が、検索の1ページを埋めないように。TODO-023 (3)）。値の範囲は`src/directory/attestation.ts`の`SEARCH_HEIGHT_PATTERN`（1〜15桁）で、CLI・ルート・`lookupAttestations`が共有する。ノードは2^63以上の値に空の一覧を返し、取り消しが無いように見えるため、範囲の外の値は、CLIは渡さず、サーバーは拒否する。打ち切りの後の要素を除く手元の処理は、`toHeight`によらず行う。
- **信用する証明者（`client/trustedAttestors.ts`）**: ネットワークごとのファイル（`$XDG_CONFIG_HOME/symqsl/trusted-attestors-<network>.json`、`SYMQSL_TRUSTED_ATTESTORS_FILE`）に、公開鍵・名前（1〜40文字の表示できるASCII）・任意の打ち切りの高さを持つ。`ownerOnlyFile.ts`で読み書きする（他者が書き込めるファイルは拒否する。鍵を紛れ込ませると、偽の対応が「証明済み」に見えるため）。
- **CLI（`client/cli.ts`）**: `attest create`（証明者。要求のファイルを`wx`で書く。手数料の上限を確かめる）、`attest cosign <ファイル>`（局。鍵を先に読み、`checkAttestationRequest`を通ったものだけ、証明者のアドレス・コールサイン・有効期限・方法を表示し、確認〔`--yes`で省略〕の後に連署して`POST /callsigns/attestations`へ送る。期限切れのファイルは拒否する）、`attest revoke`（証明者。確認の後に`POST /callsigns/revocations`へ送る）、`attest check <コールサイン>`（自己申告ごとに判断を表示する）、`attestors list|add|remove`。`create --to-callsign`は、信用する証明者がある場合、自己申告ごとに現在の時点で判断し、`decideRecipient`に証明済みの公開鍵を渡す。証明済みがちょうど1件で、申告の一覧も証明の照会も不完全でなければ（照会に失敗した・打ち切られた証明者があれば不完全）、確認なしで使い、送信の後に記録する。ただし、以前に受け入れた鍵と違う場合は、証明があっても拒否する（初回の利用時に信用する方式を、証明が上書きしないため。漏えいした証明者の鍵や、サーバーが取り消しを隠した局の古い鍵で、宛先を黙って変えられないようにする。security-criticの指摘）。2件以上か、1件でも一覧・照会が不完全なら拒否する。0件なら従来どおり。`pending`の一覧と、承認待ちのカードの`get`には、証明の判断を表示しない（カードごとに証明者の数だけ照会が要り、サーバーの枠を使い切るため。承認の判断の場である`approve`で表示する）。`approve`は、発行局の公開鍵と`fromCallsign`の基本のコールサインを現在の時点で、`get`（承認済みのカード）は、発行局と`fromCallsign`、承認局と`toCallsign`を、確定の高さと時刻（`GET /qsl/:hash`の`confirmedAtHeight`・`confirmedAtTimestamp`）で判断して表示する。信用する証明者が無ければ、従来の「未検証」の注記だけを表示する。承認済みのカードで、サーバーが使える確定の時刻を返さない場合は、判断せずに「未検証」と表示する。取り消しは、それより前に確定した証明だけを打ち消す（取り消しの後に、同じ証明者が新しい有効期限で作り直した証明は有効。短縮の後の延長のため）。照会の失敗は、そう表示するだけで、コマンドを失敗させない。
- **サーバー（`src/directory/attestationService.ts`・`src/routes/callsigns.ts`）**: `assertAttestationShape`・`assertRevocationShape`は、外部設計書3.14・3.15節の項目を、キャッシュした値だけで確かめる（連署の解析は`transactionPayload.ts`の`embeddedTransactions(…, { allowCosignatures: true })`・`aggregateCosignatures`・`verifyCosignature`、最上位の転送は`topLevelTransfer`）。その後、申告と共有の全体の枠を使い、`assertClaimFeeAndDeadline`で手数料と期限を確かめて中継する。`lookupAttestations`は、ノードの`/transactions/confirmed`を、証明者が署名した埋め込みのアカウントメタデータ（`type=16708&embedded=true&signerPublicKey=`）と、証明者から局への転送（`type=16724&signerPublicKey=&recipientAddress=<base32>`）について1ページずつ読み（`toHeight`があれば、両方の検索に付ける）、前者は記録先が局のものだけ、そのアグリゲートを最大10件取得して、組み立て直しに要る項目だけを返す（形の合わないものは除く）。`GET /callsigns/attestations`は、`/:callsign`より先に登録する。

### 6.11 MCPサーバーのモード（`client/mcp/`・`client/commands/`、TODO-066、未実装）

[設計検討書](../architecture/design-study-mcp-server.md)のD1〜D8（2026-11-25決定、同日の評価で補った。D5の変更は2026-11-26に確定）に基づく予定の設計です。外部の仕様は[外部設計書 6章](../external-design/external-design.md)、要求は要求仕様書FR-8です。

- **読み取りと署名のモジュールの分離（2026-11-26に実施、D8の(4)）**: (1) `client/apiClient.ts`は署名の要らない要求だけとし、署名付きの要求（`submitQslCard`・`submitApproval`・`submitCallsignClaim`・`submitAttestation`・`submitRevocation`）を`client/signedApi.ts`に移した。(2) `createQslAggregate`・`verifyPendingQslCard`を`client/qslCard.ts`に移した（作る側と承認する側が同じ形を共有する設計は変えない）。(3) `createAttestationAggregate`・`verifyConfirmedAttestation`・`verifyConfirmedRevocation`を`client/attestationVerify.ts`に移した。読み取りに使うモジュール（`apiClient`・`qslCard`・`attestationVerify`・`attestationCheck`・`callsignResolution`・`cardVerification`・`outbox`・`trustedAttestors`・`spendingLimits`等）は、型だけの読み込みを除いて、`keyInput`・`httpSignature`・`signedApi`・`transactionBuilder`・`attestationBuilder`に推移的にも届かない。
- **処理と表示の分離（2026-11-26に実施、D8の(4)）**: `get`・`pending`・`outbox`（`--prune`以外）・`lookup`・`attest check`の処理を`client/commands/`に移した。`get.ts`（`readCard`・`pendingCardDeadline`・`judgeCardAttestations`・`judgeCallsign`〔`approve`も使う〕・`adifExportOf`）、`pending.ts`（`listApprovableCards`）、`outbox.ts`（`readOutbox`。記録のファイルは書き換えない）、`lookup.ts`（`listClaims`・`judgeClaims`）は構造化した値を返し、出力しない。`cli.ts`はその値を、従来と同じ文言・順序で出力する（`client/cli.readCommands.test.ts`のスナップショットが変わらないことで確かめた）。引数の検査と、手元のファイルの有無による注意（保存した送信のファイル）は`cli.ts`に残した。失敗した場合の標準エラー出力の順序だけは変わりうる（例: `attest check`で証明の問い合わせが例外になると、それより前に出していた警告が出ない。`get`で発行局の判定の行が承認局の問い合わせの後に出る）。
- **ネットワークの確認の強制**: 各関数は`common.ts`の`CheckedServer`を受け取り、最初に`assertFreshCheck`で確かめる。`CheckedServer`は`checkServer`（`GET /network/params`を読み、ネットワークを確かめる）だけが作り、凍結して手元の`WeakSet`に記録するため、型の主張（キャスト）や複製（スプレッド）で作ったものは実行時に拒まれる。確認の有効期限（`maxAgeMs`）は`checkServer`で作るときに決まり、それを過ぎたものも拒む。CLIは既定の5分（`CLI_CHECK_MAX_AGE_MS`。1回のコマンドの中の、時間制限つきの要求が続く場合にも足りる）を使う。MCPのモードは、設計検討書D4・外部設計書6.2節のとおり、ツールの呼び出しごとに`checkServer`を`maxAgeMs`60秒以下で呼んで新しい`CheckedServer`を作り、呼び出しをまたいで使い回さない（`GET /network/params`の応答を60秒以内なら再利用する場合は、その再利用を`checkServer`の中で行う）。`approve`も`checkServer`を使う。
- **厳密な確認の守り**: `judgeCardAttestations`は`readCard`の結果（`CardReading`）を受け取り、厳密に復号した`strict.data`のコールサインだけを判定する。厳密な確認に失敗したカードでは判定せず`strictFailed`を返す（サーバーの寛容な`data`のコールサインを証明済みと判定しないため。security-critic、TODO-064。以前はこの守りが`cli.ts`にしかなかった）。
- **MCPのモード（D8の(5)）で残る作業**: (1) 次の値は、発行局・サーバーが書いた文字列を含むため、MCPの結果では外部設計書6.2節のとおり値を埋め込まない形（機械的なコードと、`issuerSupplied`・`serverReported`に分けた値）に変える。検証する側への注意（`verifierNotes`。`cardVerificationNotes`がコールサインを引用する）、厳密な確認の失敗の理由（`strict.problem`。未知の項目の名前を引用する）、`pending`の承認できない理由（`reason`。同じ）、`CallsignJudgment`の`unjudgeable.callsign`（発行局が書いた値そのもの）と`failed.error`（サーバーの応答の本文を含みうる）、`readCard`が投げるネットワークの違いのエラー（サーバーが報告した`card.network`を引用する）。`commands/`の結果のすべての文字列を、MCPの層で改めて点検する。(2) 結果の5区分への振り分け。(3) `judgeClaims`の証明の問い合わせの数の上限と、上限を超えた場合の「不完全」の表示（設計検討書5.1節。上限は`judgeClaims`自身に設ける）。(4) 結果の型の`readonly`化。(5) 各ツールの呼び出しの中でだけ`CheckedServer`を`maxAgeMs`60秒以下で作り、2回の呼び出しで2回確認する（または60秒以内の応答を使う）ことをテストで確かめる（security-critic・qa-critic、2026-11-26）。
- **MCPの入口（2段階の起動）**: `symqsl mcp`は、`bin`から呼ぶ小さな振り分けのモジュールから始める。このモジュールはNode.jsの組み込みモジュール（`node:`）だけを静的に読み込み（ESMは静的な読み込みを先に評価するため、SDKや`zod`への静的な読み込みがあると、検査より前に依存のコードが動く）、(1) 名前が大文字・小文字を区別せずに`PRIVATE`と`KEY`をこの順に含む、または`PRIVKEY`を含む環境変数があれば、その名前を標準エラー出力に書いて0以外で終了し、値が（前後の空白・引用符と先頭の`0x`を除いて）ちょうど64桁の16進数である変数〔`SYMQSL_PUBLIC_KEY`を除く〕は名前を警告し、(2) 許可した環境変数だけを渡し、権限の指定（`--permission`と読み取りの許可）を付けて、`process.execPath`でMCPサーバーの本体を子プロセスとして起動する（標準入出力は引き継ぐ）。子プロセスは、(3) MCPのSDK（`@modelcontextprotocol/server`・`@modelcontextprotocol/server/stdio`）を動的な`import()`で読み込み、(4) `tools`の機能だけを宣言してツールを登録し、`StdioServerTransport`で接続する。`create`・`approve`等の経路と`cli.ts`を経由しない。リポジトリの複製から使う場合も、ビルドした振り分けのモジュールを`node`で起動する専用の手順を使う（`npm run client -- mcp`は使わない）。
- **ツール**: `client/mcp/`の各ツールは、入力をzodのスキーマで検証し、ネットワークを確かめ（呼ぶたびに`getNetworkParams`と`assertServerNetwork`。応答は60秒まで使い回す。ネットワークは`testnet`に固定）、`client/commands/`の関数を呼んで、その値を`structuredContent`と`content`に整形するだけにする。検証の処理を`client/mcp/`に持たない。すべての文字列を`displaySafeLine`で無害化し、切った値には印を付ける（`export_adif`のADIFの記録だけは`displaySafe`とし、改行と長さの制限を適用しない）。`structuredContent`の最初の項目を`verdict`とする。`content`は固定の形式の判定の行で始め、`issuerSupplied`・`serverReported`は応答ごとに乱数で作る区切りの間にJSONで書く。1回の呼び出しで送るAPIの要求の数に上限を設ける（`lookup_callsign`の証明の問い合わせ等）。
- **標準出力の保護**: MCPのモードでは標準出力をプロトコルだけに使う。`client/commands/`の関数が標準出力に書かないことと、`mcp`の実行中に標準出力へプロトコル以外が書かれないことを、テストで確かめる。
- **誤りの防止**: ESLintの`no-restricted-imports`（パターンでの指定）で、`client/mcp/**`・`client/commands/**`から`keyInput`・`httpSignature`・`signedApi`・`transactionBuilder`・`attestationBuilder`と、それらをすべて読み込む`cli`を読み込めないようにし、`symbol-sdk`の`PrivateKey`・`KeyPair`も禁じた（2026-11-26、`eslint.config.js`）。保証ではない（動的な`import()`や間接的な読み込みは検出できない）ため、`client/commands/imports.test.ts`が、`client/commands/`の各モジュールから実行時の読み込み（型だけの読み込みを除く）をたどり、これらに届かないことと、動的な`import()`が無いことを確かめる。MCPの子プロセスについては、実際に読み込まれたモジュールの一覧も、実装の際にテストで確かめる。
- **Ed25519の実装**: 子プロセスの環境変数は許可したものだけだが、`facade.ts`と`signatureCheck.ts`が`ed25519Backend.ts`を読み込むため、子プロセスでも`symbol-sdk`のJavaScriptの実装と`signatureCheck.ts`の拒否が効き、CLIと同じ検証になる（TODO-080）。
- **権限**: 子プロセスは、Node.jsの権限モデル（`--permission`）の下で、読み取りをパッケージのディレクトリとテストネット用の手元の記録のファイルのあるフォルダー（`ownerOnlyFile.ts`がフォルダーの権限も確かめるため）に限り、書き込みと子プロセスの起動を禁じて動かす（`symbol-sdk`と、それが読み込む`symbol-crypto-wasm-node`〔単独パッケージでは`packaging/cli/stub/`の代わりのパッケージで、`.wasm`を含まない〕が読み込めることを確かめる）。権限モデルはネットワークの通信を制限せず、回避の脆弱性もあったため、できる限りの補助である。
- **配布**: `@modelcontextprotocol/server`・`@modelcontextprotocol/core`・`zod`（4.6.6以降）を、リポジトリのルートでは開発用の依存、`packaging/cli/package.json`では版を固定した依存と`bundleDependencies`に加える。`scripts/build-cli-package.mjs`では、直接の依存の版の一致の検査をすべての直接の依存に広げ、同梱物の一覧（`packaging/cli/third-party/inventory.json`、TODO-068）にMCPのSDKとその依存を加え、`files`とファイル一覧の検査に`client/commands/`・`client/mcp/`・入口のモジュールの出力と`THIRD_PARTY_NOTICES.md`を加え、MCPの2つのパッケージのLICENSEがあることと新たな`NOTICE`のファイルが無いことを確かめる。`@modelcontextprotocol/server`に取り込まれた第三者のコードは、ソースマップから取り出した一覧をリポジトリの一覧と照合し、脆弱性を確かめ、`THIRD_PARTY_NOTICES`に含める（TODO-068）。

## 7. HTTPリクエスト署名の検証（`src/auth/`、TODO-028）

サーバー・クライアント間認証（[外部設計書 1.1節](../external-design/external-design.md#11-認証)、[アーキテクチャ設計書 7.2節](../architecture/architecture.md#72-認証方式)）の実装詳細。

### 7.1 署名対象文字列の構築（`src/http/signatureBase.ts`）

クライアント（署名）とサーバー（検証）の両方が同じ関数`buildSignatureBase`を呼び、バイト単位で一致する文字列を組み立てる。`@method`・`@authority`・`@path`・`content-digest`の4行に続けて、`Signature-Input`ヘッダーの値と同一の`@signature-params`行を追加し、末尾に改行は付けない。この関数を両側で共有していること自体が、署名の一致を保証する唯一の仕組みであり、同じロジックを別々に実装し直すと静かに不一致（＝常に検証失敗）を招くため、他の場所で再実装しないこと。

`@authority`は`normalizeAuthority`（英小文字にし、末尾の`:80`・`:443`を除く）で正規化する。クライアント（`client/httpSignature.ts`）は`new URL(serverUrl).host`を、サーバー（`src/auth/middleware.ts`）は`PUBLIC_AUTHORITY`（`config.publicAuthority`。`parsePublicAuthority`で起動時に形を確かめる）を渡し、`from-host`か未設定なら生の`Host`ヘッダー（`X-Forwarded-Host`は使わない）を渡す。どちらも無ければ検証は失敗する。`AUTH_MODE=required`で`PUBLIC_AUTHORITY`が無ければ起動しない（`Host`は送る側が決められ、意図的な流用を防げないため。TODO-029）。既定のポートの除去は、スキームにかかわらず`:80`と`:443`の両方に適用する（RFC 9421の一般の規則からは外れるが、クライアントとサーバーが同じ関数を使うため一致する。同じホスト名の80番と443番で別のsymqslを動かす運用は想定しない）。

**Expressの落とし穴**: `/qsl`にマウントされたルーター内では、`req.path`はマウント相対（`POST /qsl`で`"/"`）になる。`@path`は`req.originalUrl.split('?')[0]`（マウントに依存しない）から組み立てる必要がある。`req.path`を使うと、正当な署名を持つリクエストが常に検証失敗する（`src/app.test.ts`にこの退行を検出する統合テストがある）。

### 7.2 検証の4ステップ（`src/auth/requestVerifier.ts`）

[外部設計書 1.1節](../external-design/external-design.md#11-認証)の順序どおりに実装している。

1. `created`が許容窓（`AUTH_REPLAY_WINDOW_SECONDS`、既定60秒）内であること。
2. `Content-Digest`ヘッダーの値が実際の受信ボディのSHA-256と一致すること（`timingSafeEqual`で比較）。
3. 署名対象文字列に対し、`keyid`が示す公開鍵でEd25519署名が検証できること（`src/auth/ed25519.ts`、下記参照）。
4. `(keyid, nonce)`の組が未使用であること（`NonceCache`、TTLは許容窓の2倍に2秒を足したもの。`created`の比較は秒単位に切り捨てるため、受け付ける期間は2W+1秒弱になる）。この組を「使用済み」として**記録**するのは、ステップ3で署名が検証できた後のみ（`NonceCache.has`で先に「既知か」を覗き見て早期リジェクトはするが、`NonceCache.record`で確定させるのは署名検証の後）。組は2つの世代（`current`・`previous`）に分けて持つ。`record`は`current`に加える。呼び出し（`has`・`record`）のたびに切り替えを確かめ、`current`が始まってからTTLが過ぎ、かつ`previous`が期限切れ（後述）なら、`current`を`previous`にし、古い`previous`をまるごと捨てる（`current`も期限切れなら両方捨てる）。1回の呼び出しの費用はキャッシュの大きさによらずO(1)である。`has`は署名の検証より前に呼ばれ、正しい署名は費用をかけずに作れるため、照会のたびに全件を走査すると、多数の接続元から件数と1件あたりの費用を同時に増やされ、O(n²)でイベントループが止まる（2026-12-07のレビューで発見し、修正）。期限切れの組を`Map`の先頭から1件ずつ消す方法も使わない（V8の`Map`は削除の跡を再ハッシュまで残し、走査のたびにそれをたどるため、費用がやはり件数とともに増える）。世代を捨てるのは、その世代で最後に記録してから、壁時計と単調な時計（`performance.now()`）の両方でTTLが過ぎた後だけで、それまでは切り替えを待つ。`created`は壁時計で比べるため、壁時計が戻った後（進んだ後に戻った場合を含む）に単調な時計だけで組を忘れると、まだ受け付けられるリクエストを再送できてしまう。壁時計が進んだ後は、単調な時計が組を早く忘れるのを防ぐ。こうして組は、時計がどう動いても両方の時計でTTL以上保たれる（時計が安定していれば、長くてもTTLの3倍弱）。時計の変化は捨てるのを遅らせるだけである。組の数は`NONCE_CACHE_MAX_ENTRIES`（既定100000）までとし、1つの接続元の単位（`reserveKey`: IPv4のアドレス、またはIPv6の/48）が持てるのはその1%（少なくとも1）までとし、全体の5分の4が埋まった後の残りは、持っている組が64未満の単位だけに使わせる（世代ごとに単位別の数を数え、世代と一緒に捨てる。上限まで署名付きのリクエストを送る正規の接続元は40〜60組ほどしか持たない）。`verifyRequestSignature`は、nonceの覗き見の後、ダイジェストと署名の検証の前に`NonceCache.admits`で確かめ、全体が上限なら`busy`、その単位が持ち分に達していれば`source-busy`を返す。ミドルウェアは`required`なら、`busy`を`503`（`ReplayCacheFullError`）、`source-busy`を`429`（`ReplayShareExceededError`）で断り（どちらも`Retry-After`は、組が期限切れになる最短の時間であるTTLの秒数）、`observation`ならほかの失敗と同じく未認証として通す。警告のログはどちらも1分に1回まで（`source-busy`はその間の件数をまとめて出す）で、これらの拒否はエラー処理でもスタックトレースを出さない。組を追い出して場所を空けることはしない（期限前に忘れると、そのリクエストを再送できてしまう）。単位ごとの持ち分により、使い捨ての鍵と1つの/48（65,536個の/64）だけで全体を埋めて、ほかの利用者を締め出すことはできない。既定値で全体を埋めるには、およそ400個の/48、または2,000を超えるIPv4のアドレスが要る（残るリスク。技術ガイド §2.3）。全体の上限は、多数の単位から送られた場合と、壁時計が戻って切り替えが止まっている間のメモリを抑える。nonceは1〜64文字に限る（`headerParser.ts`。1件あたりのメモリを抑えるため。外部設計書1.1節）。

**順序についての注記（実装ラウンド1で是正済み）**: 当初はnonceの記録（現ステップ4相当）を署名検証（現ステップ3相当）より先に行っていた。「安価な検証から先に行い、大量の不正リクエストに対してEd25519検証のCPUコストを浪費する前に弾く」という設計判断からだったが、`security-critic`初回レビュー（TODO-028ラウンド1、Medium）で、通信経路上で`(keyid, nonce)`を観測できる攻撃者が、偽の署名でそのnonceを先に消費し、正規リクエストを見かけ上のリプレイとして拒否させられる妨害経路を指摘された。Ed25519検証はマイクロ秒オーダーで、多くのリクエストが既に要するSQLite・ネットワークのコストに比べて無視できるため、「署名検証済みの場合のみnonceを記録する」現在の順序に是正し、この妨害経路を実質コスト無しで解消した。再度「先に記録」する順序へ戻す場合は決定ログへの明記が必要。

### 7.3 Ed25519検証がサーバーで`symbol-sdk`を使わない理由（`src/auth/ed25519.ts`）

サーバー（`src/`）は`symbol-sdk`に依存しない設計（1章・[アーキテクチャ設計書 §3](../architecture/architecture.md#3-コンポーネント構成)参照。本番Dockerイメージの`npm ci --omit=dev`が`symbol-sdk`を含まないことに依存する既存の検証済み前提、TODO-005）を維持するため、Ed25519検証はNode組み込みの`node:crypto`で行う。生の32バイト公開鍵は最小限のSPKI DERラッパー（プレフィックス`302a300506032b6570032100`）で包み、`crypto.createPublicKey({key, format: 'der', type: 'spki'})`→`crypto.verify(null, message, keyObject, signature)`で検証する。`symbol-sdk`の`KeyPair.sign()`が生成する署名がこの方法で問題なく検証できることは、実装時に実際のキーペアで動作確認済み。

### 7.4 アカウントレジストリ（`src/auth/accountRegistry.ts`）

Node組み込みの`node:sqlite`（`DatabaseSync`）を使用し、新規の外部依存を追加していない（`better-sqlite3`等のネイティブモジュールを避けた理由は、`symbol-crypto-wasm-node`のライセンス調査で苦労した経緯（TODO-007）を繰り返さないため）。スキーマは`accounts`（`public_key`・`tier`・`status`・`created_at`）・`registration_challenges`（`challenge_id`・`public_key`・`nonce`・`expires_at`・`consumed_at`・`created_at`）の2テーブル。`tier`・`status`列に`CHECK`制約を設けていないのは、アカウント失効の運用手段が「運用者によるSQLiteファイルの直接編集」であり（自己サービス・管理者APIは提供しない、外部設計書3.7節参照）、制約がその編集を妨げてしまうため。

署名対象は`nonce`そのものではなく、`registrationChallengeMessage`（`src/http/signatureBase.ts`、クライアントと共有）が組み立てる`symqsl-account-registration-v1:<challengeId>:<nonce>`のUTF-8バイト列である。`confirmChallenge`はこれに対して検証し、CLIの`register`はこれに署名する。クライアントにとってチャレンジは信用できないサーバーから来る値であり、サーバーが選んだバイト列にそのまま署名すると、悪意のあるサーバーが32バイトのトランザクションハッシュを`nonce`として送り、資金を動かすトランザクションのコサイン（32バイトのハッシュへのEd25519署名）を得られてしまうためである（security-critic、G6のレビュー、2026-11-15、Critical）。固定のASCIIの接頭辞と、`challengeId`が32桁・`nonce`が64桁の小文字の16進数という形式により、署名対象は128バイト以上のASCII文字列となり、トランザクションハッシュにはなりえない。`registrationChallengeMessage`は、形式に合わない値に対して例外を送出する（CLIは署名せずに終了し、不正な`challengeId`をURLのパスに入れることもない）。サーバーが発行する値（`randomBytes`の16・32バイトの16進数）は常にこの形式を満たす。CLIの`register`は、他の署名を伴うコマンドと同じく、先に`assertServerNetwork`でサーバーのネットワークを確かめる。

`confirmChallenge`のチャレンジ消費済み時の分岐（`kind: 'ok'`の冪等再確認 vs `kind: 'not_found'`）や、有効期限切れ（`kind: 'expired'`）・署名不一致（`kind: 'invalid_signature'`）・アカウントの数の上限（`kind: 'full'`）の判定順序は、[外部設計書 3.7節](../external-design/external-design.md#37-post-accountschallengeidconfirm--アカウントの有効化)のHTTPステータス対応（404/410/400/503）と1対1に対応させている。

`createChallenge`は呼び出しのたびに、期限切れのチャレンジ行を、消費済みのものも含めて機会的に削除する（`expires_at < ?`の行を1回に1000行まで。`expires_at`の索引`idx_registration_challenges_expires_at`により、表全体を走査せず、削除する行だけを辿る。1回の上限は、更新前に溜まった行を一度に消して止まらないようにするため）。期限切れの未消費のチャレンジは仕様上二度と確定できず、消費済みのものは冪等な再確認のためだけに残すが、その再確認も有効期限までとする（`confirmChallenge`も、期限切れの消費済みのチャレンジには、削除の前でも`not_found`を返す）ため、どちらも純粋な残骸であり、他に削除する仕組みが無いと、`POST /accounts`への継続的なリクエストがこのテーブル（＝SQLiteファイル）をプロセス再起動をまたいで無制限に肥大化させてしまう（`security-critic`初回レビュー、TODO-028ラウンド1、High）。バックグラウンドジョブは持たず、書き込みの起点である`createChallenge`自身に組み込むことでタイマー管理を避けている。有効期限内の行は、`POST /accounts`・`POST /accounts/:challengeId/confirm`で共通の、接続元IP単位の上限（`ACCOUNTS_PER_IP_PER_MINUTE`、既定5回/分。署名付きのリクエストの`RATE_LIMIT_FREE_PER_MINUTE`とは別の設定）と、サーバー全体の上限（`ACCOUNTS_PER_MINUTE`、既定30回/分。形の検証の後に消費する）で抑える。接続元IP単位の上限だけでは、多数の/64から送られると行が際限なく増えるためである。`accounts`の行は誰も削除しないため、数を`ACCOUNT_REGISTRY_MAX_ACCOUNTS`（既定100000）までとする。起動時に1回数え、新しいアカウントを作るたびに足す（記憶した数が上限に達したときだけ数え直すため、運用者が削除した行は断る前に反映される。数はプロセスごとで、複数のプロセスが同じファイルを使うと、合わせて上限を超えうる）。上限に達すると、まだアカウントの行がない（新しいアカウントになる）鍵に対する`createChallenge`と`confirmChallenge`は`full`を返し、ルーターは`503`で断る。使い捨ての鍵で上限まで埋められることは、いまはアカウントを署名の検証にも上限にも使わないため受容しているが、アカウントで何かを許可・制限するようにするときは、このリスクを見直す（少なくともHighになる）。

### 7.5 レート制限（`src/auth/rateLimiter.ts`・`fairShareLimiter.ts`・`clientKey.ts`）

固定60秒ウィンドウのカウンタ（`FixedWindowRateLimiter`）。署名検証済みなら署名者の`keyid`、そうでなければ接続元をキーにする。`POST /qsl`・`POST /qsl/:hash/approve`・`POST /callsigns/claims`・`POST /callsigns/attestations`・`POST /callsigns/revocations`で1つのインスタンス（予算、`RATE_LIMIT_FREE_PER_MINUTE`）を共有する。キーの窓が過ぎていれば、`checkAndConsume`がその場で新しい窓として数え直す（使われなくなったキーの掃除は、メモリを回収するためだけのもので、1窓に最大1回）。掃除を待って数え直すと、上限に達したキーが最大で約2窓のあいだ拒否され続ける（2026-12-07のレビューで発見し、修正）。窓は単調な時計（`performance.now()`）で測る（`FairShareRateLimiter`も同じ）。壁時計で測ると、時計が戻されたとき、戻した分だけ窓が過ぎず、上限に達したキー（サーバー全体の上限なら全員）が拒否され続けるためである（2026-12-08に修正）。これに加えて、署名付きのリクエストはすべて、接続元IP単位の別のインスタンス（`SIGNED_REQUESTS_PER_IP_PER_MINUTE`、既定10回/分）でも制限する（ミドルウェアが、署名の検証より先に確かめる。§7.6）。新しい署名の鍵は費用をかけずに作れるため、`keyid`単位の予算だけでは1つの接続元からの量を抑えられないためである（security-critic、G6のレビュー、2026-11-15、High）。

接続元ごとの制限（レート制限・同時実行数の上限のすべて）のキーは、`src/auth/clientKey.ts`の`clientKey(req)`が`req.ip`から求める。IPv4ならそのアドレス、IPv6ならアドレスの上位64ビット（`xxxx:xxxx:xxxx:xxxx::/64`の形。`::`の省略と埋め込みのIPv4の末尾を展開してから切り出す）、IPv4射影アドレスは表記（`::ffff:a.b.c.d`、`0:0:0:0:0:ffff:1.2.3.4`、`::ffff:0102:0304`等）を問わずそのIPv4のアドレス、ゾーンID（`%`以降）は除く。`req.ip`が無ければ`unknown`。`req.ip`がIPアドレスでなければ、その文字列をそのままキーにし、`[rate-limit] client address "…" is not an IP address; check TRUST_PROXY`という警告をプロセスにつき一度だけログに出す（`TRUST_PROXY`が実際より多い段数を信頼しているか、アプリのポートにプロキシを経ずに届き、偽りの`X-Forwarded-For`が使われた場合にしか起こらないため）。IPv6では1つの利用者に/64がまるごと割り当てられることが多く、アドレス単位では、アドレスを替えるだけで新しい枠を得られるためである（security-critic、G6のレビューのラウンド2、Medium）。`POST /accounts`（登録・確認の両方）は別のインスタンスで接続元をキーにして制限する（チャレンジテーブルの肥大化・Ed25519検証コストの両方を防ぐため。当初`POST /accounts/:challengeId/confirm`にはこのガードが無く、`POST /accounts`とインスタンスも共有していなかった＝実質無制限だった箇所を`security-critic`初回レビューで指摘され是正、TODO-028ラウンド1、High/Low）。`free`ティアしか存在しない現時点では、ティアごとの上限差は実装していない。このほかのレート制限のインスタンス（`READS_PER_IP_PER_MINUTE`、`QSL_CREATIONS_PER_MINUTE`、`QSL_APPROVALS_PER_MINUTE`、`GET /qsl/pending`・`/callsigns`の各上限）は§6の各節を参照。`checkAndConsume`は期限切れウィンドウのエントリを掃除する（掃除しないと、送信元を使い捨てられる攻撃者が異なるキーを送り続けるだけでプロセスのメモリを無制限に消費できてしまう。`security-critic`初回レビュー、TODO-028ラウンド1、Medium）が、掃除は**毎回ではなく最大でも`windowMs`に1回**に絞っている（`lastSweptAtMs`で直近の掃除時刻を記録）。このレート制限は生のHTTPリクエストなら誰でも（未認証なら接続元単位で）到達するため、毎呼び出しで全件走査する実装にすると、多数の異なる送信元IPを使うだけでリクエストごとのコストがO(現在のマップサイズ)まで膨らみ、「無制限のメモリ消費」という元の問題を「イベントループを専有するO(n²)のDoS」という質的に悪化した問題に置き換えてしまう（`security-critic`ラウンド2レビューで指摘・是正、TODO-028）。`NonceCache`のように世代ごとまとめて捨てる方法は使えない（キーごとに窓の始まりが異なり、まとめて捨てると、窓の途中のキーの数え上げが消えて上限を超えて許してしまう）。`NonceCache`も、照会のたびに全件を走査してはならない。正しい署名は費用をかけずに作れるため、`record()`に届くことは増加速度の歯止めにならない（当初はこれを歯止めと見なして全件を走査していた。2026-12-07のレビューで発見し、§7のステップ4のとおり修正）。

**サーバー全体の上限（`src/auth/fairShareLimiter.ts`、TODO-062）**: サーバー全体の1分あたりの上限（`READS_PER_MINUTE`・`QSL_CREATIONS_PER_MINUTE`・`QSL_APPROVALS_PER_MINUTE`・`PENDING_LIST_PER_MINUTE`・`CALLSIGN_LOOKUP_PER_MINUTE`・`CALLSIGN_CLAIMS_PER_MINUTE`・`ACCOUNTS_PER_MINUTE`）は、すべて`FairShareRateLimiter`（`src/app.ts`の`serverWideBudget`で作る）で、`checkAndConsume(reserveKey(req))`で消費する。固定60秒ウィンドウで、上限`L`のうち先頭の`L - floor(L/2)`回は先着順で受け付ける。それを超えた分（予約、`floor(L/2)`回）は、そのウィンドウで受け付けた回数が`RESERVE_CAP`（2）未満の単位だけが使える。単位（`reserveKey`、`src/auth/clientKey.ts`）は、IPv4ならそのアドレス、IPv6なら`clientKey`の/64の上位48ビット（`xxxx:xxxx:xxxx::/48`）である。/48はトンネルブローカー等で安く得られるIPv6の割り当ての単位のため、その中の/64はすべて同じ単位として数える。回数は受け付けた要求についてだけ記録し、ウィンドウの切り替えで全て消すため、記憶する項目は上限`L`を超えない。新しい署名の鍵は費用をかけずに作れるため、署名付きの要求の全体の上限も、`keyid`ではなく接続元で数える。残るリスクと、既定値ごとの使い切るのに要る単位の数は、[技術者向けの文書](../technical-guide/technical-guide.md)§2.3と[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)に書く。上限が3以下だと予約が1以下になるため、`src/config.ts`は起動時に警告する。

### 7.6 段階的導入（`AUTH_MODE`、`src/auth/middleware.ts`）

`createRequireSignedRequest`が生成するミドルウェアは`POST /qsl`・`POST /qsl/:hash/approve`・`POST /callsigns/claims`・`POST /callsigns/attestations`・`POST /callsigns/revocations`にのみ適用する（`GET`系エンドポイントは常に認証不要）。`AUTH_MODE=observation`（既定。Dockerのイメージは`ENV AUTH_MODE=required`。空の値は`src/envParsers.ts`の`authModeFromEnv`が拒む。TODO-093）では検証失敗を`console.warn`でログ出力するのみでリクエストを継続させ（他の端末から届きうることを示す設定〔`HOST`・`TRUST_PROXY`・`PUBLIC_AUTHORITY`、`src/envParsers.ts`の`exposureHints`〕のまま`observation`で起動すると、`src/config.ts`が警告する。TODO-088）、`AUTH_MODE=required`では`AuthenticationError`（401、固定の汎用メッセージ）で拒否する。リプレイ防止の組の数が上限に達している場合（§7のステップ4）は、`required`では、全体の上限なら`ReplayCacheFullError`（503）、接続元の単位の持ち分なら`ReplayShareExceededError`（429）で、どちらもTTLの秒数の`Retry-After`を付けて拒否し、`observation`では未認証として継続させる（どちらの警告も1分に1回まで）。ミドルウェアは、まず署名の検証より先に、接続元単位の予算（`SIGNED_REQUESTS_PER_IP_PER_MINUTE`）を消費する。そのため、`401`になるリクエストもこの予算を消費する（リクエストが消費するのは自分の接続元の予算だけであり、署名の不正なリクエストも、ダイジェストと署名の検証の処理の前に量を抑えられる。security-critic、G6のレビューのラウンド2）。検証の後に、`keyid`〔未検証なら接続元〕単位の予算を消費する（`401`で拒否したリクエストはこちらを消費しない）（§7.5）。`nonceCache`・`rateLimiter`・SQLite接続は`createApp()`呼び出しごとに生成する（モジュールレベルのシングルトンにしない）。これにより、テストの`createApp().listen(0)`は毎回独立した状態を持つ（`vi.resetModules()`等の工夫が不要）一方、本番では`src/index.ts`が`createApp()`をプロセス起動時に1回だけ呼ぶため、動作上の違いは生じない。

## 8. エラーハンドリング方針

- `symbol/restClient.ts`の`restRequest`は、Symbol REST Gatewayが非2xxを返した場合に`SymbolRestError`（HTTPステータスを保持）を送出する。メッセージは固定の文（`the Symbol node answered HTTP <ステータス>`）で、APIの応答に載るため、ノードの本文は入れない。ステータスは、`401`・`407`（symqsl自身の認証の拒否と紛らわしい）と`400`未満を`502`にし、それ以外はそのまま返す。ノードの答えたステータスは`nodeStatus`に残し、中継（§6.2）の一時的な失敗かどうかの判断はそれで行う。2xxでもJSONでない・大きすぎる応答（`nodeStatus`なしの`502`）は、プロキシのエラーページなどとして一時的な失敗に数える。リダイレクトには従わない（`redirect: 'error'`）。要求とノードの本文の先頭（64KiBまで読み、制御文字・行と段落の区切り・双方向の制御文字・幅のない文字を空白にして300文字まで）は`detail`に入れ、サーバーのログにだけ出る。応答の本文は4 MiBまで読み、超えた場合・JSONでない場合は`502`の`SymbolRestError`にする（TODO-090）。
- `src/routes/validation.ts`は、リクエストボディ・パスパラメータ・クエリパラメータの形式を各ルートハンドラの先頭で検証し、不正な場合は`ValidationError`を送出する。検証対象は、64桁16進数のハッシュ（`requireHexKey`）、署名済みペイロードの形状（`requirePayloadObject`: `{payload: string}`。`payload`だけから`{"payload": ...}`を作り直して返すため、他の項目はノードへ中継しない）、デタッチドコサインの形状（`requireCosignature`: `{version, signerPublicKey, signature, parentHash}`、`version`は10進数の文字列、各鍵・ハッシュは64桁16進数、`signature`は128桁16進数。この4項目だけから作り直して返す）、証明の検索の高さの上限（`optionalSearchHeight`: 任意、1〜15桁の正の整数）。
- `src/app.ts`のエラーハンドラは、`SymbolRestError`であればそのステータスを、`ValidationError`であれば`400`を、`error.status`が4xxまたは503の数値であれば（`express.json()`が不正なJSON構文に対して送出する`SyntaxError`、`ServiceUnavailableError`など）そのステータスを返し、それ以外の例外は`502`にマップする。
- リクエストボディが未指定・非オブジェクトの場合に備え、各ルートハンドラは`requestBody()`（`routes/validation.ts`）で`req.body`を空オブジェクトに正規化してから検証する。これを怠ると、欠落したボディへのプロパティアクセスが`ValidationError`ではなく素の`TypeError`となり、意図せず`502`にマップされてしまう。
- `validation.ts`が検出しない種類の不正入力（symqslの事前検証を通過したがSymbol REST Gateway側で不正と判断されるもの、例: 署名が対象データと一致しない）は、そのバリデーションエラーをそのまま透過する。
- `src/auth/errors.ts`の`AuthenticationError`（401）・`RateLimitError`（429）、`src/routes/httpErrors.ts`の`ConflictError`（409）・`NotFoundError`（404）・`GoneError`（410）・`ServiceUnavailableError`（503）、`src/qsl/qslService.ts`の`InvalidQslSubmissionError`（400）は、いずれも`readonly status`プロパティを持つプレーンな`Error`サブクラスであり、`app.ts`の既存の汎用フォールバック分岐（`error.status`が4xxの数値であればそのステータスを使う）でそのまま処理される（503はこの分岐が4xxに加えて明示的に通す唯一の5xx）。`SymbolRestError`・`ValidationError`のような専用`instanceof`分岐は不要（追加しても害はないが、必須ではない）。

## 9. テスト方針

- 現状は`qsl/message.ts`・`routes/validation.ts`・`client/adif.ts`・`http/signatureBase.ts`・`http/contentDigest.ts`・`auth/`配下の各モジュールの純粋関数（ネットワークI/Oを伴わないエンコード/デコード・入力検証・ADIF変換・署名検証ロジック）をvitestで単体テストしている。`qslService.ts`の`extractConfirmedQslCard`も、実際のSymbol REST Gatewayのconfirmed transaction JSON形状を模したfixture（アドレスは`symbol-sdk`で算出）を使い、ネットワーク非依存で単体テストしている（`qslService.test.ts`）。正規のカード（2本の順序の入れ替え、base32表記のアドレスを含む）を受け入れ、15種類の偽造・不正（アグリゲートコンプリート、埋め込みの本数違い、メッセージの本数違い、発行アカウントによる確認応答の署名、宛先違い、転送以外、モザイクの送付、JSONでないメッセージ、オブジェクトでないJSON、必須項目の欠けたJSON、不正なアドレス）を409で拒否することと、`GET /qsl/:hash`のルート経由の200・409を確かめる。テスト容易性のため`extractConfirmedQslCard`はexportしている。`src/symbol/address.test.ts`は、公開鍵からのアドレス算出が`symbol-sdk`と一致することを確かめる。`client/webDisplay.test.ts`は、`web/display.js`の`displaySafe`がCLIの`displaySafe`と同じテストベクトルで同じ結果を返すこと（改行のエスケープだけが異なること）と、`decodeMessage`が復号できない入力で`undefined`を返すことを確かめる。Webページの画面操作（フォーム送信・表示）は自動テストの対象外である（`src/app.test.ts`は配信とヘッダーだけを確かめる）。`src/config.ts`は、vitestの下（環境変数`VITEST`がある場合）では`.env`を読まない。手元の`.env`の設定（`AUTH_MODE=required`等）でテストの結果が変わらないようにするためである（TODO-056）。同時に走る中継の上限を確かめるテストは、固定の待ち時間ではなく、中継のスタブに入ったことを知らせるPromiseを待ってから2つ目のリクエストを送る（遅い環境でも順序が入れ替わらない。TODO-035 (3)）。
- 例外として、`client/transactionBuilder.ts`の`buildQslAggregateBonded`が生成するトランザクションの**構造**（署名者の組み合わせ）はネットワーク非依存でオフライン検証可能かつ、セキュリティ上の重大な前提（相手局が必須コサイン者であること）を将来にわたって保証する価値が高いため、`client/transactionBuilder.test.ts`として単体テスト対象にしている。実際の署名・アナウンス自体（ネットワーク通信を伴う部分）はテスト対象外のまま。
- `npm test`は、この端末（`localhost`・`127.x.x.x`・`[::1]`）以外と通信しない（TODO-086）。`vitest.config.ts`の`setupFiles`の`test/noNetwork.ts`が、それ以外への`fetch`を拒否し、試みたテストを（コードが拒否を握りつぶした場合も）失敗させる（モジュールの読み込み時や`beforeAll`の試みは最初のテストを、最後のテストの後の試みはそのファイルを失敗させる）。Symbol REST Gatewayへの問い合わせは、各テストで`vi.mock`により`src/symbol/restClient.ts`・`src/symbol/networkInfo.ts`の関数を差し替える。実際のテストネットノードの確認は、意図して書いた`*.live.test.ts`（`src/symbol/testnet.live.test.ts`: ネットワークの識別子・生成ハッシュのシード・通貨のモザイクID〔`'`の桁区切り〕・メッセージの上限・期限の上限・ネットワーク時刻・手数料の倍率と、TODO-002で確定したカードの`getQslCard`）に分け、`npm run test:live`（`vitest.live.config.ts`）で実行する。これは`.github/workflows/live-testnet.yml`で週1回と手動で実行し、pushやPRの合否には使わない（失敗はノードやAPIの変化、またはノードの停止の知らせとして扱う。テストネットがリセットされた場合は、固定の値と確定したカードを置き換える）。署名・アナウンスなど資金を動かす経路は、引き続き実際のテストネットで手動で確かめる（TODO-002・TODO-050、[技術者向けの文書](../technical-guide/technical-guide.md)参照）。
- `src/auth/**`のテストは`node:crypto`が生成するEd25519キーペアのみを使い、`symbol-sdk`を一切importしない（§1・§7.3で述べた「サーバーは`symbol-sdk`に依存しない」という不変条件を、テストコードでも崩さないため）。`client/httpSignature.test.ts`は逆に`symbol-sdk`（`accountFromPrivateKey`）で署名を作り、`src/auth/requestVerifier.ts`の実際の検証関数に通すことで、クライアント・サーバー間の相互運用性（署名フォーマットの一致）を検証している。`src/app.test.ts`には、`req.path`ではなく`req.originalUrl`から`@path`を組み立てていることを保証する統合テスト（実際にマウントされたルートへ、本物の署名付きリクエストを送る）がある（§7.1参照）。
- `src/symbol/transactionPayload.test.ts`・`src/qsl/qslService.test.ts`（`assertConsistentQslSubmission`）・`client/spendingLimits.test.ts`は、`client/transactionBuilder.ts`で実際にトランザクションを構築して検証する（`symbol-sdk`は開発時依存のためテストからは利用できる。サーバーの本番コードは引き続き`symbol-sdk`に依存しない）。サーバー側のハッシュ算出・署名検証がSDKと一致すること、不整合な組み合わせ（ハッシュの不一致、ペイロードの入れ替え、別のアグリゲートをロックするハッシュロック、署名者の不一致、別ネットワークのシード、広告値と異なるモザイク・量・期間、最低手数料に満たない手数料）を拒否することを確かめる。`src/app.test.ts`は、`submissionContextProvider`で検証の比較対象を、`relayQslCard`で中継処理を差し替え、ネットワーク通信を伴わずにルート経由の応答を確かめる。対象は、400応答（不整合な申請、リクエスト署名の`keyid`と署名者の不一致）、503応答（全体の上限を0にした場合、署名者あたりの上限に達した場合）、409応答（処理中の申請の再送。最初の申請が終わった後は再び受け付けること）である。
- 承認前の検証（TODO-032）は2つのテストで確かめる。`client/transactionBuilder.test.ts`は、実際に構築したアグリゲートから`GET /qsl/:hash/pending`相当の値を取り出して`verifyPendingQslCard`に通す。正規のQSLカードを受け入れること、承認局の口座からの送金を3本目として埋め込んだアグリゲート（R9の攻撃）・確認応答側で送金する2本構成のアグリゲート（サーバーの粗い確認を通過する型）・同じ内容で別の種別や版のアグリゲート・宛先が承認局でないアグリゲート・改ざんした値・不正な形式の値を拒否することを確かめる。`src/qsl/message.test.ts`は`decodeQslMessageStrict`の拒否条件を、`client/displaySafe.test.ts`は表示のエスケープを確かめる。`src/qsl/waitForConfirmation.test.ts`は、`getTransactionStatus`をモックし、404やタイムアウトの後も確定まで問い合わせを続けること、`failed`で直ちに中断すること、期限で諦めることを確かめる。`src/qsl/pendingQslCard.test.ts`は、`restClient.getPartialTransaction`をモックし、`getPendingQslCard`の項目の取り出し・409・不正な応答の拒否と、ルート経由の400（不正なハッシュ）・409・200を確かめる。ノードの404がそのまま404になることは、`GET /qsl/:hash`と共通のエラーハンドラ（`SymbolRestError`のステータスを使う）に依存しており、このルートでは自動テストしていない。CLIの対話処理（`runApprove`の確認プロンプト）も自動テストの対象外である。
- TODO-040のテスト: `src/qsl/qslService.test.ts`は、期限の検証（端末の時計が数秒〜30分進んでいる・遅れている場合に受け付けること、時計の大きなずれ、1時間未満の承認期限、ハッシュロックより長いアグリゲートの期限、ネットワークの上限を使うこと）を、`client/transactionBuilder.test.ts`は`approvalWindowHours`を、`src/qsl/pendingQslCard.test.ts`は`listPendingQslCards`（QSLカードの形でないもの・不正なハッシュ・取得に失敗したものの読み飛ばし、ページ送りと`truncated`）と`GET /qsl/pending`（400、`/:hash`に捕まらないこと、レート制限）を、`src/symbol/networkInfo.test.ts`はネットワークの設定値の期間の解析とネットワーク時刻の取得（不正な値でエラーになること）を確かめる。`GET /qsl/pending`の同時実行数の上限による503も確かめる。CLIの`pending`コマンドの絞り込み（自局が発行したものの除外）は、後に`client/cli.readCommands.test.ts`（下記）で確かめるようになった。CLIの承認期限2時間未満での作成の拒否、`TRUST_PROXY`の配線は、自動テストの対象外である。
- 目的適合性の課題への対応（2026-10-25）のテスト: `src/symbol/transactionPayload.test.ts`は、`embeddedTransactions`が`symbol-sdk`で構築したQSLアグリゲートの埋め込み転送（署名者・宛先・モザイク数・メッセージ）を正しく読むこと、大きさの矛盾したアグリゲートと、アグリゲートでないものを拒否することを確かめる。`src/qsl/qslService.test.ts`は、事前検証の13〜15項目目（上限を超えるメッセージ、最低手数料に満たないアグリゲート、自局宛てのカード、3本目の転送、宛先の食い違い）と、確定済みのハッシュロックによる再送（2時間の期限を過ぎても受け付け、承認期限の1時間前を過ぎると拒否）を確かめる。`src/qsl/waitForConfirmation.test.ts`は、確定待ち中の`5xx`・接続の切断を許容し、その他の`4xx`では中断すること、`relayQslCard`がハッシュロックのアナウンスへの`5xx`の後も確定待ちを続けること、アグリゲートのアナウンスの一時的な失敗を再試行し、失敗し続けると`AggregateRelayError`になること、一時的でない失敗は再試行しないことを確かめる。`src/symbol/networkInfo.test.ts`はメッセージの最大長とネットワーク識別子の取得を、`client/spendingLimits.test.ts`はネットワークの一致の確認とメッセージの最大長の扱いを、`client/transactionBuilder.test.ts`は自局宛ての拒否とメインネット用の構築を、`src/qsl/message.test.ts`は`assertQslMessageFits`（文字数ではなくバイト数で数えること）を確かめる。`client/submissionFile.test.ts`は、保存ファイルの書き出しと読み戻し、不正なファイル（JSONでない、`null`、別の形式、未知のネットワーク、文字列でない値）の拒否を確かめる。`src/qsl/waitForConfirmation.test.ts`は、`currentSubmissionContext`の再送の判定（確定済みなら`true`、404・未確定なら`false`、その他のエラーは失敗）と、ハッシュロックのアナウンス後の失敗がすべて`AggregateRelayError`になること、`429`を一時的な失敗として扱うことも確かめる。`src/qsl/qslService.test.ts`は、コサイン分を含まない手数料、署名後に差し替えた埋め込みトランザクション、コサインの付いた申請、別のネットワークの申請の拒否も確かめる。さらに、`src/qsl/qslService.test.ts`のテストは、SDKで直接組み立てた正しい形を受け入れることを対照として、バージョン1でない埋め込み転送、別のネットワークを示す埋め込みヘッダー、別のネットワークの宛先アドレスの拒否を、`src/symbol/transactionPayload.test.ts`は0でない予約フィールド（アグリゲート・埋め込みヘッダー・転送本体）とパディングの拒否を、`src/qsl/waitForConfirmation.test.ts`はハッシュロックとアグリゲートのアナウンスへの`429`の扱いと、再送時に確定済みのハッシュロックを再アナウンスも確定待ちもしないことを確かめる。`src/app.test.ts`は、ルートが`validateQslSubmission`の`hashLockConfirmed`を中継に渡すことを確かめる。CLIの`create`の、失敗時にファイルを残すことと`wx`での書き出し、`resubmit`の実行そのもの（ファイルの読み込みから送信まで）は、自動テストの対象外である。
- `src/auth/accountRegistry.ts`のテストは`createAccountRegistry(':memory:', ...)`でインメモリSQLiteを使い、ファイルシステムに触れない。`src/app.test.ts`・`src/routes/accounts.test.ts`も同様に、アカウントレジストリのDBパスを`:memory:`で上書きしている（既定の`./data/accounts.sqlite`はテストでは使わない）。

- 読み取りのコマンドの出力の固定（TODO-066、D8の(3)、2026-11-26）: `client/cli.readCommands.test.ts`は、`get`・`pending`・`outbox`・`lookup`・`attest check`を、本物のCLI（`tsx client/cli.ts`）の子プロセスとして、テストの中で立てた偽のsymqsl API（`127.0.0.1`。パスとクエリーが完全に一致するGETにだけ答え、受けた要求を記録する）に対して実行し、標準出力・標準エラー出力・終了コードをスナップショット（`client/__snapshots__/`）で固定する（33件）。対象は、5つのコマンドのそれぞれがサーバーのネットワークの違いで何も読まずに止まること、`get`（承認済み、厳密な確認の失敗〔信頼する証明者がいても証明を判定せず、証明の問い合わせもしない〕、サーバーの`data`と`messageHex`の不一致、交信の時刻・同じ基本のコールサインの注意、確定の時点での証明の判定、問い合わせの失敗・使える確定の時刻が無い・基本のコールサインを取り出せない場合の未検証、保存した送信のファイルの注意、カードのネットワークの違いと欠落、承認待ちの期限、ADIFへの書き出し〔証明の判定・BANDと周波数の警告・厳密な確認の失敗での拒否〕、引数の誤り）、`pending`（偽装したカード、厳密な規則に反するカード、自局が発行したカードを黙って除くこと、不完全な一覧、制御文字・双方向の書式文字のエスケープ、空の一覧）、`outbox`（各状態、次に確かめる時刻、`--prune`とサーバーが偽りうる旨の注意）、`lookup`（再検査を通らない自己申告と不完全な一覧）、`attest check`（信頼する証明者が無い場合、証明済み・取り消し済み・確かめられない場合、不完全な一覧と自己申告が無い場合）である。作るたびに変わる値（署名したトランザクションのハッシュ・期限、確定の時刻、交信の時刻、メッセージ、一時ディレクトリ、サーバーのポート）は、名前付きの記号に置き換えてから比べる。CLIが起動できなかった場合（読み込みの失敗）は、スナップショットにせず失敗させる。処理と表示の分離（§6.11）の間はスナップショットを作り直さず（`vitest -u`を使わない）、このテストが変わらないことで、利用者に見えるものが変わっていないことを確かめる。
- スナップショットを`vitest -u`で作り直して、リファクタリングを通してはならない。出力の変化が意図どおりのときだけ、差分を確かめてから更新する。
- 版番号（TODO-069、2026-11-29）: `client/version.test.ts`は、リポジトリの`package.json`と`packaging/cli/package.json`の`version`が同じであること、CLI（`tsx client/cli.ts`の子プロセス）の`--version`がその版を`symqsl <版>`の形で表示すること、`--version`に他の引数が付くとき、およびコマンドの後に`--version`が付くとき（`outbox --version`等）にエラーになることを確かめる。CIは、インストールした単独パッケージの`--version`も確かめる（技術者向けの文書§2.4）。
- Ed25519の実装（TODO-080、2026-12-06）: `client/ed25519Backend.test.ts`は、`symbol-sdk`のJavaScriptの実装をRFC 8032のテストベクトルと、`node:crypto`・WebAssembly版との鍵・署名の一致（無作為の240件）で確かめ、新しいプロセスで実装の選択（`ed25519Backend.ts`・`facade.ts`・`signatureCheck.ts`のどれを読み込んでもJavaScriptの実装になり、どれも読み込まなければWebAssembly版になること）と、`cli.ts`の最初のimportを確かめる。`client/signatureCheck.test.ts`は、位数の小さい8点・位数の小さい成分を含む公開鍵・標準形でない符号化の拒否と、JavaScriptの実装だけなら通る偽の署名（WebAssembly版は拒否する）を`verifySignature`・`verifyTransactionSignature`が拒否することを確かめる
- MCPサーバーのモード（予定、TODO-066、§6.11）のテスト:MCPのモードについては、名前による起動の拒否と値による警告、子プロセスの環境変数が許可したものだけであること、ツールの入力に鍵・URL・ネットワークが無いこと、テストネット以外のサーバーでのエラー、結果の区分と、判定の理由・`notes`に信頼できない値が入らないこと、すべての文字列の無害化、標準出力にプロトコル以外を書かないこと、MCPのプロセスに鍵の読み込み・署名のモジュールが読み込まれないこと、`create`等の経路でSDKを読み込まないことを確かめる。

- 1つのテストのファイルだけを実行するには`npx vitest run <ファイル>`（例: `npx vitest run src/qsl/message.test.ts`）。
- CI（`.github/workflows/ci.yml`）は、`main`へのpushとすべてのPRで、`typecheck`・`typecheck:client`・`lint`・`format:check`・`test`・`check:versioning`（直前のコミットかPRの基準と比べる）・`build`と、CLIの単独パッケージの組み立てとインストールの確認を実行する。actionsはコミットのSHAで固定する（`release-cli.yml`と同じ。TODO-017）。手元では`npm run verify`が検査を順に実行する（CLIの単独パッケージの組み立ては`-- --cli`を付けたときだけ、インストールの確認は行わない）。

## 10. 既知の技術的注意点（`symbol-sdk` v3 固有）

本節が正本であり、`CLAUDE.md`の「symbol-sdk v3 gotchas」はその写しである。

- パッケージはESM専用（`package.json`の`"type": "module"`）。本プロジェクトも`"type": "module"`＋`tsconfig.json`の`module`/`moduleResolution: "NodeNext"`とし、ソースが`.ts`でも相対importに`.js`拡張子を付ける。
- import元が2つある: `symbol-sdk`（暗号プリミティブ。`PrivateKey`・`PublicKey`・`Hash256`）と`symbol-sdk/symbol`（`SymbolFacade`・`models`名前空間・`calculateTransactionFee`等）。
- `symbol-sdk` v3にはHTTPクライアントが無い。ファサードはトランザクションの構築と署名だけを行い、ノードとの通信は本プロジェクトが行う。
- 型なしディスクリプタ（`facade.transactionFactory.create({ type: 'transfer_transaction_v1', ... })`）は生の文字列・bigintを受け付けて内部で変換するが、生成後のモデルオブジェクトのセッター（例: `transaction.fee = ...`）は、生のbigintではなく`new models.Amount(...)`等でラップした値を要求する。
- `facade.transactionFactory.static.attachSignature(transaction, signature)`は、RESTゲートウェイへそのままPUTするJSON文字列（`{"payload": "..."}`）を返す。別の直列化の手順は要らない。
- `SymbolFacade.cosignTransactionHash(keyPair, hash, detached)`は（インスタンスではなく）静的メソッド。`detached: true`の連署は、`.toJson()`の結果がそのまま`/transactions/cosignature`の本文になる。
- テストネットのノードの`/network/properties`が返す`currencyMosaicId`は、アポストロフィで桁を区切った形（例: `"0x72C0'212E'67A0'8BCE"`）である。`BigInt(...)`で変換する前に`'`を取り除く（`networkInfo.ts`）。

## 11. コーディングスタイル方針

「使用する言語で推奨される適切なスタイルに沿うこと、言語機能を適切かつ効果的に使用すること」をコード品質の方針として掲げる。これは正当性（バグが無いか）とは別の観点であり、`qa-critic`のレビュー観点「Idiomatic style & effective language use」（`.claude/agents/qa-critic.md`）として運用する。

### 11.1 機械的な強制（リンター・フォーマッター）

TypeScriptエコシステムの事実上の標準に合わせ、以下を導入している。

- **ESLint**（`eslint.config.js`）: [`typescript-eslint`](https://typescript-eslint.io/)の`recommendedTypeChecked`＋`stylisticTypeChecked`（型情報を使った規則セット）を採用。`any`の暗黙的な混入、Promiseの誤用、非nullish合体演算子の未使用等、LLMレビューだけでは見落としやすい機械的にチェック可能な項目をここで担保する。lintのみに使う`tsconfig.eslint.json`（`noEmit`、`src/`・`client/`両方とテストファイルを含む）を使用し、ビルド用の`tsconfig.json`・`client/tsconfig.json`には影響しない。
- **Prettier**（`.prettierrc.json`）: フォーマット（改行・引用符・末尾カンマ等）の一貫性を機械的に強制する。対象はソースコード（TypeScript）のみで、プロジェクト文書（Markdown）は対象外（`.prettierignore`で`*.md`を除外。文書は表組みの整形等、人手による意図的な体裁を優先する）。
- `scripts/**/*.mjs`（Nodeのビルド用スクリプト）はコア規則と`process`・`URL`のグローバル変数の定義だけを適用する。生成物の`dist-cli/`はESLint・Prettierの対象外である。
- 閲覧用のWebページ（`web/**/*.js`）は素のJavaScriptで、型検査の対象外である。ESLintはコア規則（`js.configs.recommended`）とブラウザのグローバル変数の定義だけを適用し、`typescript-eslint`の型情報を使った規則（Promiseの誤用等）は適用されない。Prettierの対象には含まれる。重複する表示ロジックは`client/webDisplay.test.ts`で補う。
- `client/`・`src/`では、`symbol-sdk`の`Bip32`のインポートをESLintの`no-restricted-imports`で禁止している（`Bip32`はパッケージのルートからだけ公開されている。動的な`import()`はこの規則では検出できない）。`Bip32`（ニーモニック・HD鍵）は、脆弱性の報告がある`bitcore-lib`系（固定版の`bn.js`、修正版の無い`elliptic`）の上で動くため、使わないことを前提にそのリスクを受け入れている（[TODO-046](../../todo/TODO.md)）。
- `client/`・`src/`では、`symbol-sdk/symbol`の`Verifier`のインポート（ESLintの`no-restricted-imports`）と、`verifyTransaction`というプロパティ・`SymbolFacade.Verifier`の使用（`no-restricted-properties`）を禁止している。`symbol-sdk`のJavaScriptのEd25519の検証は位数の小さい公開鍵に対する偽の署名を通すため、署名の検証は`client/signatureCheck.ts`を通す（TODO-080）。例外は`signatureCheck.ts`とそのテストだけ。動的な読み込みや別名を介した参照は検出できない
- コマンド: `npm run lint` / `npm run lint:fix` / `npm run format` / `npm run format:check`。

### 11.2 `typescript-eslint`とTypeScript 7系の非互換について

本プロジェクトはTypeScriptのネイティブコンパイラ版（7系）を採用していたが、2026-09-13時点で`typescript-eslint`はTS 7系を明示的に非サポートとしている（実行時エラーで拒否される。[typescript-eslint/typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)で対応が追跡されている）。型情報を使ったリンタールール（`any`乱用検出等、本方針の中核）を機能させるため、`typescript`パッケージを`typescript-eslint`が対応する最新の6.0系（`~6.0.3`）に一時的にダウングレードしている。上記Issueで7系対応が入り次第、7系への復帰を検討する（[プロジェクト管理文書 決定ログ](../project-management/project-charter.md#5-意思決定ログ)参照）。

### 11.3 LLMレビュー（`qa-critic`）が担う範囲

リンターは構文パターンで検出できる項目に限られる。`qa-critic`は、型システムの表現力を活かせていない箇所（`any`・型アサーションへの安易な逃避で本来ある判別可能なユニオン型や`readonly`を使っていない等）や、このプロジェクトの既存の慣習（下記）に反する設計判断など、機械的なルールだけでは拾えない「イディオムとして自然か」を判断する。リンターがクリーンな状態であることを前提に、その先の判断を担う。

このプロジェクトの慣習（2026-12-06、TODO-085で実際のコードに合わせて定めた）:

- エラーは`Error`を継承したクラスとし、呼び出し側が`instanceof`で区別できるようにする（例: `AggregateRelayError`・`SymbolRestError`）。
- 小さく自己完結した、メモリ上の構造で、インスタンスを複数作るもの（レートリミッター・nonceのキャッシュ・同時実行の上限）は、フィールドを`private`・`readonly`にしたクラスにしてよい。
- Expressの組み立てと、状態や依存を受け取る部品（アプリ・ルーター・認証のミドルウェア・アカウントの登録簿）は、依存を受け取る関数（`createX(deps)`）が返す形にする（例: `createApp`・`createQslRouter`・`createRequireSignedRequest`・`createAccountRegistry`）。
- ドメインのサービス（`qslService.ts`・`directoryService.ts`・`restClient.ts`等）は、モジュールの設定（`config`）を読み、関数をエクスポートするモジュールとする。
- プロセスに1つのキャッシュは、モジュールの変数に持つ（例: `networkInfo.ts`・`facade.ts`）。
- それ以外は、エクスポートした普通の関数とする。

## 12. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名への移行: `facade.ts`・`transactionBuilder.ts`を`src/symbol/`から`client/`へ移動し、モジュール構成図・§4・§5・§6を更新 |
| 0.3.0 | 2026-09-13 | ADIFインポート/エクスポート（`client/adif.ts`）を追加。新規§5として挿入し、以降の節番号を1つずつ繰り下げ |
| 0.4.0 | 2026-09-13 | コーディングスタイル方針（新規§10）を追加。ESLint（`typescript-eslint`）・Prettier導入、および`typescript-eslint`のTS7非対応に伴う`typescript`の6.0系への一時ダウングレードを記録 |
| 0.5.0 | 2026-09-13 | Critical修正: `buildQslAggregateBonded`に相手局を署名者とする確認応答用の埋め込みトランザクションを追加し、相手局のコサインを構造的に必須化（`security-critic`初回レビューのCritical指摘対応）。§4・§6.4・§7を更新、`client/transactionBuilder.test.ts`を新規追加。ラウンド2レビューのLow指摘を受け、`extractQslData`のfixtureテスト（`qslService.test.ts`）も追加 |
| 0.6.0 | 2026-09-22 | サーバー・クライアント間認証とアカウントレジストリの実装完了（TODO-028）を反映。新規§7「HTTPリクエスト署名の検証（`src/auth/`）」を挿入し、以降の節番号を1つずつ繰り下げ（旧§7〜§11 → §8〜§12）。§1のモジュール構成図に`src/http/`・`src/auth/`・`client/httpSignature.ts`を追加し、「client/がsrc/から借用するファイル」を2つから4つに更新。§8（旧§7）に新しいエラークラス、§9（旧§8）に新しいテストファイルを追記 |
| 0.7.0 | 2026-09-22 | DXペディション向けの任意項目（`frequencyMhz`・`dxccEntity`・`cqZone`・`ituZone`）のADIF対応関係を§5に追記 |
| 0.8.0 | 2026-10-08 | リソース枯渇対策（R7・TODO-015）と支出上限チェック（R8・TODO-016）を反映。§1のモジュール構成図に`symbol/transactionPayload.ts`・`routes/concurrencyLimiter.ts`・`client/spendingLimits.ts`を追加。§6.2を検証・中継の2関数構成に改め、事前検証（手順0）、処理中の重複リクエストの拒否、同時実行数の上限（全体・署名者ごと）を追記。新規§6.5を追加。§8・§9に新しいエラークラスとテストを追記 |
| 0.9.0 | 2026-10-09 | 承認前の内容確認（リスクR9・TODO-032）を反映。§4に`verifyPendingQslCard`、組み立て直してハッシュを照合する方式の理由、メッセージの厳密な復号（作成側の同じ検証を含む）を追記。§6.2に、REST呼び出しのタイムアウトと、確定待ちで404・タイムアウトを許容する処理（TODO-034）を追記。§6.3を更新し、新規§6.6`getPendingQslCard`を追加。§1・§9を更新 |
| 0.10.0 | 2026-10-09 | 承認期限の延長と自分宛ての承認待ち一覧（TODO-040）を反映。§4のデッドラインの説明を更新し、§6.2の事前検証を12項目に、新規§6.7`listPendingQslCards`を追加。§9にテストを追記 |
| 0.11.0 | 2026-10-10 | 閲覧用のWebページ（TODO-031）とそのレビュー指摘を反映。§1に`web/`・`symbol/address.ts`・`client/webDisplay.test.ts`を追加し、`app.ts`の責務（全レスポンスのセキュリティヘッダー、静的配信の位置）を追記。§2.2の`approved`の判定条件と§6.4を、確定済みトランザクションの形状検証（`extractConfirmedQslCard`。メッセージがQslCardDataの型を満たさない場合も409）と2つの公開鍵の返却に改訂。§6.6の関数名を修正。§9にテストを、§11.1に`web/`のlintの範囲を追記 |
| 0.11.1 | 2026-10-25 | 依存パッケージの脆弱性対応に伴い、§1の`app.ts`にリクエスト本文の圧縮の拒否を、§11.1に`Bip32`のインポートの禁止（TODO-046）を追記 |
| 0.12.0 | 2026-10-25 | 目的適合性の課題への対応。§1に、`networkInfo.ts`のメッセージの最大長・ネットワーク識別子、`transactionPayload.ts`の埋め込みトランザクションの読み取り、ネットワークごとの`facade.ts`、`cli.ts`の`resubmit`・`--network`を反映。§6.2の事前検証を15項目にし、再送（TODO-036）、一時的なエラーの扱いとアグリゲートのアナウンスの再試行（TODO-038）、`AggregateRelayError`を追記。§9にテストを追記 |
| 0.12.1 | 2026-10-25 | 0.12.0のレビュー指摘を反映。§1に`client/submissionFile.ts`を追加。§4の手数料計算にコサイン1件分を追記（TODO-033）。§6.2に、マークルルートの照合・予約フィールドとパディング・コサインの有無・ネットワークとバージョンの照合、コサイン分を含む手数料の判定、`429`の扱い、ハッシュロックのアナウンス後の失敗をすべて`502`とすることを追記。§9にテストを追記 |
| 0.12.2 | 2026-10-25 | §6.2: 再送では確定済みのハッシュロックを再アナウンスせず確定も待たないこと、中継の失敗時のメッセージを修正（security-criticラウンド2の指摘） |
| 0.12.3 | 2026-10-25 | §6.2の一時的な失敗の一覧に`429`を追記。§9のテストの記述を更新（qa-criticラウンド2の指摘） |
| 0.12.4 | 2026-10-25 | §6.2: `502`にする範囲の記述を外部設計書に合わせ、確定待ちの失敗の確かめ直し、再送時に確かめない項目（8・9項目目）と12項目目の期間を追記。§9のファイル名を修正し、ルートの配線のテストを追記（security-critic・qa-criticラウンド3の指摘） |
| 0.12.5 | 2026-11-13 | §5のADIFの1件制限の理由を、要求仕様書§6の改訂（一括発行のスコープ外からの除外）に合わせて修正 |
| 0.13.0 | 2026-11-13 | §1に`client/tsconfig.build.json`・`packaging/cli/`・`scripts/build-cli-package.mjs`（CLIクライアントの単独パッケージ、TODO-047）を追加し、§11.1に`scripts/`と`dist-cli/`の扱いを追記 |
| 0.13.1 | 2026-11-13 | §1の`packaging/cli/`・`scripts/build-cli-package.mjs`の説明を、依存の固定と同梱・ファイル一覧の検証・`--release`に合わせて更新 |
| 0.13.2 | 2026-11-14 | §5のADIFの説明の、一括作成・一括承認の設計予定の記述を、決定したFR-6への参照に更新 |
| 0.14.0 | 2026-11-14 | コールサインの対応表の第1段階（TODO-049）: §1のモジュール構成に`src/directory/`・`routes/callsigns.ts`・`client/callsignResolution.ts`・`client/knownCallsigns.ts`を追加し、§6.8を新設 |
| 0.15.0 | 2026-11-15 | TODO-002の実証で見つかった課題への対応: §1に`client/pollUntil.ts`を追加し`keyInput.ts`の説明を更新（rawモードの伏せ字入力、環境変数の鍵を使ったことの表示）。§5に、ADIFへの出力時の`BAND`の変換（TODO-055）を追記。§6.8に、`create --to-callsign`の鍵の入力の順序、`claim`の確定待ち、署名するアカウントの表示、`create`の中断時の案内（TODO-054）を追記 |
| 0.16.0 | 2026-11-15 | §1に`client/approvalNotice.ts`を追加し、§6.9に承認期限の案内（`create`・`resubmit`の依頼文と確かめる日時、`get`の承認期限の表示）を追加（TODO-060・TODO-059の一部。承認期限の運用ルールの再評価） |
| 0.17.0 | 2026-11-15 | 公開前のレビュー（G4・G6）の指摘への対応を反映。§1の`signatureBase.ts`に登録の署名対象を追記。§5に、`create`のファイルのUTF-8としての厳密な読み込み（`decodeUtf8Input`）と、`get --format adif`が表示可能なASCII以外の項目を出力せず警告すること（`adifFieldsLeftOut`）を追記。§6.1に`GET /network/params`が返す`maxApprovalWindowHours`・`blockGenerationTargetSeconds`・`maxMessageSize`・`network`と読み取りのレート制限を追記。§6.2に事前検証の2段階化（`assertQslSubmissionShape`、`beforeNodeQueries`による`QSL_CREATIONS_PER_MINUTE`の消費。TODO-035の改善の記述を置き換え）と接続元IPごとの同時実行数の上限を、§6.5に`assertServerNetwork`を呼ぶコマンド（`claim`・`lookup`・`register`）を、§6.3にハンドラによるコサインの検証（形式・`version`、Ed25519署名、署名者と`keyid`の一致、`QSL_APPROVALS_PER_MINUTE`、4項目だけの中継）を追記。§6.6・§6.7に読み取りと`GET /qsl/pending`のレート制限の変更を、§6.9に`202`の後も保存ファイルを残すこと・応答のエスケープとIDの照合・`get`の削除の案内を追記。§7.4に登録の署名対象（`registrationChallengeMessage`）とその理由、`register`のネットワークの確認を、§7.5に署名付きのリクエストの接続元IP単位の上限を追記。§7.6・§8の対象エンドポイントと`requireCosignature`の説明を更新 |
| 0.17.1 | 2026-11-15 | 公開前のレビュー（G4・G6）のラウンド2の指摘への対応を反映。§1に`src/auth/clientKey.ts`を追加し、§7.5に接続元ごとの制限のキー（IPv4のアドレス、IPv6の/64、IPv4射影アドレスはIPv4）を追記。§6.2・§6.7・§7.5の`req.ip`を`clientKey(req)`に更新。§7.6: 接続元単位の予算は署名の検証より先に消費し、`401`でも消費することに修正（「予算を消費しない」を訂正）。§6.1・§6.6にサーバー全体の読み取りの上限（`READS_PER_MINUTE`）を追記。§8の`requirePayloadObject`が`payload`だけを中継することを追記。§5に、`get --format adif`が文字列でない項目も出力しないことを追記。§6.9の保存ファイルを残す期間と`get`の案内を、別のサーバーまたはブロックエクスプローラーでの確認に合わせて修正 |
| 0.17.2 | 2026-11-15 | 公開前のレビュー（G4・G6）のラウンド3の指摘への対応を反映。§6.2の2: 使われなくなった`BusyError`の記述を、内側の`tryRun`の結果を外側の結果として返し、どちらかが`undefined`なら503にする、に修正。§7.5: IPv4射影アドレスは表記を問わずIPv4として扱うこと、`req.ip`がIPアドレスでない場合の扱いと一度だけの警告を追記 |
| 0.17.3 | 2026-11-22 | 公開前の小さな修正（バッチA）を反映。§3: 厳密な復号で必須項目の空の値を拒否（TODO-035 (7)）、CLIのエラー出力の`displaySafeLine`（TODO-035 (5)）。§9: テストが手元の`.env`を読まないこと（TODO-056）と、`src/app.test.ts`の固定の待ち時間の除去（TODO-035 (3)） |
| 0.18.0 | 2026-11-22 | TODO-058: §1に`src/routes/chain.ts`・`src/symbol/chainReads.ts`・`client/chainStatus.ts`を追加。§6.8に、`claim`の状態の追跡と拒否の理由の表示、`create`・`claim`の残高の確認、メインネットで環境変数の鍵を使う`create`の確認、`--to-callsign`の食い違いの事前の確認、`resubmit`・`register`のアドレスの表示、`--expect-account`、新しい読み取りのサーバー側の処理を追記 |
| 0.19.0 | 2026-11-22 | §6.9: 送ったカードの手元の記録と`outbox`（TODO-059）、`--ics`（TODO-060 (4)）、`client/ownerOnlyFile.ts`を追記。§1に`outbox.ts`・`calendar.ts`・`ownerOnlyFile.ts`を追加 |
| 0.20.0 | 2026-11-22 | TODO-062: §1に`fairShareLimiter.ts`と`clientKey.ts`の予約の単位を追加。§7.5にサーバー全体の上限の公平な配分（`FairShareRateLimiter`・`reserveKey`）を追記。§6.7の全体の上限の記述を更新 |
| 0.21.0 | 2026-11-22 | §6.10（第三者による証明、TODO-023）を追加し、§1に関係するモジュールを追加 |
| 0.22.0 | 2026-11-22 | §7.1: 署名対象に`@authority`を加えた（TODO-029） |
| 0.22.1 | 2026-11-22 | §6: `get`もサーバーのネットワークを確かめ、違えば止まることを追記し、承認期限の表示の説明を合わせた（TODO-044の検証手順書のqa-criticの指摘） |
| 0.23.0 | 2026-11-23 | TODO-064: `extractConfirmedQslCard`がネットワークを照合し、`network`・`messageHex`を返す。`get`の検証（`client/cardVerification.ts`）を追加。証明の判断に確定の時刻の条件を追加。`network`の無いサーバーを拒否する |
| 0.24.0 | 2026-11-25 | §6.11 MCPサーバーのモード（TODO-066、未実装）の設計と、§1のモジュール構成・§9のテスト方針の予定を追加（同日の評価を受けて、読み取りと署名のモジュールの分離、MCP専用の入口、結果の区分、環境変数の検査、権限、取り込まれたコードの点検を補った）。§1の`cli.ts`のサブコマンドと`client/tsconfig.json`の記載の漏れを修正 |
| 0.24.1 | 2026-11-26 | §9: 読み取りのコマンドの出力を固定するテスト（`client/cli.readCommands.test.ts`、TODO-066のD8の(3)）を追加 |
| 0.25.0 | 2026-11-26 | TODO-066のD8の(4): 読み取りと署名のモジュールの分離（`signedApi.ts`・`qslCard.ts`・`attestationVerify.ts`）と、読み取りのコマンドの処理と表示の分離（`client/commands/`）を、§1・§4・§6.10・§6.11に反映。`qa-critic`・`security-critic`の指摘で、`CheckedServer`の実行時の確認、`judgeCardAttestations`の厳密な確認の守り、読み込みのグラフのテスト、MCPで残る作業の一覧を補った |
| 0.25.1 | 2026-11-27 | 2026-11-27の公開前点検の指摘: `client/`が借用する`src/`のファイルを6つに訂正（`directory/attestation.ts`）。§1に`src/envParsers.ts`・`client/consent.ts`・`client/signingAccount.ts`を追加し、`routes/callsigns.ts`が証明・取り消しも扱うこと、`commands/`はMCPのモードが予定であることを明記。§4: `GET /callsigns/attestations`の180秒の時間制限と、`create`が署名の前に`qsoDateTimeUtc`の実在するUTCの日時の形を確かめること（`assertQsoDateTimeIsUtc`）を追記。§5: ADIFの`QSO_DATE`・`TIME_ON`の形の拒否を追記。§6.5: サーバーのネットワークを確かめるコマンドに`outbox`・`attest`を追加。§9: `pending`の自局発行の除外は`client/cli.readCommands.test.ts`で確かめていると訂正。§5: エクスポートが秒の無い`qsoDateTimeUtc`をHHMMの`TIME_ON`にすることを追記 |
| 0.25.2 | 2026-11-29 | 版番号を1つにしたこと（TODO-069）を反映。§1の`cli.ts`に`--version`、`client/version.test.ts`、`build-cli-package.mjs`の版の一致の検査を追記。§9に`client/version.test.ts`を追加（`qa-critic`の指摘で、コマンドの後の`--version`の拒否も記載） |
| 0.26.0 | 2026-12-06 | §1: `packaging/cli/third-party/`（同梱物の一覧とライセンスの文面）と、`build-cli-package.mjs`の同梱物の照合・ブラウザ用のビルドの除去・`THIRD_PARTY_NOTICES.md`の作成を追記。§6.11の`build-cli-package.mjs`の変更を、名前の許可リストから同梱物の一覧に合わせた（TODO-068） |
| 0.27.0 | 2026-12-06 | §1に`client/ed25519Backend.ts`（`symbol-sdk`のEd25519をJavaScriptの実装に切り替える）と`client/signatureCheck.ts`（JavaScriptの実装の検証が受け入れる位数の小さい公開鍵・S = 0を拒否する）を追加。§6.11に子プロセスのEd25519の実装、§9に2つのテスト、§11.1に`Verifier`・`verifyTransaction`の使用の禁止を追記（TODO-080） |
| 0.27.1 | 2026-12-06 | §11.1: ESLintの禁止の対象に`SymbolFacade.Verifier`を追加（TODO-080） |
| 0.28.0 | 2026-12-06 | §1に`scripts/changelog.mjs`（`--release`の`CHANGELOG.md`の検査、TODO-069）を追加し、`build-cli-package.mjs`の`--release`が拒否するものの記述を補った |
| 0.29.0 | 2026-12-06 | §1に`scripts/versioning.mjs`・`check-versioning.mjs`・`doc-bump.mjs`・`install-hooks.mjs`（版と変更履歴の機械的な検査とpre-commitフック、TODO-082）を追加 |
| 0.30.0 | 2026-12-06 | §1に`todo.mjs`・`verify.mjs`・`review-log.mjs`・`upstream-status.mjs`を追加。`check-versioning.mjs`が名前の変わった文書と版の見出しの削除を検査する |
| 0.31.0 | 2026-12-06 | §1（鍵をCLIの引数で受け取らない・`--yes`と`create`・`web/`の日英とアクセシビリティ・フックの基準とNode.jsの更新）、§6.9（単独の`npx symqsl`を出さない）、§9（スナップショットの更新・1ファイルのテスト・CI）、§10を正本に、§11.3にコーディングの慣習を定めた（TODO-085） |
| 0.32.0 | 2026-12-07 | §7: nonceのキャッシュを2世代に分け、照会のたびに全件を走査しないこと、nonceを64文字までとすること、レート制限は窓が過ぎたキーをその場で数え直すことを記載し、§7.5の誤った前提（署名が増加の歯止めになる）を改める（2026-12-07のレビューの指摘の修正） |
| 0.33.0 | 2026-12-07 | §7: リプレイ防止の組の数の上限（`NONCE_CACHE_MAX_ENTRIES`。接続元の単位ごとの持ち分で`source-busy`→`429`、全体の上限で`busy`→`503`、追い出さない）を記載し、§7.6のミドルウェアの説明に加える |
| 0.34.0 | 2026-12-07 | §7: 期限切れのチャレンジを消費済みのものも含めて索引で削除し（1回に1000行まで）、`ACCOUNTS_PER_IP_PER_MINUTE`・`ACCOUNTS_PER_MINUTE`で有効期限内の行を、`ACCOUNT_REGISTRY_MAX_ACCOUNTS`でアカウントの数を抑える |
| 0.34.1 | 2026-12-08 | レート制限の窓と確定待ちの期限を単調な時計で測ること、期限関連の設定値のキャッシュを単調な時計と壁時計の両方で測ることを§6.1・§6.2・§7.5に追記 |
| 0.34.2 | 2026-12-08 | §1にclient/cliArgs.ts（引数の厳密な解析、TODO-087）を追加 |
| 0.34.3 | 2026-12-08 | §7.6に、observationのまま他の端末から届きうる設定で起動すると警告することを追記（TODO-088） |
| 0.34.4 | 2026-12-08 | §8にrestClient.tsのエラーの文・ステータスの扱い（中継の判断はnodeStatusで行う）・リダイレクトの拒否・ログ用のdetail・応答の大きさの上限を追記（TODO-090） |
| 0.34.5 | 2026-12-13 | §1: build-cli-package.mjs の代わりのパッケージへの置き換え、packaging/cli/stub/ と inventory.json の replacedBy（TODO-068の(6)） |
| 0.35.0 | 2026-12-19 | §6.9: CLIの案内を版を明示した`npx symqsl@<版>`にすること、単独パッケージの発行局の依頼文の手順を追記。モジュール一覧: getの手元以外のサーバーについての注意（TODO-097、TODO-072の(3)） |
| 0.35.1 | 2026-12-20 | §7.6: Dockerのイメージの既定が`required`であることと、空の`AUTH_MODE`を`authModeFromEnv`が拒むことを追記（TODO-093） |
| 0.36.0 | 2026-12-20 | §9: `npm test`は外部と通信しないこと（`test/noNetwork.ts`）、REST・networkInfoのモック、実際のテストネットの確認を`npm run test:live`と週1回のワークフローに分けたこと（TODO-086） |
| 0.36.1 | 2026-12-20 | モジュール一覧: 平文のhttpで手元以外のサーバーに接続するときの警告（`plainHttpServerWarning`）、`checkServerUrl`による不正なアドレスとメインネットでの拒否、`apiClient.ts`がリダイレクトに従わないこと（TODO-089） |
| 0.36.2 | 2026-12-25 | 証明の照会: 打ち切りの高さを`toHeight`としてサーバーに渡し、検索の範囲を限ること（TODO-023 (3)） |
