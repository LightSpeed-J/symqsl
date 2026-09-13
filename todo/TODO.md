# ToDoリスト

運用ルールは[README.md](README.md)を参照。

## 進行中・未着手

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-002 | テストネット資金付きアカウントでのE2E実証 | 未着手 | 高 | 2026-09-12 | 2026-09-12 | 実際に資金を持つテストネットアカウントで作成→承認→参照までを一通り実行し、特に確定済みトランザクションからのQSLデータデコード経路（`extractQslData`）を実地検証する | [プロジェクト管理文書 Phase 3](../docs/project-management/project-charter.md#4-マイルストーン想定) |
| TODO-003 | クライアント側署名方式への置き換え | 未着手 | 高 | 2026-09-12 | 2026-09-13 | 秘密鍵をAPIリクエストボディで受け取らない設計に置き換える。本番運用（メインネット・実資金）の前提条件。2026-09-13のproduct-critic商品性評価でも、GUI不在と合わせて既存局が採用しない主要因として高優先度ギャップに指摘された | [プロジェクト管理文書 リスクR1](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-004 | ハッシュロック期限切れ時の運用ルール策定 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | 交信相手局が承認しないままハッシュロックが期限切れになった場合の、承認督促や再発行の運用手順を決める | [プロジェクト管理文書 リスクR3](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-005 | Dockerfileの実ビルド・起動検証 | 未着手 | 中 | 2026-09-12 | 2026-09-12 | 開発環境にDockerが未導入のため、`Dockerfile`のビルド・起動はこれまで未検証。実際のDocker環境で疎通確認を行う | [アーキテクチャ設計書 4.2](../docs/architecture/architecture.md#42-コンテナ構成) |
| TODO-006 | GitHubリポジトリの公開判断 | 未着手 | 低 | 2026-09-12 | 2026-09-13 | 現在は非公開（プライベート）で運用中。公開判断の目安（G1〜G5）に照らして、公開のタイミングを判断する | [プロジェクト管理文書 7章](../docs/project-management/project-charter.md#7-githubリポジトリの公開基準) |
| TODO-007 | `symbol-crypto-wasm-node`のライセンス確認 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | `symbol-sdk`の直接依存だがpackage.json・LICENSEファイルともにライセンス表記がない。upstream（symbol/symbol）への確認、または代替手段の要否を検討する | [プロジェクト管理文書 リスクR5](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-009 | ADIFエクスポート機能の追加（公式award制度への橋渡し） | 未着手 | 高 | 2026-09-13 | 2026-09-13 | 承認済みQSLカードをADIF形式でエクスポートできるようにし、利用者がLoTW/eQSL等の公式award制度へ手動申請できる導線を用意する。2026-09-13のproduct-critic商品性評価で、DXCC等との連携皆無が最大の高優先度ギャップと指摘されたことを受けての対応 | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-010 | ADIFインポート機能の追加（既存ロギングソフトとの連携） | 未着手 | 高 | 2026-09-13 | 2026-09-13 | 既存ロギングソフトが出力するADIFファイルから`QslCardData`へのマッピング機能を追加し、手入力なしでQSLカードを作成できるようにする。2026-09-13のproduct-critic商品性評価で高優先度ギャップと指摘 | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |

## 保留

（なし）

## 完了

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-001 | qa-criticサブエージェントの動作確認 | 完了 | 中 | 2026-09-12 | 2026-09-13 | `qa-critic`を独立サブエージェントとして初めて実際に起動し、commit d155742（product-critic追加）を対象にQAサイクルを一巡実施。Critical/High 0件（T1合格）、Medium 3件・Low 1件は即時修正。詳細は[品質保証プロセスのQA実施記録](../docs/project-management/quality-assurance.md#8-qa実施記録)参照 | [品質保証プロセス](../docs/project-management/quality-assurance.md) |
| TODO-008 | product-criticによる初回の商品性評価の実施 | 完了 | 中 | 2026-09-13 | 2026-09-13 | `product-critic`を初めて実際に起動し、LoTW・eQSL・Club Log・QRZ・HRDLog・紙ビューロー等との比較マトリクスと7件のギャップ（高3・中3・低1）を取得。高優先度ギャップのうち、GUI不在・秘密鍵送信は既存の[TODO-003](#完了)（未着手のまま）と重複するためTODOは追加せず、新規の2件（ADIFエクスポート/インポート）を[TODO-009](#進行中未着手)・[TODO-010](#進行中未着手)として登録。中・低優先度の4件（本人確認の仕組み欠如、テストネット限定・単一ノード依存、一覧検索/一括発行のスコープ外、視覚的カード見た目なし）は対応任意として[商品性評価プロセスの実施記録](../docs/project-management/competitiveness-review.md#8-実施記録)に記録のみ | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |

## 中止

（なし）
