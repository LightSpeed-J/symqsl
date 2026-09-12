# 外部設計書（インタフェース仕様書）

| 項目 | 内容 |
|---|---|
| 文書種別 | 外部設計書（ソフトウェアインタフェース仕様書を兼ねる） |
| バージョン | 0.1.0 |
| 最終更新日 | 2026-09-12 |
| 対象システム | symqsl |

## 1. 共通事項

- ベースURL: `http://<host>:<PORT>`（既定 `PORT=3000`）
- リクエスト／レスポンスは `application/json`。
- 認証: なし（現フェーズ）。
- 日時形式: ISO 8601（UTC、例 `2026-09-12T10:00:00Z`）。

## 2. データ定義: QslCardData

QSLカードの記録本体。`POST /qsl` のリクエストボディ、および `GET /qsl/:hash` のレスポンスに含まれる。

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
| POST | `/qsl` | QSLカードの作成 |
| POST | `/qsl/:hash/approve` | QSLカードの承認 |
| GET | `/qsl/:hash` | QSLカードの参照 |

### 3.1 GET /health

死活監視用。常に `200 OK` を返す。

```json
{ "status": "ok" }
```

### 3.2 POST /qsl — QSLカードの作成

発行局がQSLカードを作成し、SYMBOLテストネットにアナウンスする。ハッシュロックの確定を待ってから、アグリゲートボンデッドトランザクションをアナウンスするため、応答まで数秒〜数十秒かかる（既定タイムアウト60秒）。

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `qslData` | [QslCardData](#2-データ定義-qslcarddata) | ○ | QSLカードの記録内容 |
| `senderPrivateKey` | string (hex) | ○ | 発行局の秘密鍵。ハッシュロック・アグリゲートトランザクションの署名に使用される |
| `recipientPublicKey` | string (hex) | ○ | 交信相手局の公開鍵。宛先アドレスの導出に使用される |

**リクエスト例**

```json
{
  "qslData": {
    "fromCallsign": "JA1ZZZ",
    "toCallsign": "JA2YYY",
    "qsoDateTimeUtc": "2026-09-12T10:00:00Z",
    "band": "7MHz",
    "mode": "CW",
    "rstSent": "599",
    "rstReceived": "599"
  },
  "senderPrivateKey": "<64桁の16進数文字列>",
  "recipientPublicKey": "<64桁の16進数文字列>"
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

### 3.3 POST /qsl/:hash/approve — QSLカードの承認

交信相手局が、`hash`（`aggregateTransactionHash`）に対してコサイン（承認）する。

**パスパラメータ**

| パラメータ | 説明 |
|---|---|
| `hash` | 承認対象のアグリゲートトランザクションハッシュ（64桁16進数） |

**リクエストボディ**

| フィールド | 型 | 必須 | 説明 |
|---|---|---|---|
| `cosignerPrivateKey` | string (hex) | ○ | 交信相手局の秘密鍵 |

**レスポンス（202 Accepted）**

```json
{ "aggregateTransactionHash": "8F3A...E1", "state": "cosignature_submitted" }
```

`cosignature_submitted` はコサインをネットワークにアナウンスしたことのみを示し、確定（承認完了）を保証しない。確定状況は `GET /qsl/:hash` で確認する。

### 3.4 GET /qsl/:hash — QSLカードの参照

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
| 400 | リクエストの形式が不正（ハッシュ・公開鍵・秘密鍵が64桁の16進数でない、`qslData`の必須フィールドが欠けている等）。symqsl自身が事前検証で検出したもの |
| 400系（`SYMBOL REST` 由来） | symqslの事前検証を通過した後、Symbol REST Gatewayが不正な入力と判断した場合 |
| 404 | 指定したトランザクションハッシュが存在しない |
| 502 | Symbol REST Gatewayへの接続失敗、タイムアウト、その他予期しないエラー |

## 5. 処理シーケンス

### 5.1 作成〜承認〜参照

```mermaid
sequenceDiagram
    participant Sender as 発行局
    participant API as symqsl API
    participant Node as Symbol REST Gateway
    participant Recipient as 交信相手局

    Sender->>API: POST /qsl (qslData, senderPrivateKey, recipientPublicKey)
    API->>Node: PUT /transactions (ハッシュロック)
    API->>Node: GET /transactionStatus/{hash} (確定until)
    API->>Node: PUT /transactions/partial (アグリゲートボンデッド)
    API-->>Sender: 202 { aggregateTransactionHash, hashLockTransactionHash }

    Recipient->>API: POST /qsl/{hash}/approve (cosignerPrivateKey)
    API->>Node: PUT /transactions/cosignature
    API-->>Recipient: 202 { state: cosignature_submitted }

    Note over Node: 全コサイン到達で自動確定

    Sender->>API: GET /qsl/{hash}
    API->>Node: GET /transactionStatus/{hash}
    API->>Node: GET /transactions/confirmed/{hash}
    API-->>Sender: 200 { state: approved, data }
```

## 6. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
