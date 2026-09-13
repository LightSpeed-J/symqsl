# 外部設計書（インタフェース仕様書）

| 項目 | 内容 |
|---|---|
| 文書種別 | 外部設計書（ソフトウェアインタフェース仕様書を兼ねる） |
| バージョン | 0.2.0 |
| 最終更新日 | 2026-09-13 |
| 対象システム | symqsl |

## 1. 共通事項

- ベースURL: `http://<host>:<PORT>`（既定 `PORT=3000`）
- リクエスト／レスポンスは `application/json`。
- 認証: なし（現フェーズ）。
- 日時形式: ISO 8601（UTC、例 `2026-09-12T10:00:00Z`）。
- **署名の責務分担**: 本APIサーバーは秘密鍵を一切受け取らない。SYMBOLトランザクション（ハッシュロック・アグリゲートボンデッド・コサイン）の構築と署名は、利用者のローカル環境で同梱のCLIクライアント（`client/`）が行う。本APIサーバーは、署名済みのトランザクションをSYMBOL REST Gatewayへアナウンスする中継・オーケストレーション（手数料/モザイクID等のネットワークパラメータ提供、ハッシュロック確定待ち、送信順序の制御）のみを担う。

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
