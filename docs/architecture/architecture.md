# アーキテクチャ設計書

| 項目 | 内容 |
|---|---|
| 文書種別 | アーキテクチャ設計書 |
| バージョン | 0.3.0 |
| 最終更新日 | 2026-09-13 |
| 対象システム | symqsl |

## 1. システム構成

symqslは、単一のNode.jsプロセスとして動作するREST APIサーバーであり、SYMBOL REST Gateway（ノード）を経由してSYMBOLブロックチェーンと通信する。本システム自体は状態を保持しない（QSLカードの正本データはブロックチェーン上にある）。

トランザクションの構築・署名は、利用者のローカル環境で動作するCLIクライアント（`client/`、本リポジトリに同梱）が行う。秘密鍵はCLIクライアントのプロセス内にのみ存在し、symqsl APIサーバーへは送信されない。

```mermaid
flowchart LR
    cli["CLIクライアント\n(client/、利用者のローカル環境)"]
    api["symqsl API\n(Node.js / Express)"]
    node["Symbol REST Gateway\n(テストネットノード)"]
    chain["SYMBOL ブロックチェーン\n(テストネット)"]

    cli -->|"HTTPS: JSON\n(署名済みトランザクションのみ)"| api
    api -->|HTTPS: REST| node
    node --> chain
```

## 2. 成果物の範囲

| 成果物 | 内容 |
|---|---|
| ソースコード一式（サーバー） | 本リポジトリの `src/` 以下（TypeScript製REST API） |
| ソースコード一式（CLIクライアント） | 本リポジトリの `client/` 以下（TypeScript製、`npm run client`で実行） |
| コンテナイメージ定義 | リポジトリ直下の `Dockerfile` / `.dockerignore`（サーバーのみが対象。CLIクライアントは利用者のローカル環境で`tsx`実行する想定で、現時点ではコンテナ化・配布用バイナリ化はしていない。クライアントが使う`symbol-sdk`はサーバーの実行には不要なため`devDependencies`に置いており、サーバー用コンテナイメージ（`npm ci --omit=dev`）には含まれない。CLIクライアントを実行するには`npm install`（開発依存を含む完全インストール）が必要） |
| プロジェクト文書 | `docs/` 以下の7種文書 |

範囲外: SYMBOLノード自体の構築・運用（公開されているテストネットノードを利用する前提）、エンドユーザ向けGUI、鍵管理システム（CLIクライアントは秘密鍵を環境変数または対話入力で受け取るのみで、保存・管理は行わない）。

## 3. コンポーネント構成

| コンポーネント | 責務 |
|---|---|
| `src/routes/`, `src/app.ts`, `src/index.ts` | HTTPリクエストの受付・ルーティング（Express） |
| `src/qsl/` | QSLカードのドメインロジック（データ形式、メッセージ変換、ユースケース） |
| `src/symbol/` | SYMBOLブロックチェーンとの通信（アナウンス・状態照会・ネットワークパラメータ取得。プレーンな`fetch`のみで、`symbol-sdk`には依存しない）。トランザクションの構築・署名は行わない |
| `client/`（利用者のローカル環境で実行） | トランザクションの構築・署名（`symbol-sdk` v3使用）、秘密鍵の読み取り、symqsl APIの呼び出し |
| Symbol REST Gateway（外部） | SYMBOLノードが提供するREST API。トランザクションのアナウンス・状態照会を行う |

詳細なモジュール設計は[内部設計書](../internal-design/internal-design.md)を、APIの詳細は[外部設計書](../external-design/external-design.md)を参照。

## 4. クラウドへのデプロイ

### 4.1 前提

特定のクラウドベンダーを前提とせず、**Docker コンテナとして起動できる汎用的な構成**とする。AWS / GCP / Azure / さくらのクラウド等、コンテナ実行環境（例: ECS/Fargate、Cloud Run、Container Apps、VPS上のDocker等）であればどれでも同一のイメージをデプロイできる。

