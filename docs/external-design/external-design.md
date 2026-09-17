# 外部設計書（インタフェース仕様書）

| 項目 | 内容 |
|---|---|
| 文書種別 | 外部設計書（ソフトウェアインタフェース仕様書を兼ねる） |
| バージョン | 0.4.0 |
| 最終更新日 | 2026-09-17 |
| 対象システム | symqsl |

## 1. 共通事項

- ベースURL: `http://<host>:<PORT>`（既定 `PORT=3000`）
- リクエスト／レスポンスは `application/json`。
- 認証: 現フェーズでは未実装。RFC 9421の限定サブセットに基づく自己署名リクエスト方式を採用することが決定しており（[プロジェクト管理文書 決定ログ](../project-management/project-charter.md#5-意思決定ログ)）、詳細は1.1節を参照。
- 日時形式: ISO 8601（UTC、例 `2026-09-12T10:00:00Z`）。
- **署名の責務分担**: 本APIサーバーは秘密鍵を一切受け取らない。SYMBOLトランザクション（ハッシュロック・アグリゲートボンデッド・コサイン）の構築と署名は、利用者のローカル環境で同梱のCLIクライアント（`client/`）が行う。本APIサーバーは、署名済みのトランザクションをSYMBOL REST Gatewayへアナウンスする中継・オーケストレーション（手数料/モザイクID等のネットワークパラメータ提供、ハッシュロック確定待ち、送信順序の制御）のみを担う。

### 1.1 認証（設計決定・未実装）

> 本節は設計決定済みの仕様を記載する。**現時点ではサーバー側に実装されておらず**、以下のヘッダーを付けなくても現行のエンドポイントは動作する。実装時期は[TODO](../../todo/TODO.md)で追跡する。

実装後、`POST /qsl`・`POST /qsl/:hash/approve` へのリクエストには、クライアントが自身のSYMBOLアカウント鍵（QSLトランザクション署名に使うものと同じ鍵。鍵の分離はしない）で署名した以下のヘッダーが必須になる（3段階の段階的導入のうち「必須化フェーズ」以降。フェーズの詳細は[アーキテクチャ設計書 7.2節](../architecture/architecture.md#72-認証方式設計決定未実装)を参照。最初の「観測フェーズ」では任意で、検証結果はログ出力のみに留める）。

**リクエストヘッダー**

| ヘッダー | 説明 |
|---|---|
| `Content-Digest` | RFC 9530準拠。リクエストボディのSHA-256ダイジェスト（`sha-256=:<base64>:`形式） |
| `Signature-Input` | RFC 9421準拠。署名対象コンポーネント（`@method`・`@path`・`content-digest`）と、`created`（署名時刻、UNIX秒）・`nonce`（リプレイ防止用の一意値）・`keyid`（署名者のSYMBOL公開鍵、64桁hex）・`alg="ed25519"`を含む |
| `Signature` | RFC 9421準拠。上記コンポーネントから構築した正規化文字列に対するEd25519署名（base64） |

**リクエスト例**

```http
POST /qsl HTTP/1.1
Content-Digest: sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:
Signature-Input: sig1=("@method" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2...";keyid="a1b2...（64桁hex）";alg="ed25519"
Signature: sig1=:<base64署名>:
```

**サーバー側検証**（実装後）

1. `created`が許容窓（例: ±60秒）内であること
2. `keyid`＋`nonce`の組が未使用であること（リプレイ防止）
3. `Content-Digest`ヘッダーの値が実際の受信ボディのSHA-256と一致すること
4. 署名対象コンポーネントから構築した正規化文字列に対し、`keyid`が示す公開鍵で署名が検証できること

検証に失敗した場合は`401`を返す（4章参照）。失敗理由の詳細（署名不正／期限切れ／nonce重複等）は応答に含めず一律のメッセージとする。

**サブセットの範囲**: 当面はRFC 9421のフル仕様（Structured Field Values, RFC 8941）ではなく、symqsl自身のCLIクライアントが生成する上記の固定フォーマットのみを受理する限定パーサーとする。一般的なRFC 9421実装ライブラリへの置き換えは今後の課題（[TODO-025](../../todo/TODO.md)）。

**アカウントレジストリ関連エンドポイント**: レート制限・クォータのための任意のアカウント登録エンドポイントを3.6・3.7節に定義する（いずれも設計決定・未実装）。

## 2. データ定義: QslCardData

QSLカードの記録本体。CLIクライアントがトランザクションのメッセージに埋め込む際の入力、および `GET /qsl/:hash` のレスポンスに含まれる（`POST /qsl`のリクエストボディには含まれない。§3.3参照）。

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `fromCallsign` | string | ○ | 発行局（自局）のコールサイン |
| `toCallsign` | string | ○ | 交信相手局のコールサイン |
| `qsoDateTimeUtc` | string (ISO 8601) | ○ | 交信日時（UTC） |
| `band` | string | ○ | バンド（例: `"7MHz"`） |
| `mode` | string | ○ | 通信モード（例: `"CW"`, `"SSB"`, `"FT8"`） |
| `rstSent` | string | ○ | 相手局に送ったレポート（例: `"599"`） |
| `rstReceived` | string | ○ | 相手局から受けたレポート（例: `"599"`） |
| `gridLocator` | string | - | 発行局のメイデンヘッド・グリッドロケータ |
| `comment` | string | - | 自由記述のコメント |

## 3. エンドポイント一覧

| メソッド | パス | 概要 |
|---|---|---|
| GET | `/health` | ヘルスチェック |
| GET | `/network/params` | クライアントがトランザクションを構築するためのネットワークパラメータ取得 |
| POST | `/qsl` | QSLカードの作成（署名済みトランザクションのアナウンス） |
| POST | `/qsl/:hash/approve` | QSLカードの承認（署名済みコサインのアナウンス） |
| GET | `/qsl/:hash` | QSLカードの参照 |
| POST | `/accounts`（設計決定・未実装） | アカウント登録チャレンジの発行 |
| POST | `/accounts/:challengeId/confirm`（設計決定・未実装） | チャレンジへの署名によるアカウントの有効化 |

### 3.1 GET /health

死活監視用。常に `200 OK` を返す。

```json
{ "status": "ok" }
```

### 3.2 GET /network/params — ネットワークパラメータの取得

CLIクライアントが、ハッシュロック・アグリゲートボンデッドトランザクションをローカルで構築・署名する前に呼び出す。認証不要・秘密鍵不要の読み取り専用エンドポイント。

**レスポンス（200 OK）**

| フィールド | 型 | 説明 |
|---|---|---|
| `currencyMosaicId` | string (10進数) | ネットワークの通貨モザイクID |
| `feeMultiplier` | string (10進数) | 現在の推奨手数料乗数 |
| `hashLockAmountXym` | number | このサーバーが期待するハッシュロック量（XYM）。`HASH_LOCK_AMOUNT_XYM`設定値 |
| `hashLockDurationBlocks` | string (10進数) | このサーバーが期待するハッシュロック期間（ブロック数）。`HASH_LOCK_DURATION_BLOCKS`設定値 |

```json
{
  "currencyMosaicId": "8268645399043017678",
  "feeMultiplier": "100",
  "hashLockAmountXym": 10,
  "hashLockDurationBlocks": "5760"
}
```

### 3.3 POST /qsl — QSLカードの作成

発行局のCLIクライアントが、`GET /network/params`で取得した値を使ってローカルでハッシュロック・アグリゲートボンデッドトランザクションを構築・署名した後、その署名済みペイロードをこのエンドポイントに送信する。サーバーはハッシュロックをアナウンスし、その確定を待ってから、アグリゲートボンデッドトランザクションをアナウンスするため、応答まで数秒〜数十秒かかる（既定タイムアウト60秒）。

実装後は1.1節の認証ヘッダーが必須になる（現フェーズでは未実装のため不要）。

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `signedHashLockPayload` | object | ○ | クライアントが構築・署名したハッシュロックトランザクション（`{"payload": "<hex>"}`形式） |
| `signedAggregatePayload` | object | ○ | クライアントが構築・署名したQSLアグリゲートボンデッドトランザクション（同上形式） |
| `aggregateTransactionHash` | string (hex) | ○ | `signedAggregatePayload`のトランザクションハッシュ（クライアントが構築時に算出） |
| `hashLockTransactionHash` | string (hex) | ○ | `signedHashLockPayload`のトランザクションハッシュ（クライアントが構築時に算出） |

QSLカードの記録内容（[QslCardData](#2-データ定義-qslcarddata)）自体は、`signedAggregatePayload`の転送トランザクションのメッセージに既に埋め込まれているため、このリクエストボディには含まれない。

**リクエスト例**

```json
{
  "signedHashLockPayload": { "payload": "<署名済みトランザクションの16進数バイト列>" },
  "signedAggregatePayload": { "payload": "<署名済みトランザクションの16進数バイト列>" },
  "aggregateTransactionHash": "8F3A...E1",
  "hashLockTransactionHash": "1B2C...9D"
}
```

**レスポンス（202 Accepted）**

| フィールド | 型 | 説明 |
|---|---|---|
| `aggregateTransactionHash` | string | QSLカード本体（アグリゲートボンデッドトランザクション）のハッシュ。以後、承認・参照に使用するID |
| `hashLockTransactionHash` | string | ハッシュロックトランザクションのハッシュ（参考情報） |

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "hashLockTransactionHash": "1B2C...9D"
}
```

### 3.4 POST /qsl/:hash/approve — QSLカードの承認

交信相手局のCLIクライアントが、`hash`（`aggregateTransactionHash`）に対するデタッチドコサインをローカルで構築・署名し、このエンドポイントに送信する。

実装後は1.1節の認証ヘッダーが必須になる（現フェーズでは未実装のため不要）。

**パスパラメータ**

| パラメータ | 説明 |
|---|---|
| `hash` | 承認対象のアグリゲートトランザクションハッシュ（64桁16進数） |

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `cosignature` | object | ○ | クライアントが構築・署名したデタッチドコサイン。`{version, signerPublicKey, signature, parentHash}`形式。`parentHash`は`hash`パスパラメータと一致していなければならない |

**レスポンス（202 Accepted）**

```json
{ "aggregateTransactionHash": "8F3A...E1", "state": "cosignature_submitted" }
```

`cosignature_submitted` はコサインをネットワークにアナウンスしたことのみを示し、確定（承認完了）を保証しない。確定状況は `GET /qsl/:hash` で確認する。

### 3.5 GET /qsl/:hash — QSLカードの参照

**パスパラメータ**

| パラメータ | 説明 |
|---|---|
| `hash` | 参照対象のアグリゲートトランザクションハッシュ |

**レスポンス（200 OK）**

| フィールド | 型 | 説明 |
|---|---|---|
| `aggregateTransactionHash` | string | 対象のトランザクションハッシュ |
| `state` | `"awaiting_approval"` \| `"approved"` \| `"rejected_or_expired"` | カードの状態 |
| `confirmedAtHeight` | string | 確定ブロック高（`state`が`approved`の場合のみ） |
| `data` | [QslCardData](#2-データ定義-qslcarddata) | カードの記録内容（`state`が`approved`の場合のみ） |

**レスポンス例（承認待ち）**

```json
{ "aggregateTransactionHash": "8F3A...E1", "state": "awaiting_approval" }
```

**レスポンス例（承認済み）**

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "state": "approved",
  "confirmedAtHeight": "1234567",
  "data": {
    "fromCallsign": "JA1ZZZ",
    "toCallsign": "JA2YYY",
    "qsoDateTimeUtc": "2026-09-12T10:00:00Z",
    "band": "7MHz",
    "mode": "CW",
    "rstSent": "599",
    "rstReceived": "599"
  }
}
```

### 3.6 POST /accounts — アカウント登録チャレンジの発行（設計決定・未実装）

> 本節は設計決定済みの仕様を記載する。現時点では未実装（1.1節参照）。

レート制限・クォータの既定枠（`free`ティア）より高い枠を必要とする利用者が、自身のSYMBOL公開鍵をアカウントとして登録する最初のステップ。所有証明（Proof of Possession）のためのチャレンジを発行する。

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `publicKey` | string (hex) | ○ | 登録するSYMBOLアカウントの公開鍵（64桁16進数） |

**レスポンス（201 Created）**

| フィールド | 型 | 説明 |
|---|---|---|
| `challengeId` | string (hex) | 3.7節で使用するチャレンジID |
| `nonce` | string (hex) | 3.7節で署名対象となる値 |
| `expiresAt` | string (ISO 8601) | チャレンジの有効期限（発行から5分） |

```json
// Request
{ "publicKey": "a1b2...（64桁hex）" }
// Response 201
{
  "challengeId": "9f3c...（32桁hex）",
  "nonce": "7d21...（64桁hex）",
  "expiresAt": "2026-09-17T12:05:00Z"
}
```

同一の公開鍵が既に有効なアカウントとして登録済みの場合は`409`を返す（4章参照）。

### 3.7 POST /accounts/:challengeId/confirm — アカウントの有効化（設計決定・未実装）

> 本節は設計決定済みの仕様を記載する。現時点では未実装（1.1節参照）。

3.6節で発行された`nonce`に対する署名を提出し、所有証明を完了してアカウントを有効化する。

**パスパラメータ**

| パラメータ | 説明 |
|---|---|
| `challengeId` | 3.6節のレスポンスで得た値 |

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `signature` | string (hex) | ○ | `nonce`に対するEd25519署名 |

**レスポンス（200 OK）**

| フィールド | 型 | 説明 |
|---|---|---|
| `publicKey` | string (hex) | 登録された公開鍵 |
| `tier` | string | 付与されたティア（登録直後は常に`"free"`） |
| `status` | `"active"` | アカウントの状態 |

```json
{ "publicKey": "a1b2...（64桁hex）", "tier": "free", "status": "active" }
```

チャレンジが存在しない・消費済みの場合は`404`、有効期限切れの場合は`410`を返す（4章参照）。既に有効化済みの公開鍵に対する再確認は、同じレスポンスを冪等に返す。

**未登録の公開鍵の扱い**: 登録は任意。未登録の公開鍵も`free`ティア相当の既定のレート制限で`POST /qsl`等を呼び出せる（1.1節参照）。

**スコープ外**: アカウントの失効（revoke）・鍵ローテーションのための自己サービスAPIは提供しない。管理者認証の仕組みが未設計のため、運用者がSQLiteファイルを直接操作する運用とする。課金集計（利用量の期間集計）は課金要件確定後に別途追加する（[TODO-027](../../todo/TODO.md)）。

## 4. エラー応答

すべてのエンドポイントで、エラー時は以下の形式でJSONを返す。

```json
{ "error": "エラー内容を示すメッセージ" }
```

| HTTPステータス | 発生条件の例 |
|---|---|
| 400 | リクエストの形式が不正（ハッシュが64桁の16進数でない、`signedHashLockPayload`/`signedAggregatePayload`が`{payload: string}`形式でない、`cosignature`の形式が不正、`cosignature.parentHash`が`:hash`と不一致等）。symqsl自身が事前検証で検出したもの |
| 400系（`SYMBOL REST` 由来） | symqslの事前検証を通過した後、Symbol REST Gatewayが署名や内容を不正と判断した場合（例: 署名が対象データと一致しない、手数料が不足している） |
| 404 | 指定したトランザクションハッシュが存在しない |
| 401（実装後） | 1.1節の認証ヘッダーが欠落・不正、または期限切れ・nonce重複によりリプレイと判定された場合。**現フェーズでは未実装のため発生しない** |
| 409（実装後） | `POST /accounts`で、指定した公開鍵が既に有効なアカウントとして登録済みの場合（3.6節）。**現フェーズでは未実装のため発生しない** |
| 410（実装後） | `POST /accounts/:challengeId/confirm`で、チャレンジが有効期限切れの場合（3.7節）。**現フェーズでは未実装のため発生しない** |
| 429（実装後） | レート制限を超過した場合。**現フェーズでは未実装のため発生しない** |
| 502 | Symbol REST Gatewayへの接続失敗、タイムアウト、その他予期しないエラー |

## 5. 処理シーケンス

### 5.1 作成〜承認〜参照

トランザクションの構築・署名はすべて発行局・交信相手局それぞれのCLIクライアント（`client/`）上で行われ、秘密鍵はsymqsl APIに送信されない。

```mermaid
sequenceDiagram
    participant SenderCli as 発行局のCLI
    participant API as symqsl API
    participant Node as Symbol REST Gateway
    participant RecipientCli as 交信相手局のCLI

    SenderCli->>API: GET /network/params
    API-->>SenderCli: 200 { currencyMosaicId, feeMultiplier, hashLockAmountXym, hashLockDurationBlocks }
    Note over SenderCli: ローカルでハッシュロック・<br/>アグリゲートボンデッドを構築・署名

    SenderCli->>API: POST /qsl (signedHashLockPayload, signedAggregatePayload, ...)
    API->>Node: PUT /transactions (ハッシュロック)
    API->>Node: GET /transactionStatus/{hash} (確定まで)
    API->>Node: PUT /transactions/partial (アグリゲートボンデッド)
    API-->>SenderCli: 202 { aggregateTransactionHash, hashLockTransactionHash }

    Note over RecipientCli: ローカルでデタッチドコサインを構築・署名
    RecipientCli->>API: POST /qsl/{hash}/approve (cosignature)
    API->>Node: PUT /transactions/cosignature
    API-->>RecipientCli: 202 { state: cosignature_submitted }

    Note over Node: 全コサイン到達で自動確定

    SenderCli->>API: GET /qsl/{hash}
    API->>Node: GET /transactionStatus/{hash}
    API->>Node: GET /transactions/confirmed/{hash}
    API-->>SenderCli: 200 { state: approved, data }
```

## 6. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名への移行: `GET /network/params`を新設、`POST /qsl`・`POST /qsl/:hash/approve`のリクエストボディを秘密鍵から署名済みペイロードに変更、処理シーケンス図を更新（節番号が1つずつ繰り下がり） |
| 0.3.0 | 2026-09-17 | サーバー・クライアント間認証方式（設計決定・未実装）を1.1節として追加。RFC 9421サブセットに基づく自己署名リクエストのヘッダー仕様、エラー応答（401・429）を記載。`POST /qsl`・`POST /qsl/:hash/approve`に認証実装後の挙動への相互参照を追加 |
| 0.4.0 | 2026-09-17 | アカウントレジストリの登録エンドポイント（設計決定・未実装）を3.6・3.7節として追加（`POST /accounts`・`POST /accounts/:challengeId/confirm`）。エラー応答に409・410を追加 |
