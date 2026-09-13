# 内部設計書

| 項目 | 内容 |
|---|---|
| 文書種別 | 内部設計書 |
| バージョン | 0.5.0 |
| 最終更新日 | 2026-09-13 |
| 対象システム | symqsl |

本文書は、実装担当（Claude Codeを含む）がソフトウェア内部の仕様を管理するための正本です。API仕様（外部から見た振る舞い）は[外部設計書](../external-design/external-design.md)、実務的な作業ガイドは`CLAUDE.md`を参照してください。

## 1. モジュール構成

秘密鍵を扱うトランザクションの構築・署名はサーバー（`src/`）ではなくCLIクライアント（`client/`）の責務であり、両者は別プロセス・別ビルド（`client/tsconfig.json`は型検査専用、`npm run typecheck:client`）として扱う。`client/`はサーバーとは独立に`symbol-sdk`でトランザクションを構築・署名し、symqsl APIへHTTPでアクセスするだけのクライアントであり、`src/`のモジュールをインポートするのは`qsl/message.ts`・`qsl/types.ts`（メッセージのエンコード・型定義）の2つのみ。

```
src/
  config.ts            環境変数の読み込み
  app.ts               Expressアプリの組み立て、エラーハンドラ
  index.ts             サーバー起動エントリポイント
  routes/
    qsl.ts               HTTPルーティング
    validation.ts        リクエスト入力値の検証（ValidationError）
  qsl/
    types.ts            QslCardData / QslCardView 型定義
    message.ts           QslCardData ⇔ SYMBOLメッセージバイト列の相互変換（client/も利用）
    qslService.ts         ユースケース（作成・承認・参照・ネットワークパラメータ提供）の実装
  symbol/
    restClient.ts          Symbol REST Gatewayへのfetchラッパー
    networkInfo.ts          通貨モザイクIDのキャッシュ取得、推奨手数料乗数の都度取得

client/
  facade.ts             SymbolFacadeのシングルトン取得（旧 src/symbol/facade.ts）
  transactionBuilder.ts   トランザクションの構築・署名（旧 src/symbol/transactionBuilder.ts）
  adif.ts                 QslCardData ⇔ ADIF形式の相互変換（純粋関数）
  apiClient.ts            symqsl APIへのfetchラッパー
  keyInput.ts             秘密鍵の読み取り（環境変数優先、無ければマスク入力プロンプト）
  cli.ts                  エントリポイント（create/approve/getサブコマンド）
  tsconfig.json           型検査専用（`../src/qsl/{message,types}.ts`を含めてrootDirを repo root にする）
```

依存の向き: `routes` → `qsl` → `symbol`（サーバー側）。`client/`は`qsl/message.ts`・`qsl/types.ts`のみをサーバー側から借用し、それ以外はサーバーから独立している。`qsl`層は`symbol`層の関数シグネチャにのみ依存し、`symbol-sdk`の型を直接扱わない（`qslService.ts`が唯一の橋渡し）。

## 2. データモデル

### 2.1 QslCardData（`qsl/types.ts`）

