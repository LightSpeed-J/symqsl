# 内部設計書

| 項目 | 内容 |
|---|---|
| 文書種別 | 内部設計書 |
| バージョン | 0.2.0 |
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
| `buildQslAggregateBonded(...)` | QSLデータを埋め込んだ`transfer_transaction_v1`を1本作成し、`aggregate_bonded_transaction_v3`（V1/V2は非推奨のため最新版を使用）にラップして発行局が署名。戻り値は`{payloadJson, hash}` |
| `buildHashLockTransaction(...)` | `hash_lock_transaction_v1`を作成・署名。`mosaic`には通貨モザイクID、`hash`には対象アグリゲートのハッシュを指定 |
| `buildQslApprovalCosignature(...)` | `SymbolFacade.cosignTransactionHash`（静的メソッド）でデタッチドコサインを生成し、`.toJson()`でREST送信用オブジェクトに変換 |

手数料は`calculateTransactionFee(transaction, feeMultiplier)`（`symbol-sdk/symbol`が提供）で算出し、`transaction.fee = new models.Amount(fee)`で設定する。デッドラインは`facade.now().addHours(2).timestamp`で算出（固定2時間）。`CosignatureJson`型はサーバー側`src/symbol/restClient.ts`の同名の型とは独立に、このファイル内で定義している（クライアントはサーバー専用モジュールをimportしない）。

## 5. ユースケース実装（`qsl/qslService.ts`）

### 5.1 `getNetworkParams()`

`networkInfo`から通貨モザイクID・推奨手数料乗数を並行取得し、`config`のハッシュロック量/期間と合わせて返す。クライアントの`GET /network/params`呼び出しに対応する。

### 5.2 `createQslCard(input)`

クライアントが既に構築・署名した`signedHashLockPayload`・`signedAggregatePayload`と、それぞれのハッシュを受け取るだけで、サーバー側でのトランザクション構築・署名・アカウント導出は行わない。

1. ハッシュロックを`announceTransaction`でアナウンスし、`waitForConfirmation`で確定を待つ（既定タイムアウト60秒、4秒間隔でポーリング）。
2. アグリゲートボンデッドを`announcePartialTransaction`でアナウンス。
3. `{aggregateTransactionHash, hashLockTransactionHash}`（入力でクライアントから受け取った値をそのまま）を返す。

**設計上の注意**: ハッシュロックが確定する前にアグリゲートボンデッドをアナウンスすると、ノードに拒否される（SYMBOLの仕様）。そのため手順1・2の順序を変えてはならない。

### 5.3 `approveQslCard(cosignature)`

クライアントが既に構築・署名した`cosignature`をそのまま`announceCosignature`でアナウンスするのみ。対象トランザクションの内容を事前に取得・検証する処理は現状実装していない（利用者が別途`GET /qsl/:hash`等でトランザクション内容を確認してから承認する運用を前提とする）。`cosignature.parentHash`が`:hash`パスパラメータと一致するかどうかは`src/routes/qsl.ts`のハンドラ側で検証する。

### 5.4 `getQslCard(aggregateTransactionHash)`

`getTransactionStatus`の結果で分岐し、`confirmed`の場合のみ`getConfirmedTransaction`で本体を取得して`extractQslData`でデコードする。`extractQslData`は確定済みアグリゲートトランザクションのJSON構造（`transaction.transactions[0].transaction.message`）に依存する。埋め込みトランザクションが0本の場合は例外を送出する（本システムは常に1本の埋め込み転送トランザクションを前提とするため、0本は不正な状態とみなす）。

## 6. エラーハンドリング方針

- `symbol/restClient.ts`の`restRequest`は、Symbol REST Gatewayが非2xxを返した場合に`SymbolRestError`（HTTPステータスを保持）を送出する。
- `src/routes/validation.ts`は、リクエストボディ・パスパラメータの形式を各ルートハンドラの先頭で検証し、不正な場合は`ValidationError`を送出する。検証対象は、64桁16進数のハッシュ（`requireHexKey`）、署名済みペイロードの形状（`requirePayloadObject`: `{payload: string}`）、デタッチドコサインの形状（`requireCosignature`: `{version, signerPublicKey, signature, parentHash}`、各鍵・ハッシュは64桁16進数、`signature`は128桁16進数）。
- `src/app.ts`のエラーハンドラは、`SymbolRestError`であればそのステータスを、`ValidationError`であれば`400`を、`error.status`が4xxの数値であれば（`express.json()`が不正なJSON構文に対して送出する`SyntaxError`など）そのステータスを返し、それ以外の例外は`502`にマップする。
- リクエストボディが未指定・非オブジェクトの場合に備え、各ルートハンドラは`requestBody()`（`routes/validation.ts`）で`req.body`を空オブジェクトに正規化してから検証する。これを怠ると、欠落したボディへのプロパティアクセスが`ValidationError`ではなく素の`TypeError`となり、意図せず`502`にマップされてしまう。
- `validation.ts`が検出しない種類の不正入力（symqslの事前検証を通過したがSymbol REST Gateway側で不正と判断されるもの、例: 署名が対象データと一致しない）は、そのバリデーションエラーをそのまま透過する。

## 7. テスト方針

- 現状は`qsl/message.ts`と`routes/validation.ts`の純粋関数（ネットワークI/Oを伴わないエンコード/デコード・入力検証）のみをvitestで単体テストしている（`qsl/message.test.ts`、`routes/validation.test.ts`）。
- `symbol/`層・`qslService.ts`・`client/`配下のトランザクション構築・署名・fetch呼び出しはSYMBOLテストネットへの実通信を伴う（または伴うコードと密結合している）ため、自動テストの対象外としており、動作確認は実際のテストネットノードに対して手動で行う（[技術者向けの文書](../technical-guide/technical-guide.md)参照）。将来的にRESTクライアントをモック化した統合テストの追加を検討する。

## 8. 既知の技術的注意点（`symbol-sdk` v3 固有）

`CLAUDE.md`の「symbol-sdk v3 gotchas」セクションと同一内容を正本として管理する。要点のみ再掲:

- パッケージはESM専用。本プロジェクトも`"type": "module"`＋`tsconfig.json`の`module`/`moduleResolution: "NodeNext"`とし、相対importに`.js`拡張子を付与する。
- `symbol-sdk`（暗号プリミティブ）と`symbol-sdk/symbol`（`SymbolFacade`等）でimport元が異なる。
- 型なしディスクリプタ（`{type: 'transfer_transaction_v1', ...}`）は生の文字列／bigintを受け付けるが、生成後のモデルオブジェクトのセッター（例: `transaction.fee`）は`models.Amount`等でラップした値を要求する。
- `facade.transactionFactory.static.attachSignature(...)`はREST送信用のJSON文字列をそのまま返す。
- `SymbolFacade.cosignTransactionHash`は静的メソッド。
- テストネットの`/network/properties`が返す`currencyMosaicId`はアポストロフィ区切り（例: `"0x72C0'212E'67A0'8BCE"`）を含むため、`BigInt`変換前に除去する。

## 9. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名への移行: `facade.ts`・`transactionBuilder.ts`を`src/symbol/`から`client/`へ移動し、モジュール構成図・§4・§5・§6を更新 |
