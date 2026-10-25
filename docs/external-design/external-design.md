# 外部設計書（インタフェース仕様書）

| 項目 | 内容 |
|---|---|
| 文書種別 | 外部設計書（ソフトウェアインタフェース仕様書を兼ねる） |
| バージョン | 0.10.2 |
| 最終更新日 | 2026-10-25 |
| 対象システム | symqsl |
| 英語版 | [external-design.en.md](external-design.en.md)（翻訳。本書が正本） |

## 1. 共通事項

- ベースURL: `http://<host>:<PORT>`（既定 `PORT=3000`）
- リクエスト／レスポンスは `application/json`。リクエスト本文は圧縮しない（JSONの本文に`identity`以外の`Content-Encoding`〔`gzip`・`deflate`等〕を付けたリクエストは`415`で拒否する）。本文の上限は20KB（超えると`413`）。
- 認証: RFC 9421の限定サブセットに基づく自己署名リクエスト方式（[プロジェクト管理文書 決定ログ](../project-management/project-charter.md#5-意思決定ログ)）。詳細は1.1節を参照。
- 日時形式: ISO 8601（UTC、例 `2026-09-12T10:00:00Z`）。
- 全てのレスポンス（APIと閲覧用のWebページの両方）に、`Content-Security-Policy`（`default-src 'none'`を基本とする厳格な指定）・`X-Content-Type-Options: nosniff`・`Referrer-Policy: no-referrer`の各ヘッダーを付ける。
- **署名の責務分担**: 本APIサーバーは秘密鍵を一切受け取らない。SYMBOLトランザクション（ハッシュロック・アグリゲートボンデッド・コサイン）の構築と署名は、利用者のローカル環境で同梱のCLIクライアント（`client/`）が行う。本APIサーバーは、署名済みのトランザクションをSYMBOL REST Gatewayへアナウンスする中継・オーケストレーション（手数料/モザイクID等のネットワークパラメータ提供、ハッシュロック確定待ち、送信順序の制御）のみを担う。

### 1.1 認証

`POST /qsl`・`POST /qsl/:hash/approve` へのリクエストは、クライアントが自身のSYMBOLアカウント鍵（QSLトランザクション署名に使うものと同じ鍵。鍵の分離はしない）で署名した以下のヘッダーを送る。サーバーの`AUTH_MODE`環境変数（既定`observation`）が段階的導入のどのフェーズかを決める（詳細は[アーキテクチャ設計書 7.2節](../architecture/architecture.md#72-認証方式)を参照）: `observation`（既定値）では検証結果をログ出力するのみで、ヘッダーを付けないリクエストも通る。`required`に切り替えると、ヘッダーの欠落・不正は401で拒否される。`GET /qsl/:hash`・`GET /network/params`はいずれのフェーズでも認証不要。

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

**サーバー側検証**

1. `created`が許容窓（既定±60秒、`AUTH_REPLAY_WINDOW_SECONDS`）内であること
2. `Content-Digest`ヘッダーの値が実際の受信ボディのSHA-256と一致すること
3. 署名対象コンポーネントから構築した正規化文字列に対し、`keyid`が示す公開鍵で署名が検証できること
4. `keyid`＋`nonce`の組が未使用であること（リプレイ防止）。この組を「使用済み」として記録するのは、署名が検証できた後（手順3の後）のみ — 先に記録してしまうと、通信経路上で`(keyid, nonce)`を観測できる第三者が、偽の署名でそのnonceを先に消費し、正規のリクエストを見かけ上のリプレイとして失敗させられてしまう（`security-critic`レビューで指摘・是正）

検証に失敗した場合は`401`を返す（4章参照）。失敗理由の詳細（署名不正／期限切れ／nonce重複等）は応答に含めず一律のメッセージとする。

**サブセットの範囲**: 当面はRFC 9421のフル仕様（Structured Field Values, RFC 8941）ではなく、symqsl自身のCLIクライアントが生成する上記の固定フォーマットのみを受理する限定パーサーとする。一般的なRFC 9421実装ライブラリへの置き換えは今後の課題（[TODO-025](../../todo/TODO.md)）。

**アカウントレジストリ関連エンドポイント**: レート制限・クォータのための任意のアカウント登録エンドポイントを3.6・3.7節に定義する。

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
| `frequencyMhz` | string | - | 正確な運用周波数（MHz、例: `"14.195"`）。`band`より高精度な情報が必要な場合（DXペディション等）に使用 |
| `dxccEntity` | string | - | 発行局のDXCCエンティティ（ADIFの`MY_DXCC`値をそのまま使用。相手局側の`DXCC`ではない）。コールサインからの自動判定は行わない（特別記念局・抹消エンティティ・係争地域等では曖昧なため） |
| `cqZone` | string | - | 発行局のCQゾーン（ADIFの`MY_CQ_ZONE`値をそのまま使用。相手局側の`CQZ`ではない） |
| `ituZone` | string | - | 発行局のITUゾーン（ADIFの`MY_ITU_ZONE`値をそのまま使用。相手局側の`ITUZ`ではない） |

**承認できるQSLカードの制約**: 3.4節の承認前の検証を通過できるのは、次の条件をすべて満たすQSLカードだけである。条件を満たさないカードは、どの準拠クライアントでも承認されず、ハッシュロックが期限切れで没収される。そのため、symqsl同梱のCLIクライアントの`create`は、署名する前に同じ条件を検証し、満たさない場合は何も送信せずに終了する。

- 上表の項目以外を含まない。
- 全ての項目が文字列である（数値の`14.195`ではなく文字列の`"14.195"`）。
- `comment`以外の項目は、表示可能なASCII文字（0x20〜0x7E）だけで書かれている（全角の`ＣＷ`や漢字は不可）。`comment`には日本語などを書ける。

## 3. エンドポイント一覧

| メソッド | パス | 概要 |
|---|---|---|
| GET | `/health` | ヘルスチェック |
| GET | `/network/params` | クライアントがトランザクションを構築するためのネットワークパラメータ取得 |
| POST | `/qsl` | QSLカードの作成（署名済みトランザクションのアナウンス） |
| POST | `/qsl/:hash/approve` | QSLカードの承認（署名済みコサインのアナウンス） |
| GET | `/qsl/:hash` | QSLカードの参照 |
| GET | `/qsl/:hash/pending` | 承認待ちのQSLカードの、承認前の確認に必要な情報の取得（3.8節） |
| GET | `/qsl/pending` | 指定したアドレスが関わる承認待ちQSLカードの一覧（CLIの`pending`は、このうち自分宛てのものだけを表示する。3.9節） |
| POST | `/accounts` | アカウント登録チャレンジの発行 |
| POST | `/accounts/:challengeId/confirm` | チャレンジへの署名によるアカウントの有効化 |
| GET | `/`（および`/app.js`・`/display.js`・`/style.css`） | 閲覧用のWebページ（APIではない。`WEB_UI_ENABLED=false`で無効。TODO-031） |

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
| `maxApprovalWindowHours` | number | 承認期限として設定してよい最大の時間（時間単位）。ノードの`/network/properties`の`plugins.aggregate.maxBondedTransactionLifetime`から1時間を引いた値 |
| `blockGenerationTargetSeconds` | number | ネットワークの目標ブロック時間（秒）。ノードの`/network/properties`の`chain.blockGenerationTargetTime` |

```json
{
  "currencyMosaicId": "8268645399043017678",
  "feeMultiplier": "100",
  "hashLockAmountXym": 10,
  "hashLockDurationBlocks": "5760",
  "maxApprovalWindowHours": 47,
  "blockGenerationTargetSeconds": 30
}
```

CLIクライアントはこのレスポンスを無条件には信用しない（サーバーの乗っ取りや偽サーバーへの接続に備えるため。リスクR8、TODO-016）。次のいずれかに当てはまる場合、`create`はトランザクションをサーバーへ送信せずにエラーで終了する。

- 各フィールドが上表の型・形式に合わない（負数、指数表記、小数点以下7桁以上のXYM量など）。
- `hashLockAmountXym`が上限（既定10 XYM、`--max-hash-lock-xym`で変更可）を超える。
- `hashLockDurationBlocks`が上限（既定5760ブロック、`--max-hash-lock-duration-blocks`で変更可）を超える、または下限（既定1440ブロック＝約12時間、`--min-hash-lock-duration-blocks`で変更可）を下回る。下限を設けるのは、期間が短すぎるハッシュロックは交信相手局が承認する前に期限切れとなり、ロックしたXYMが全額没収されるためである。
- `feeMultiplier`から算出した手数料（ハッシュロックとアグリゲートの合計）が上限（既定1 XYM、`--max-fee-xym`で変更可）を超える。

この検証で防げるのは、手数料・ハッシュロック量・期間を過大または過小に指定されることだけである。悪意あるサーバーが、ハッシュロックの確定後にアグリゲートをアナウンスしない場合は防げない。この場合、ハッシュロックは期限切れとなり、ロックしたXYMは没収される（1回の`create`あたり最大でハッシュロック量の上限まで）。

**承認期限**: 交信相手局が承認できる期間（承認期限）は、アグリゲートの期限で決まる。CLIクライアントは、アグリゲートの期限を「作成時刻から、`maxApprovalWindowHours`と『ハッシュロック期間（ブロック数×`blockGenerationTargetSeconds`秒）から1時間を引いた時間』の短い方」に設定する。ただし、サーバーから受け取ったこれらの値は信用せず、期限を短くする方向にだけ使う（上限は47時間、ブロック時間は30秒を超えない値として扱う）。標準的なテストネットの設定（`maxBondedTransactionLifetime = 48h`、目標ブロック時間30秒）では、既定のハッシュロック期間5760ブロックで47時間、下限の1440ブロックで11時間になる。承認期限が2時間未満になる設定では、`create`は作成を拒否する。承認期限を過ぎて未承認のカードは失効し、ハッシュロックしたXYMは没収される。CLIクライアントは`create`の出力に承認期限（`approvalDeadlineUtc`）を表示する。

### 3.3 POST /qsl — QSLカードの作成

発行局のCLIクライアントが、`GET /network/params`で取得した値を使ってローカルでハッシュロック・アグリゲートボンデッドトランザクションを構築・署名した後、その署名済みペイロードをこのエンドポイントに送信する。サーバーはハッシュロックをアナウンスし、その確定を待ってから、アグリゲートボンデッドトランザクションをアナウンスするため、応答まで数秒〜数十秒かかる（既定タイムアウト60秒）。

1.1節の認証ヘッダーは、`AUTH_MODE=required`のフェーズでは必須になる（既定の`observation`フェーズでは省略可能）。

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

**サーバー側の事前検証**

サーバーは、ハッシュロックをアナウンスする前に、次の12項目をすべて検証する（リスクR7、TODO-015）。1つでも満たさない場合は、どのトランザクションもアナウンスせずに`400`を返す。なお、9項目目の比較に使う最低手数料乗数は、リクエストのたびにSymbol REST Gatewayの`/network/fees/transaction`から取得する。また、10〜12項目目の比較に使うネットワーク時刻は、リクエストのたびに`/node/time`から取得する。そのため、`400`で拒否されるリクエストでも、読み取りの問い合わせは2回発生する（`GET /network/params`と同程度の負荷）。

1. 各`payload`が、16進数で表したSymbolトランザクションとして構造上正しい（先頭の`size`フィールドが実際の長さと一致する等）。
2. `signedHashLockPayload`がハッシュロックトランザクションであり、`signedAggregatePayload`がアグリゲートボンデッドトランザクションである。
3. `hashLockTransactionHash`・`aggregateTransactionHash`が、それぞれのペイロードから算出したハッシュと一致する（大文字・小文字は区別しない）。
4. 両ペイロードの署名が、接続先ネットワークのジェネレーションハッシュシードのもとで正しい。
5. ハッシュロックがロック対象としているハッシュが、`aggregateTransactionHash`と一致する。
6. 両ペイロードの署名者が同一である。
7. 1.1節のリクエスト署名が検証済みの場合に限り、両ペイロードの署名者が、リクエスト署名の`keyid`と一致する。
8. ハッシュロックが、ネットワークの通貨モザイクを、3.2節で返す`hashLockAmountXym`・`hashLockDurationBlocks`どおりの量・期間でロックしている。
9. ハッシュロックの手数料が、そのサイズにネットワークの現在の最低手数料乗数（Symbol REST Gatewayの`/network/fees/transaction`の`minFeeMultiplier`）を掛けた額以上である。確定しないまま確定待ちの枠を占有する、手数料不足のハッシュロックを受け付けないためである。
10. ハッシュロックの期限が、ノードの現在のネットワーク時刻（`GET /node/time`）より後で、かつネットワークの通常のトランザクションの期限の上限（`chain.maxTransactionLifetime`）以内である。
11. アグリゲートの期限が、ノードの現在のネットワーク時刻から1時間以上後で、かつネットワークのアグリゲートボンデッドの期限の上限（`plugins.aggregate.maxBondedTransactionLifetime`）以内である。
12. アグリゲートの期限が、ハッシュロックの期間（ブロック数×目標ブロック時間`chain.blockGenerationTargetTime`）が尽きる10分以上前である。サーバーの余裕は、クライアントの余裕（1時間、3.2節）より意図的に小さくしてある。両者が同じだと、端末の時計がわずかに進んでいるだけで常に拒否されるためである。ブロック時間のばらつきは、クライアントの1時間の余裕で吸収する。

10〜12項目目で使うネットワークの設定値は、ノードの`/network/properties`から取得し、1時間キャッシュする。取得できない場合は、推測で補わずに`POST /qsl`をエラーにする。11・12項目目は、ノードがハッシュロックの確定後にアグリゲートを拒否し、ハッシュロックしたXYMが没収される事態を、アナウンスの前に防ぐためのものである。10項目目は、確定しないハッシュロックの確定待ちで、処理の枠と時間を無駄にしないためのものである。利用者の端末の時計が大きくずれている場合も、この検証で`400`になる。

事前検証を通過した後、サーバーはハッシュロックの確定待ちをしている`POST /qsl`の数を、次の2つの上限で制限する。どちらかの上限に達しているときは、待ち行列に入れずに`503`と`Retry-After: 30`ヘッダーを返す。

- サーバー全体での上限（`MAX_CONCURRENT_QSL_CREATIONS`、既定10）。
- 同じ署名者（両ペイロードの署名者）あたりの上限（`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`、既定2）。1つのアカウントが全体の枠を占有して、他の利用者が作成できなくなることを防ぐ。

また、`hashLockTransactionHash`が同じリクエストが処理中のときに再送された場合は、確定待ちを重複して行わずに`409`を返す。

**残るリスク**: 署名者の異なるアカウントを5つ用意した攻撃者は、アカウントごとに2件ずつ枠を使って、サーバー全体の枠（既定値）を占有できる。各アカウントには、ノードに受け付けられるハッシュロックを出せるだけの残高（ハッシュロック量と手数料）が必要である。ハッシュロックが確定すれば手数料を支払い、ハッシュロック量はアグリゲートが確定するまでロックされる。一方、9項目目を満たしていても、ネットワークの混雑などで60秒以内に確定しなかったハッシュロックは、手数料を支払わずに枠を最大60秒占有できる。この占有がどの程度起こりうるかは、テストネットでの実測で確認していない。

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

コサインは、アグリゲートに埋め込まれた**全ての**トランザクションへの同意を意味する。**このエンドポイントはコサインの中身を検証せずに中継するため、承認対象の検証は承認するクライアントの責務である。symqslに準拠するクライアントは、コサインを構築する前に、必ず以下の検証を行わなければならない。** symqsl同梱のCLIクライアントは、コサインを構築する前に3.8節の`GET /qsl/:hash/pending`で承認対象を取得し、ローカルで検証する（リスクR9、TODO-032）。CLIクライアントは、取得した値と自局の公開鍵から、QSLカードとして許される唯一の形（発行局から自局へのQSLデータの転送と、自局から発行局への価値ゼロの確認応答の、2本の埋め込み転送）でアグリゲートを組み立て直す。組み立て直したアグリゲートのハッシュが`hash`と一致し、発行局の署名が正しい場合に限り、QSO内容を表示して利用者の確認を求め、コサインする。ハッシュが一致しない場合（他のトランザクションが埋め込まれている、宛先が自局でない、取得した値が改ざんされている等）は、何も署名・送信せずに終了する。この検証はsymqslサーバーもSymbolノードも信用しない（ハッシュはローカルで計算するため）。

組み立て直すアグリゲートの正確な形は次のとおりである（参照実装は`client/transactionBuilder.ts`の`createQslAggregate`）。

- 種別: `aggregate_bonded_transaction_v3`。ネットワーク: テストネット。署名者: 3.8節の`signerPublicKey`（発行局）。`maxFee`・`deadline`・`signature`は3.8節の値。
- 埋め込みトランザクション（この順序で2本だけ）:
  1. `transfer_transaction_v1`。署名者は発行局、宛先は承認局自身のアドレス、メッセージは3.8節の`message`のバイト列そのもの、モザイク無し。
  2. `transfer_transaction_v1`。署名者は承認局自身、宛先は発行局のアドレス、モザイク無し、メッセージ無し。
- `transactionsHash`は上記2本のマークルルート。

ハッシュの照合に通った後も、CLIクライアントはメッセージを厳密に復号し、次のいずれかに当てはまる場合は承認しない。表示される内容と、実際に署名する内容が食い違わないようにするためである。

- UTF-8として不正、またはBOMを含む。
- QSLカードの必須項目（2章）が無い、文字列でない項目がある、または2章に無い項目がある。
- `comment`以外の項目に、表示可能なASCII文字（0x20〜0x7E）以外の文字がある（見た目の似た文字、幅ゼロの文字、表示順を入れ替える制御文字の混入を防ぐ）。
- 復号した内容を符号化し直したバイト列が、元のメッセージと一致しない（重複したキー、余分な空白など）。ここでの「符号化」は、先頭の`0x00`に続けて、解析した値をECMAScriptの`JSON.stringify`（引数は値のみ）で文字列化し、UTF-8にしたものである。キーの順序は解析した順のまま、`/`はエスケープせず、ASCII以外の文字はエスケープせずにそのまま書き、`"`と`\`はそれぞれ`\"`と`\\`に、制御文字は小文字16進の`\u00XX`形式（`\n`等の短縮形があるものは短縮形）に、対になっていないサロゲートは小文字16進の`\udXXX`形式になる（ES2019以降の`JSON.stringify`の挙動）。この段階に達するのは2章の項目名だけなので、整数に見えるキーを先に並べるECMAScriptの規則は関係しない。他の言語で準拠クライアントを実装する場合は、この規則と1バイト単位で一致させること（一致しない実装は、正規のカードを拒否してしまう）。

表示の際、Unicodeの一般カテゴリCc（制御文字）・Cf（書式文字）・Zl（行区切り）・Zp（段落区切り）に属する文字は、エスケープして表示する（実際に含まれうるのは`comment`だけである）。また、発行局のアカウント（アドレスと公開鍵）を表示し、`fromCallsign`は発行局の自己申告であってsymqslが検証したものではないことを明示する（[TODO-023](../../todo/TODO.md)）。

1.1節の認証ヘッダーは、`AUTH_MODE=required`のフェーズでは必須になる（既定の`observation`フェーズでは省略可能）。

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
| `issuerPublicKey` | string | QSLカードに署名した（発行した）アカウントの公開鍵（64桁の16進数、大文字。`state`が`approved`の場合のみ） |
| `approverPublicKey` | string | QSLカードにコサインした（承認した）アカウントの公開鍵（64桁の16進数、大文字。`state`が`approved`の場合のみ） |

**`approved`と答える条件**: トランザクションが確定していることに加えて、確定したトランザクションが、3.4節で準拠クライアントが組み立て直すQSLカードの形と同じ構造であること。すなわち、(1) アグリゲートボンデッドトランザクションであり、(2) 埋め込みトランザクションはちょうど2本で、どちらもモザイクを送らない転送トランザクションであり、(3) メッセージ付きの1本（QSLデータ）はアグリゲートの署名者（発行アカウント）が署名し、もう1本の署名者（承認アカウント）のアドレスに宛てたものであり、(4) メッセージ無しの1本（受領確認）は発行アカウントと異なる承認アカウントが署名し、発行アカウントのアドレスに宛てたものであること。2本は位置ではなく役割で区別する。承認アカウントが確定したアグリゲートの埋め込みトランザクションの署名者であることから、そのアカウントがコサインしたことはSYMBOLのコンセンサスが保証する。この条件を満たさない確定済みトランザクションには、`409`を返す（1つのアカウントだけで確定させたトランザクションを「承認済み」と答えないため。TODO-031のセキュリティレビュー指摘）。`data`の復号は寛容に行う（2章の承認時の制約〔印字可能なASCII等〕を満たさない内容でも、チェーン上の内容をそのまま返す）。ただし、メッセージがJSONとして読めない場合や、QslCardDataの型（必須項目がすべて文字列、任意項目は文字列または省略）を満たさない場合は、QSLカードではないものとして`409`を返す。

`data.fromCallsign`・`data.toCallsign`は発行局の自己申告であり、本APIは検証しない。チェーンが保証するのは、`issuerPublicKey`と`approverPublicKey`の2つのアカウントが`data`に署名したことである。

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
  "issuerPublicKey": "3B6A...DA29",
  "approverPublicKey": "9A49...6B24",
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

### 3.6 POST /accounts — アカウント登録チャレンジの発行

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

### 3.7 POST /accounts/:challengeId/confirm — アカウントの有効化

3.6節で発行された`nonce`に対する署名を提出し、所有証明を完了してアカウントを有効化する。署名対象は、レスポンスで返された`nonce`文字列（16進数表記の文字列そのもの）のUTF-8バイト列であり、その文字列をデコードしたバイト列ではない。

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

チャレンジが存在しない・消費済みの場合は`404`、有効期限切れの場合は`410`、署名が`nonce`と一致しない場合は`400`を返す（4章参照）。既に有効化済みの公開鍵に対する、正しい署名での再確認は、同じレスポンスを冪等に返す（誤った署名での再確認は、消費済みチャレンジへの正しくないアクセスとして`404`になる）。

**未登録の公開鍵の扱い**: 登録は任意。未登録の公開鍵も`free`ティア相当の既定のレート制限で`POST /qsl`等を呼び出せる（1.1節参照）。

**スコープ外**: アカウントの失効（revoke）・鍵ローテーションのための自己サービスAPIは提供しない。管理者認証の仕組みが未設計のため、運用者がSQLiteファイルを直接操作する運用とする。課金集計（利用量の期間集計）は課金要件確定後に別途追加する（[TODO-027](../../todo/TODO.md)）。

### 3.8 GET /qsl/:hash/pending — 承認待ちのQSLカードの確認情報

交信相手局のCLIクライアントが、`approve`でコサインする前に呼び出す（3.4節、リスクR9、TODO-032）。承認待ちのトランザクションは、もともとSymbolノードの部分トランザクションプールで公開されているため、認証不要とする（`GET /qsl/:hash`と同じ）。クライアントがSymbolノードを直接意識せずに済むよう、symqslサーバーがノードの`GET /transactions/partial/{hash}`から必要な項目だけを取り出して返す。

サーバーは、埋め込みトランザクションが2本で、そのうちメッセージ付きが1本であることだけを確認する（満たさなければ`409`）。承認してよいかどうかの判断は、クライアントが3.4節のとおりローカルで行う。そのため、このレスポンスの値をクライアントが信用する必要はない。

**パスパラメータ**

| パラメータ | 説明 |
|---|---|
| `hash` | 承認対象のアグリゲートトランザクションハッシュ（64桁16進数） |

**レスポンス（200 OK）**

| フィールド | 型 | 説明 |
|---|---|---|
| `aggregateTransactionHash` | string (hex) | 対象のトランザクションハッシュ（大文字） |
| `signerPublicKey` | string (hex) | アグリゲートの署名者（発行局）の公開鍵（大文字） |
| `signature` | string (hex) | 発行局によるアグリゲートの署名（大文字） |
| `maxFee` | string (10進数) | アグリゲートの最大手数料（マイクロXYM） |
| `deadline` | string (10進数) | アグリゲートの有効期限（ネットワーク時刻） |
| `message` | string (hex) | QSLデータを運ぶ転送トランザクションのメッセージのバイト列（大文字。先頭の`00`を含む、チェーン上のままの値） |

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "signerPublicKey": "3B6A...27",
  "signature": "9C1D...0F",
  "maxFee": "48000",
  "deadline": "123456789000",
  "message": "007B2266726F6D43616C6C7369676E223A...7D"
}
```

**エラー**: 承認待ちのトランザクションとして存在しない場合は`404`、QSLカードの形でない場合は`409`。

### 3.9 GET /qsl/pending — 自分宛ての承認待ちQSLカードの一覧

交信相手局のCLIクライアントの`pending`コマンドが呼び出す（TODO-040）。指定したアドレスが関わる承認待ちのトランザクションを、Symbolノードの部分トランザクションプールから新しい順に、1ページ20件で最大3ページ（60件）調べる。そのうちQSLカードの形のものを、3.8節と同じ形式で返す。これにより、交信相手局は、発行局からハッシュを別の経路で受け取らなくても、自分宛ての承認待ちカードを見つけられることが多い。

この一覧は**ベストエフォート**である。ノードのアドレスによる絞り込みは、そのアドレスが発行したカードや、第三者がそのアドレス宛てに作ったトランザクションにも一致し、それらも60件の枠を使う。60件を調べてもなお続きがありうる場合と、個々のカードの取得に失敗した（タイムアウト等で、そのカードが自局宛てだった可能性を否定できない）場合は、`truncated`を`true`にする。確実な方法は、引き続き、発行局からハッシュを受け取って`approve <hash>`を実行することである。

認証は不要とする（部分トランザクションプールはもともと公開されている）。1回の呼び出しでSymbolノードに最大63回問い合わせる（カードの取得は5件ずつ並行して行う）ため、次の3つで負荷を抑える。

- 接続元IP単位のレート制限（`RATE_LIMIT_FREE_PER_MINUTE`、他のエンドポイントとは別の枠）。リバースプロキシの配下で運用する場合は、`TRUST_PROXY`を設定しないと全利用者が1つの枠を共有する（[技術者向けの文書 §2.3](../technical-guide/technical-guide.md#23-設定項目)）。
- サーバー全体での1分あたりの呼び出し回数の上限（`PENDING_LIST_PER_MINUTE`、既定20）。接続元IPを多数使い分けても、ノードへの負荷が一定以上にならないようにするためである。この枠は全利用者で共有しており、現状では1つの接続元からでも使い切れる（不正な`address`のリクエストや、同時実行数の上限で`503`になるリクエストも枠を消費する）。その間、他の利用者には`429`が返る。改善は[TODO-043](../../todo/TODO.md)で追跡している。
- 同時に処理する呼び出しの上限（サーバー全体で4件、接続元IPあたり1件）。超えた場合は`503`と`Retry-After: 10`を返す。

QSLカードの形でないものと、取得の間にプールから消えたものは、黙って読み飛ばす。それ以外の理由で取得に失敗したものは、一覧全体を失敗させずに読み飛ばし、`truncated`を`true`にする。

返す内容をクライアントが信用する必要はない。CLIクライアントは各カードについて、3.4節の`approve`と同じ検証（組み立て直したハッシュの照合と、メッセージの厳密な復号）を行い、通過したものだけを承認可能なカードとして表示する。通過しないものは「承認できない」と報告する。自局が発行したカードは表示しない。`truncated`が`true`の場合は、一覧が不完全でありうる旨を警告する。

**クエリパラメータ**

| パラメータ | 説明 |
|---|---|
| `address` | 自局のSymbolアドレス（39文字。大文字・小文字は区別せず、`-`による区切りは除いて扱う） |

**レスポンス（200 OK）**

```json
{ "cards": [ { "aggregateTransactionHash": "8F3A...E1", "signerPublicKey": "3B6A...27", "signature": "9C1D...0F", "maxFee": "48000", "deadline": "123456789000", "message": "007B...7D" } ], "truncated": false }
```

`cards`の各要素は3.8節のレスポンスと同じ項目を持つ。該当が無ければ`cards`は空の配列になる。

**エラー**: `address`の形式が不正な場合は`400`、レート制限を超えた場合は`429`、同時に処理する呼び出しが上限に達している場合は`503`。

## 4. エラー応答

すべてのエンドポイントで、エラー時は以下の形式でJSONを返す。

```json
{ "error": "エラー内容を示すメッセージ" }
```

| HTTPステータス | 発生条件の例 |
|---|---|
| 400 | リクエストの形式が不正（ハッシュが64桁の16進数でない、`signedHashLockPayload`/`signedAggregatePayload`が`{payload: string}`形式でない、`cosignature`の形式が不正、`cosignature.parentHash`が`:hash`と不一致、`POST /qsl`の署名済みペイロードが3.3節の事前検証（12項目）を満たさない、`GET /qsl/pending`の`address`の形式が不正、`POST /accounts/:challengeId/confirm`で署名が`nonce`と一致しない等）。symqsl自身が事前検証で検出したもの |
| 400系（`SYMBOL REST` 由来） | symqslの事前検証を通過した後、Symbol REST Gatewayが署名や内容を不正と判断した場合（例: 署名が対象データと一致しない、手数料が不足している） |
| 404 | 指定したトランザクションハッシュが存在しない（`GET /qsl/:hash/pending`では、承認待ちのトランザクションとして存在しない。承認済み・期限切れも含む）。または`POST /accounts/:challengeId/confirm`で、チャレンジが存在しない・既に消費済みの場合（3.7節） |
| 401 | `AUTH_MODE=required`のフェーズで、1.1節の認証ヘッダーが欠落・不正、または期限切れ・nonce重複によりリプレイと判定された場合。既定の`observation`フェーズでは発生しない |
| 409 | `POST /accounts`で、指定した公開鍵が既に有効なアカウントとして登録済みの場合（3.6節）。または`POST /qsl`で、`hashLockTransactionHash`が同じリクエストが処理中の場合（3.3節）。または`GET /qsl/:hash/pending`で、承認待ちのトランザクションがQSLカードの形（埋め込みトランザクション2本、うちメッセージ付き1本）でない場合（3.8節）。または`GET /qsl/:hash`で、確定済みのトランザクションがQSLカードの形でない場合（3.5節） |
| 410 | `POST /accounts/:challengeId/confirm`で、チャレンジが有効期限切れの場合（3.7節） |
| 413 | リクエスト本文が上限（20KB）を超えた場合 |
| 415 | JSONのリクエスト本文が圧縮されている場合（`identity`以外の`Content-Encoding`が付いている。1章参照）、またはcharsetがUTF-8以外の場合 |
| 429 | レート制限（`RATE_LIMIT_FREE_PER_MINUTE`、既定60秒あたり30リクエスト。`GET /qsl/pending`は接続元IP単位の別枠と、サーバー全体の`PENDING_LIST_PER_MINUTE`）を超過した場合 |
| 502 | Symbol REST Gatewayへの接続失敗、タイムアウト、その他予期しないエラー |
| 503 | `GET /qsl/pending`で、同時に処理する呼び出しが上限（サーバー全体で4件、接続元IPあたり1件）に達している場合（`Retry-After: 10`、3.9節）。または`POST /qsl`で、ハッシュロックの確定待ちをしているリクエストの数が、サーバー全体の上限（`MAX_CONCURRENT_QSL_CREATIONS`、既定10）または署名者あたりの上限（`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`、既定2）に達している場合。`Retry-After: 30`ヘッダーを付ける（3.3節） |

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
    API-->>SenderCli: 200 { currencyMosaicId, feeMultiplier, hashLockAmountXym, hashLockDurationBlocks, ... }
    Note over SenderCli: ローカルでハッシュロック・<br/>アグリゲートボンデッドを構築・署名

    SenderCli->>API: POST /qsl (signedHashLockPayload, signedAggregatePayload, ...)
    API->>Node: PUT /transactions (ハッシュロック)
    API->>Node: GET /transactionStatus/{hash} (確定まで)
    API->>Node: PUT /transactions/partial (アグリゲートボンデッド)
    API-->>SenderCli: 202 { aggregateTransactionHash, hashLockTransactionHash }

    RecipientCli->>API: GET /qsl/{hash}/pending
    API->>Node: GET /transactions/partial/{hash}
    API-->>RecipientCli: 200 { signerPublicKey, signature, maxFee, deadline, message }
    Note over RecipientCli: QSLカードの形で組み立て直してハッシュを照合し、<br/>QSO内容を表示して利用者が確認した後、<br/>ローカルでデタッチドコサインを構築・署名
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
| 0.5.0 | 2026-09-22 | サーバー・クライアント間認証とアカウントレジストリの実装完了（TODO-028）を反映。全節から「設計決定・未実装」を削除し、`AUTH_MODE`による段階的導入の実際の挙動を記載。3.7節に署名対象（`nonce`文字列のUTF-8バイト列）を明記し、署名不一致時の`400`応答を追加。エラー応答表（4章）から「実装後」の但し書きを削除し、429のレート制限値を記載 |
| 0.6.0 | 2026-09-22 | DXペディション向けの任意項目（`frequencyMhz`・`dxccEntity`・`cqZone`・`ituZone`）を2章のQslCardData定義に追加 |
| 0.7.0 | 2026-10-08 | リソース枯渇対策（R7・TODO-015）として、3.3節に`POST /qsl`のサーバー側事前検証（9項目）、同時実行数の上限（全体・署名者あたり）、処理中の重複リクエストの拒否（409）、残るリスクを追加し、エラー応答に`409`・`503`の発生条件を追加。手数料・ハッシュロック量の上限チェック（R8・TODO-016）として、3.2節にCLIクライアントがレスポンスを検証する条件（期間の下限を含む）と、この検証で防げない場合を追加 |
| 0.8.0 | 2026-10-09 | 承認前の内容確認（リスクR9・TODO-032）のため、3.8節`GET /qsl/:hash/pending`を新設し、エンドポイント一覧・3.4節・4章（404・409）・5.1節の処理シーケンスを更新。3.4節に、準拠クライアントが行わなければならない検証、組み立て直すアグリゲートの正確な形、メッセージの厳密な復号の条件を記載。2章に、承認できるQSLカードの制約（作成側でも検証する）を追記 |
| 0.9.0 | 2026-10-09 | 承認期限の延長と自分宛ての承認待ち一覧（TODO-040）を反映。3.2節に承認期限を追記し、ハッシュロック期間の下限の説明との食い違いを解消。3.3節の事前検証に期限に関する3項目（10〜12、ネットワークの設定値はノードから取得）を追加。3.2節のレスポンスに`maxApprovalWindowHours`・`blockGenerationTargetSeconds`を追加。3.9節`GET /qsl/pending`（ベストエフォートの一覧、ページ送り、`truncated`、同時実行数の上限）を新設し、エンドポイント一覧・4章を更新 |
| 0.9.1 | 2026-10-09 | 英語版（`external-design.en.md`、TODO-042）へのリンクを追加。3.3節の期限関連の設定値のキャッシュ期間の記述（1時間）を実装に合わせて修正 |
| 0.9.2 | 2026-10-10 | 5.1節の処理シーケンス図の`GET /network/params`の応答に、0.9.0で追加した項目があることを示す`...`を追記 |
| 0.9.3 | 2026-10-10 | エンドポイント一覧に、閲覧用のWebページ（`/`、TODO-031）を追加 |
| 0.10.0 | 2026-10-10 | TODO-031のレビュー指摘を反映。3.5節: 確定済みのトランザクションがQSLカードの形であることを確かめてから`approved`と答える条件と、満たさない場合の`409`を追加し、レスポンスに`issuerPublicKey`・`approverPublicKey`を追加。4章の409に同じ条件を追加。1章に、全レスポンスに付けるセキュリティ関連ヘッダーを追記。エンドポイント一覧の`/`の行を末尾へ移動し、`/display.js`を追記 |
| 0.10.1 | 2026-10-10 | 3.5節に、メッセージがJSONとして読めない場合・QslCardDataの型を満たさない場合も`409`とすることを追記（TODO-031のsecurity-criticラウンド2の指摘）。エンドポイント一覧の`GET /qsl/pending`の概要を、実際の応答の範囲に合わせて修正 |
| 0.10.2 | 2026-10-25 | 1章に、リクエスト本文の圧縮を受け付けないこと（`415`）と本文の上限（20KB、`413`）を追記し、4章に`413`・`415`（charsetがUTF-8以外の場合を含む）を追加（依存パッケージの脆弱性対応のセキュリティレビューの指摘。`identity`の扱いと`415`の条件はQAレビューの指摘で同日に補足） |