### 4.2 コンテナ構成

- `Dockerfile` はマルチステージビルド構成（ビルド用ステージでTypeScriptをコンパイルし、実行用ステージには本番依存のみを含める）。
- コンテナは単一プロセス・ステートレスとして動作する。永続ボリュームは不要（データはSYMBOLブロックチェーン上に保管されるため）。
- 設定は環境変数（`SYMBOL_NODE_URL` / `PORT` / `HASH_LOCK_AMOUNT_XYM` / `HASH_LOCK_DURATION_BLOCKS`）で注入する。`.env.example`を参照。

```bash
docker build -t symqsl .
docker run --rm -p 3000:3000 \
  -e SYMBOL_NODE_URL=https://sym-test-01.opening-line.jp:3001 \
  -e PORT=3000 \
  symqsl
```

上記コマンドでのビルド・起動を2026-09-13にDocker 29.7.2（ローカル環境）で確認済み。ビルドは`node:26-slim`のマルチステージ構成通りに完了し、実行用ステージの`npm ci --omit=dev`は`symbol-sdk`を含む開発依存を一切インストールしない（69パッケージのみ）。起動したコンテナに対して`GET /health`・`GET /network/params`（実際のテストネットノードから値を取得）・`POST /qsl`（バリデーションエラーの応答）で疎通を確認した。

### 4.3 スケーリング方針

現フェーズでは水平スケールを要件としない（NFR-3）。将来的に複数インスタンスで運用する場合も、本システムはステートレスなため単純な水平スケールで対応可能。サーバーは秘密鍵を受け取らない（[プロジェクト管理文書](../project-management/project-charter.md) R1参照）ため、スケールにあたって鍵管理上の追加の制約はない。

## 5. ネットワーク要件

| 通信 | 方向 | プロトコル/ポート | 説明 |
|---|---|---|---|
| クライアント → symqsl API | インバウンド | HTTPS推奨（現状はHTTP/JSON、TLS終端は前段のロードバランサ等で行う想定） / `PORT`環境変数で指定（既定3000） | REST APIエンドポイント |
| symqsl API → Symbol REST Gateway | アウトバウンド | HTTPS / 3001（既定のテストネットノード） | トランザクションのアナウンス・状態照会 |

symqsl自体は他システムからのインバウンド以外に待ち受けポートを持たない。アウトバウンド通信はSYMBOL REST Gatewayへの接続のみで完結する。

## 6. 外部依存

- **SYMBOLテストネットノード**（既定: `https://sym-test-01.opening-line.jp:3001`）。可用性・稼働継続は運営者の善意によるものであり、SLAは存在しない。障害時は`SYMBOL_NODE_URL`を他の公開テストネットノードに切り替える。
- **Node.js ランタイム**（開発・動作確認は v26 系で実施。`symbol-sdk` がESM専用パッケージであるため、Node.jsのESM対応バージョンが必要）。

## 7. セキュリティ境界（現状）

- 認証・認可の仕組みは現状存在しない。ネットワーク到達可能な相手は誰でもAPIを呼び出せる。
- 秘密鍵はsymqsl APIサーバーに送信・保持されない。CLIクライアント（`client/`）が、環境変数または対話式のマスク入力プロンプトで秘密鍵を読み取り、その場でトランザクションに署名する（[要求仕様書](../requirements/requirements.md) NFR-4参照）。秘密鍵の保護境界は、以前の「symqsl APIサーバー」から「CLIクライアントを実行する利用者のローカル環境」に移った。CLIクライアント自体は秘密鍵の永続化・ファイル保存を行わない。

## 8. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名への移行に伴い、構成図・成果物範囲・コンポーネント構成・セキュリティ境界を更新 |
| 0.3.0 | 2026-09-13 | Dockerビルド・起動を実環境で検証済みに更新（TODO-005）。`symbol-sdk`が`devDependencies`化されたことに伴うコンポーネント構成の訂正も反映 |
