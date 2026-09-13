# ToDoリスト

運用ルールは[README.md](README.md)を参照。

## 進行中・未着手

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-001 | qa-criticサブエージェントの動作確認 | 未着手 | 中 | 2026-09-12 | 2026-09-13 | `.claude/agents/qa-critic.md`をセッション開始時の読み込み後に実際に起動し、[品質保証プロセス](../docs/project-management/quality-assurance.md)のQAサイクルを一巡試す。次回セッションでproduct-critic（TODO-008）と合わせて実施予定 | [品質保証プロセス](../docs/project-management/quality-assurance.md) |
| TODO-002 | テストネット資金付きアカウントでのE2E実証 | 未着手 | 高 | 2026-09-12 | 2026-09-12 | 実際に資金を持つテストネットアカウントで作成→承認→参照までを一通り実行し、特に確定済みトランザクションからのQSLデータデコード経路（`extractQslData`）を実地検証する | [プロジェクト管理文書 Phase 3](../docs/project-management/project-charter.md#4-マイルストーン想定) |
| TODO-003 | クライアント側署名方式への置き換え | 未着手 | 高 | 2026-09-12 | 2026-09-12 | 秘密鍵をAPIリクエストボディで受け取らない設計に置き換える。本番運用（メインネット・実資金）の前提条件 | [プロジェクト管理文書 リスクR1](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-004 | ハッシュロック期限切れ時の運用ルール策定 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | 交信相手局が承認しないままハッシュロックが期限切れになった場合の、承認督促や再発行の運用手順を決める | [プロジェクト管理文書 リスクR3](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-005 | Dockerfileの実ビルド・起動検証 | 未着手 | 中 | 2026-09-12 | 2026-09-12 | 開発環境にDockerが未導入のため、`Dockerfile`のビルド・起動はこれまで未検証。実際のDocker環境で疎通確認を行う | [アーキテクチャ設計書 4.2](../docs/architecture/architecture.md#42-コンテナ構成) |
| TODO-006 | GitHubリポジトリの公開判断 | 未着手 | 低 | 2026-09-12 | 2026-09-13 | 現在は非公開（プライベート）で運用中。公開判断の目安（G1〜G5）に照らして、公開のタイミングを判断する | [プロジェクト管理文書 7章](../docs/project-management/project-charter.md#7-githubリポジトリの公開基準) |
| TODO-007 | `symbol-crypto-wasm-node`のライセンス確認 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | `symbol-sdk`の直接依存だがpackage.json・LICENSEファイルともにライセンス表記がない。upstream（symbol/symbol）への確認、または代替手段の要否を検討する | [プロジェクト管理文書 リスクR5](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-008 | product-criticによる初回の商品性評価の実施 | 未着手 | 中 | 2026-09-13 | 2026-09-13 | LoTW・eQSL・Club Log等との比較マトリクスと優先度付きギャップ一覧を取得し、高優先度の項目についてトリアージする。次回セッションでqa-critic（TODO-001）と合わせて実施予定 | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |

## 保留

（なし）

## 完了

（なし）

## 中止

（なし）
