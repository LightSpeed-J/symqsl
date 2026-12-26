# symqsl プロジェクト文書

このディレクトリ配下の7種類の文書群を総称して「プロジェクト文書」と呼びます。文書種別ごとにディレクトリを分離して管理しています。

| ディレクトリ | 文書 | 主な読者 | 目的 |
|---|---|---|---|
| [project-management/](project-management/project-charter.md) | プロジェクト管理文書 | プロジェクト関係者 | プロジェクト自体の目的・スコープ・意思決定・課題を管理する（[品質保証プロセス](project-management/quality-assurance.md)・[商品性評価プロセス](project-management/competitiveness-review.md)・[Issue仕分けプロセス](project-management/issue-triage.md)・[セキュリティレビュープロセス](project-management/security-review.md)・[サステナビリティ評価プロセス](project-management/sustainability-review.md)を含む） |
| [requirements/](requirements/requirements.md) | 要求仕様書（[英語版](requirements/requirements.en.md)） | 第三者・関係者 | システムの機能概要を第三者にも分かる形で示す |
| [architecture/](architecture/architecture.md) | アーキテクチャ設計書 | アーキテクト・技術者 | システム構成、成果物の範囲、クラウドへのデプロイ方法、ネットワーク要件など外形を示す |
| [external-design/](external-design/external-design.md) | 外部設計書（[英語版](external-design/external-design.en.md)） | 連携先の開発者 | ソフトウェアのインタフェース仕様（API仕様）を示す |
| [internal-design/](internal-design/internal-design.md) | 内部設計書 | 実装担当（Claude Code含む） | ソフトウェア内部の仕様を管理する |
| [technical-guide/](technical-guide/technical-guide.md) | 技術者向けの文書（[英語版](technical-guide/technical-guide.en.md)） | 導入・運用する技術者 | システム構成・外部仕様を理解し、事前準備・デプロイ・運用を行うための情報を提供する |
| [user-guide/](user-guide/user-guide.md) | エンドユーザ向けの文書（[英語版](user-guide/user-guide.en.md)）。[QSLカードの検証手順](user-guide/verification-procedure.md)（[英語版](user-guide/verification-procedure.en.md)）を含む | エンドユーザ（アマチュア無線家）。検証手順はアワードの運営者・QSLマネージャー | エンドユーザが事前準備・操作を理解するための情報を提供する。検証手順は、カードを受け取る側が真正性を自分で確かめる手順を示す（TODO-041の前提） |

## 位置づけ

- リポジトリ直下の `README.md`（英語）と `README.ja.md`（日本語）は開発者向けのクイックスタートであり、詳細はここに置く各文書を参照します。
- **言語**: プロジェクト文書は日本語で書き、日本語版を正本とします。日本語を読めない利用者・コントリビューターのため、README（`README.md`が英語版、`README.ja.md`が日本語版）、外部設計書（`external-design.en.md`）、要求仕様書（`requirements.en.md`）、技術者向けの文書（`technical-guide.en.md`）、エンドユーザ向けの文書（`user-guide.en.md`）と、QSLカードの検証手順（`verification-procedure.en.md`）には英語版があります（TODO-042・TODO-044）。これらの文書の英語版は、翻訳元の版数を冒頭に記載します（READMEには版数が無いため、同じコミットで両方を更新することで同期を保ちます）。日本語版を変更したときは英語版も同じ変更で更新し、英語版を直接変更したいときは、日本語版にも同じ変更を加えます。食い違った場合は日本語版が優先します。
- **版と変更履歴**: 版の付いた文書（冒頭に`| バージョン |`の行があるもの）の版は、`npm run doc:bump -- <文書> <patch|minor|major> "<要約>"`でだけ上げ、冒頭の版・最終更新日・変更履歴の行をまとめて更新します。1つのコミットで1つの文書の版を上げるのは1回で足ります（変更が増えたら、そのコミットでまだコミットしていない行の要約を直します）。コミット済みの変更履歴の行と`todo/archive/`の行は書き換えず、訂正は新しい行で記録します。日本語の文書を変えたら、英訳も同じ変更で直し、「Translated from」の版と翻訳の履歴の行を更新します（逆も同じです）。これらは`npm run check:versioning`（CIと、`npm run hooks:install`で入れるpre-commitフック）が機械的に確かめます。フックが失敗したときは、`--no-verify`で通さず、指摘を直します（TODO-082）。
- `CLAUDE.md` はClaude Codeがこのリポジトリで作業する際の実務的な手引きであり、[内部設計書](internal-design/internal-design.md)の要点を実装作業向けに凝縮したものです。仕様の正本（source of truth）は本ディレクトリの各文書です。
- 実装の前の方式の比較は、設計検討書として該当する文書のディレクトリに置きます（[ログ照合による一括確認とコールサインの対応表](architecture/design-study-log-matching-and-directory.md)〔TODO-048・049・023。2026-11-14に決定済み〕、[交信記録と確認応答の詳細設計](architecture/design-study-log-records.md)〔TODO-048。2026-12-26に決定済み。未実装〕と、[CLIクライアントのMCPサーバー機能](architecture/design-study-mcp-server.md)〔TODO-066。2026-11-25に決定済み。未実装〕）。設計検討書は仕様の正本ではありません。決定した内容は7種の文書へ移します。
- symqsl本体と分けて計画する汎用の部品（AIの指示の検証、TODO-105、保留中）の文書は、[`instruction-gate/`](../instruction-gate/README.md)に置きます。本体の仕様には含みません。
- 各文書は現在のプロジェクトの段階（テストネットを既定とし、メインネットは明示的な指定でのみ使える試験的な扱いのMVP）を反映しています。フェーズが進むごとに更新してください。
