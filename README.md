# symqsl

SYMBOLブロックチェーンを使って、アマチュア無線局向けのQSLカード情報を作成・承認・保管・参照するREST APIサービス。

QSLカードの一生（作成 → 承認 → 保管 → 参照）を、SYMBOLのアグリゲートボンデッドトランザクション（発行局の署名＋交信相手局のコサインで確定するトランザクション）にそのまま対応させています。詳細な設計は[プロジェクト文書](docs/README.md)を参照してください。

## セットアップ

```bash
npm install
cp .env.example .env
npm run dev
```

現在はSYMBOL **テストネット**に接続する設定です。テスト用のXYMは [テストネットフォーセット](https://testnet.symbol.tools) から取得できます。

## コマンド

- `npm run dev` — `tsx watch` によるホットリロード開発サーバー
- `npm run build` — `dist/` へのTypeScriptビルド
- `npm start` — ビルド済みサーバーの起動
- `npm run typecheck` — 型チェックのみ実行
- `npm test` — vitest によるユニットテスト実行（単体テストは `npm test -- <ファイル名>` のように絞り込み可能）

## ドキュメント

詳しい仕様・設計・利用方法は [`docs/`](docs/README.md) 配下のプロジェクト文書を参照してください。

| 文書 | 内容 |
|---|---|
| [プロジェクト管理文書](docs/project-management/project-charter.md) | プロジェクトの目的・スコープ・意思決定・課題 |
| [要求仕様書](docs/requirements/requirements.md) | 機能・非機能要件（第三者向け概要を兼ねる） |
| [アーキテクチャ設計書](docs/architecture/architecture.md) | システム構成・デプロイ方法・ネットワーク要件 |
| [外部設計書](docs/external-design/external-design.md) | API仕様（インタフェース仕様） |
| [内部設計書](docs/internal-design/internal-design.md) | ソフトウェア内部設計 |
| [技術者向けの文書](docs/technical-guide/technical-guide.md) | 導入・デプロイ・運用ガイド |
| [エンドユーザ向けの文書](docs/user-guide/user-guide.md) | 利用者向けの事前準備・操作説明 |

進行中のタスクは、プロジェクト文書とは別に[`todo/`](todo/TODO.md)で管理しています。

## セキュリティ上の注意（開発中のMVP scaffold）

現状のAPIは**秘密鍵をリクエストボディでそのまま受け取って署名する**設計になっています。ローカルでの疎通確認・開発用途に限定してください。実運用に載せる前に、クライアント側署名（秘密鍵をサーバーに送らない設計）への置き換えが必須です。また接続先は必ずテストネットのままにし、本番運用（メインネット・実XYM）に切り替える前に鍵の取り扱いを再設計してください。

## ライセンス

[MIT License](LICENSE)。QSLカードを代替するOSSとして広く採用されることを優先し、商用・非商用を問わず組み込みやすい寛容型ライセンスを採用しています。依存パッケージ（`symbol-sdk`、`express`、`dotenv`ほか）はほぼ全てMIT・BSD・Apache-2.0等の寛容型ライセンスのみで構成されており、コピーレフト由来の制約はありません（1点未確認の依存あり。[プロジェクト管理文書 リスクR5](docs/project-management/project-charter.md#6-リスク課題一覧)参照）。詳しい検討経緯は[プロジェクト管理文書](docs/project-management/project-charter.md#5-意思決定ログ)を参照してください。