外部設計書の[データ定義](../external-design/external-design.md#2-データ定義-qslcarddata)と同一。TypeScriptの`interface`として定義し、JSON化してSYMBOLトランザクションのメッセージに格納する。

### 2.2 QslCardView（`qsl/types.ts`）

`GET /qsl/:hash`のレスポンス形状。`state`は次の3値のいずれか。

| state | 意味 | 判定条件（`qslService.getQslCard`） |
|---|---|---|
| `awaiting_approval` | 承認待ち | `transactionStatus.group` が `unconfirmed` または `partial` |
| `approved` | 承認済み・確定 | `transactionStatus.group` が `confirmed` |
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
| `buildQslApprovalCosignature(...)` | `SymbolFacade.cosignTransactionHash`（静的メソッド）でデタッチドコサインを生成し、`.toJson()`でREST送信用オブジェクトに変換 |

手数料は`calculateTransactionFee(transaction, feeMultiplier)`（`symbol-sdk/symbol`が提供）で算出し、`transaction.fee = new models.Amount(fee)`で設定する。デッドラインは`facade.now().addHours(2).timestamp`で算出（固定2時間）。`CosignatureJson`型はサーバー側`src/symbol/restClient.ts`の同名の型とは独立に、このファイル内で定義している（クライアントはサーバー専用モジュールをimportしない）。

**`buildQslAggregateBonded`が2本の埋め込みトランザクションを持つ理由（重要・セキュリティ上の設計）**: SYMBOLのアグリゲートトランザクションが要求する「必要なコサイン（cosignature）」は、埋め込みトランザクションの**署名者**から決まる。単純な転送トランザクションでは受取人は署名者にならないため、1本目（発行局が署名、QSLデータをメッセージに埋め込んだ発行局→相手局の転送）だけでは、発行局が自分自身の署名だけでアグリゲートの必要署名をすべて満たしてしまい、相手局のコサイン（＝承認）が構造的に不要になってしまう。これは2026-09-13の`security-critic`初回セキュリティレビュー（TODO-011）でCritical指摘として発見された。対策として、**相手局を署名者とする、モザイク無し（無価値）・メッセージ無しの「確認応答」転送（相手局→発行局）を2本目として埋め込む**。これにより相手局がアグリゲートの必須コサイン者に構造的に組み込まれ、「相手局が承認するまで確定しない」という要求仕様（FR-1/FR-2）が実際にオンチェーンで強制される。`client/transactionBuilder.test.ts`でこの構造（2本目の署名者が相手局であること）を検証している。

## 5. ADIF変換（`client/adif.ts`）

CLIクライアント限定の機能（要求仕様書FR-5、TODO-009/TODO-010）。純粋関数のみで構成され、ネットワークI/Oを伴わない。

- `parseAdifRecords(adifText)` — ADIFテキストを`<TAG:LENGTH>VALUE`単位で先頭から走査し、`AdifRecord`（フィールド名を大文字に正規化したオブジェクト）の配列を返す。**`<EOR>`・`<EOH>`はADIF仕様上`:LENGTH`を持たない裸のタグ**であり、実装時に見落として全レコードが0件になるバグを一度作り込んだ（テストで検出・修正済み）。ヘッダー（`<EOH>`より前のフィールド）は破棄する。ヘッダーが無いファイル（先頭が直接`<`で始まる）にも対応する。**`LENGTH`はADIF仕様上バイト数であり、JS文字列の文字数ではない**（日本語等のマルチバイト文字を含む`COMMENT`等で両者は一致しない）。文字数で読み取ると値の境界がずれて後続タグごと壊れうるため、`Buffer.from(adifText, 'utf8')`の`latin1`表現（1バイト=1文字で、タグ構文自体は常にASCIIなので安全）でタグ位置を特定し、値は元のバイト列から`LENGTH`バイトだけ切り出してUTF-8デコードする。`LENGTH`が入力の残りバイト数を超える場合は、サイレントに切り詰めず明確なエラーを送出する（これも上記のバグと同種の「サイレントにレコードが消える」失敗を防ぐため）。`qslCardDataToAdifRecord`側も`value.length`ではなく`Buffer.byteLength(value, 'utf8')`でタグの`LENGTH`を算出する。
- `qslCardDataFromAdifRecord(record, options?)` — ADIFの標準フィールド名から`QslCardData`への対応:
  - `CALL`→`toCallsign`、`STATION_CALLSIGN`（無ければ`options.fromCallsign`、両方無ければエラー）→`fromCallsign`。`CALL`は相手局、`STATION_CALLSIGN`は自局なので取り違えないこと。
  - `QSO_DATE`（YYYYMMDD）＋`TIME_ON`（HHMMまたはHHMMSS、ADIFの日時は仕様上UTC）→`qsoDateTimeUtc`（ISO 8601）。
  - `BAND`・`MODE`・`RST_SENT`・`RST_RCVD`→`band`・`mode`・`rstSent`・`rstReceived`。`QslCardData`側は自由文字列でバリデーションを持たないため、ADIF標準のバンド表記（例: `"40m"`）と本プロジェクトの既存サンプル表記（例: `"7MHz"`）の変換は行わない。
  - `MY_GRIDSQUARE`（自局のグリッドロケータ）→`gridLocator`。ADIFの`GRIDSQUARE`（相手局のグリッドロケータ）ではないことに注意（`gridLocator`のドキュメンテーションコメントが「発行局＝自局」を指すため）。
  - `COMMENT`または`NOTES`→`comment`。
- `qslCardDataToAdifRecord(data)` — 上記の逆変換。ADIF仕様上ヘッダーは省略可（ファイル先頭が`<`ならヘッダー無しと解釈される）なので、単一レコードのエクスポートにヘッダーは付与しない。

`client/cli.ts`は`create`コマンドで`--qsl-data`の代替として`--adif-file`（＋任意の`--from-callsign`）を受け付け、パース結果が1件でない場合はエラーにする（要求仕様書§6の「複数の交信を束ねた一括発行」除外と整合）。`get`コマンドは`--format adif`で承認済みカードをADIF出力する（未承認の場合はエラー）。

## 6. ユースケース実装（`qsl/qslService.ts`）

### 6.1 `getNetworkParams()`

`networkInfo`から通貨モザイクID・推奨手数料乗数を並行取得し、`config`のハッシュロック量/期間と合わせて返す。クライアントの`GET /network/params`呼び出しに対応する。

### 6.2 `createQslCard(input)`

クライアントが既に構築・署名した`signedHashLockPayload`・`signedAggregatePayload`と、それぞれのハッシュを受け取るだけで、サーバー側でのトランザクション構築・署名・アカウント導出は行わない。

1. ハッシュロックを`announceTransaction`でアナウンスし、`waitForConfirmation`で確定を待つ（既定タイムアウト60秒、4秒間隔でポーリング）。
2. アグリゲートボンデッドを`announcePartialTransaction`でアナウンス。
3. `{aggregateTransactionHash, hashLockTransactionHash}`（入力でクライアントから受け取った値をそのまま）を返す。

**設計上の注意**: ハッシュロックが確定する前にアグリゲートボンデッドをアナウンスすると、ノードに拒否される（SYMBOLの仕様）。そのため手順1・2の順序を変えてはならない。

### 6.3 `approveQslCard(cosignature)`

クライアントが既に構築・署名した`cosignature`をそのまま`announceCosignature`でアナウンスするのみ。対象トランザクションの内容を事前に取得・検証する処理は現状実装していない（利用者が別途`GET /qsl/:hash`等でトランザクション内容を確認してから承認する運用を前提とする）。`cosignature.parentHash`が`:hash`パスパラメータと一致するかどうかは`src/routes/qsl.ts`のハンドラ側で検証する。

### 6.4 `getQslCard(aggregateTransactionHash)`

`getTransactionStatus`の結果で分岐し、`confirmed`の場合のみ`getConfirmedTransaction`で本体を取得して`extractQslData`でデコードする。`extractQslData`は確定済みアグリゲートトランザクションのJSON構造（`transaction.transactions[*].transaction.message`）に依存する。アグリゲートは2本の埋め込み転送を持つ（§4参照: QSLデータ用とメッセージ無しの確認応答用）ため、`extractQslData`は**メッセージを持つ埋め込みトランザクションを検索**して使う（固定位置`[0]`を仮定しない）。メッセージ付きの埋め込みがちょうど1本でない場合は例外を送出する。

## 7. エラーハンドリング方針

- `symbol/restClient.ts`の`restRequest`は、Symbol REST Gatewayが非2xxを返した場合に`SymbolRestError`（HTTPステータスを保持）を送出する。
- `src/routes/validation.ts`は、リクエストボディ・パスパラメータの形式を各ルートハンドラの先頭で検証し、不正な場合は`ValidationError`を送出する。検証対象は、64桁16進数のハッシュ（`requireHexKey`）、署名済みペイロードの形状（`requirePayloadObject`: `{payload: string}`）、デタッチドコサインの形状（`requireCosignature`: `{version, signerPublicKey, signature, parentHash}`、各鍵・ハッシュは64桁16進数、`signature`は128桁16進数）。
- `src/app.ts`のエラーハンドラは、`SymbolRestError`であればそのステータスを、`ValidationError`であれば`400`を、`error.status`が4xxの数値であれば（`express.json()`が不正なJSON構文に対して送出する`SyntaxError`など）そのステータスを返し、それ以外の例外は`502`にマップする。
- リクエストボディが未指定・非オブジェクトの場合に備え、各ルートハンドラは`requestBody()`（`routes/validation.ts`）で`req.body`を空オブジェクトに正規化してから検証する。これを怠ると、欠落したボディへのプロパティアクセスが`ValidationError`ではなく素の`TypeError`となり、意図せず`502`にマップされてしまう。
- `validation.ts`が検出しない種類の不正入力（symqslの事前検証を通過したがSymbol REST Gateway側で不正と判断されるもの、例: 署名が対象データと一致しない）は、そのバリデーションエラーをそのまま透過する。

## 8. テスト方針

- 現状は`qsl/message.ts`・`routes/validation.ts`・`client/adif.ts`の純粋関数（ネットワークI/Oを伴わないエンコード/デコード・入力検証・ADIF変換）のみをvitestで単体テストしている（`qsl/message.test.ts`、`routes/validation.test.ts`、`client/adif.test.ts`）。`qslService.ts`の`extractQslData`も、実際のSymbol REST Gatewayのconfirmed transaction JSON形状を模したfixtureを使い、ネットワーク非依存で単体テストしている（`qslService.test.ts`）。テスト容易性のため`extractQslData`はexportしている。
- 例外として、`client/transactionBuilder.ts`の`buildQslAggregateBonded`が生成するトランザクションの**構造**（署名者の組み合わせ）はネットワーク非依存でオフライン検証可能かつ、セキュリティ上の重大な前提（相手局が必須コサイン者であること）を将来にわたって保証する価値が高いため、`client/transactionBuilder.test.ts`として単体テスト対象にしている。実際の署名・アナウンス自体（ネットワーク通信を伴う部分）はテスト対象外のまま。
- `symbol/`層・`qslService.ts`・`client/`配下のトランザクション構築・署名・fetch呼び出しはSYMBOLテストネットへの実通信を伴う（または伴うコードと密結合している）ため、自動テストの対象外としており、動作確認は実際のテストネットノードに対して手動で行う（[技術者向けの文書](../technical-guide/technical-guide.md)参照）。将来的にRESTクライアントをモック化した統合テストの追加を検討する。

## 9. 既知の技術的注意点（`symbol-sdk` v3 固有）

`CLAUDE.md`の「symbol-sdk v3 gotchas」セクションと同一内容を正本として管理する。要点のみ再掲:

- パッケージはESM専用。本プロジェクトも`"type": "module"`＋`tsconfig.json`の`module`/`moduleResolution: "NodeNext"`とし、相対importに`.js`拡張子を付与する。
- `symbol-sdk`（暗号プリミティブ）と`symbol-sdk/symbol`（`SymbolFacade`等）でimport元が異なる。
- 型なしディスクリプタ（`{type: 'transfer_transaction_v1', ...}`）は生の文字列／bigintを受け付けるが、生成後のモデルオブジェクトのセッター（例: `transaction.fee`）は`models.Amount`等でラップした値を要求する。
- `facade.transactionFactory.static.attachSignature(...)`はREST送信用のJSON文字列をそのまま返す。
- `SymbolFacade.cosignTransactionHash`は静的メソッド。
- テストネットの`/network/properties`が返す`currencyMosaicId`はアポストロフィ区切り（例: `"0x72C0'212E'67A0'8BCE"`）を含むため、`BigInt`変換前に除去する。

## 10. コーディングスタイル方針

「使用する言語で推奨される適切なスタイルに沿うこと、言語機能を適切かつ効果的に使用すること」をコード品質の方針として掲げる。これは正当性（バグが無いか）とは別の観点であり、`qa-critic`のレビュー観点「Idiomatic style & effective language use」（`.claude/agents/qa-critic.md`）として運用する。

### 10.1 機械的な強制（リンター・フォーマッター）

TypeScriptエコシステムの事実上の標準に合わせ、以下を導入している。

- **ESLint**（`eslint.config.js`）: [`typescript-eslint`](https://typescript-eslint.io/)の`recommendedTypeChecked`＋`stylisticTypeChecked`（型情報を使った規則セット）を採用。`any`の暗黙的な混入、Promiseの誤用、非nullish合体演算子の未使用等、LLMレビューだけでは見落としやすい機械的にチェック可能な項目をここで担保する。lintのみに使う`tsconfig.eslint.json`（`noEmit`、`src/`・`client/`両方とテストファイルを含む）を使用し、ビルド用の`tsconfig.json`・`client/tsconfig.json`には影響しない。
- **Prettier**（`.prettierrc.json`）: フォーマット（改行・引用符・末尾カンマ等）の一貫性を機械的に強制する。対象はソースコード（TypeScript）のみで、プロジェクト文書（Markdown）は対象外（`.prettierignore`で`*.md`を除外。文書は表組みの整形等、人手による意図的な体裁を優先する）。
- コマンド: `npm run lint` / `npm run lint:fix` / `npm run format` / `npm run format:check`。

### 10.2 `typescript-eslint`とTypeScript 7系の非互換について

本プロジェクトはTypeScriptのネイティブコンパイラ版（7系）を採用していたが、2026-09-13時点で`typescript-eslint`はTS 7系を明示的に非サポートとしている（実行時エラーで拒否される。[typescript-eslint/typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)で対応が追跡されている）。型情報を使ったリンタールール（`any`乱用検出等、本方針の中核）を機能させるため、`typescript`パッケージを`typescript-eslint`が対応する最新の6.0系（`~6.0.3`）に一時的にダウングレードしている。上記Issueで7系対応が入り次第、7系への復帰を検討する（[プロジェクト管理文書 決定ログ](../project-management/project-charter.md#5-意思決定ログ)参照）。

### 10.3 LLMレビュー（`qa-critic`）が担う範囲

リンターは構文パターンで検出できる項目に限られる。`qa-critic`は、型システムの表現力を活かせていない箇所（`any`・型アサーションへの安易な逃避で本来ある判別可能なユニオン型や`readonly`を使っていない等）や、このプロジェクトの既存の慣習（クラスを使わずプレーンな関数・モジュールで表現する等、`CLAUDE.md`参照）に反する設計判断など、機械的なルールだけでは拾えない「イディオムとして自然か」を判断する。リンターがクリーンな状態であることを前提に、その先の判断を担う。

## 11. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名への移行: `facade.ts`・`transactionBuilder.ts`を`src/symbol/`から`client/`へ移動し、モジュール構成図・§4・§5・§6を更新 |
| 0.3.0 | 2026-09-13 | ADIFインポート/エクスポート（`client/adif.ts`）を追加。新規§5として挿入し、以降の節番号を1つずつ繰り下げ |
| 0.4.0 | 2026-09-13 | コーディングスタイル方針（新規§10）を追加。ESLint（`typescript-eslint`）・Prettier導入、および`typescript-eslint`のTS7非対応に伴う`typescript`の6.0系への一時ダウングレードを記録 |
| 0.5.0 | 2026-09-13 | Critical修正: `buildQslAggregateBonded`に相手局を署名者とする確認応答用の埋め込みトランザクションを追加し、相手局のコサインを構造的に必須化（`security-critic`初回レビューのCritical指摘対応）。§4・§6.4・§7を更新、`client/transactionBuilder.test.ts`を新規追加。ラウンド2レビューのLow指摘を受け、`extractQslData`のfixtureテスト（`qslService.test.ts`）も追加 |
