# ToDoリスト

運用ルールは[README.md](README.md)を参照。

## 進行中・未着手

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-002 | テストネット資金付きアカウントでのE2E実証 | 未着手 | 高 | 2026-09-12 | 2026-09-13 | 実際に資金を持つテストネットアカウントで作成→承認→参照までを一通り実行し、特に確定済みトランザクションからのQSLデータデコード経路（`extractQslData`）を実地検証する。2026-09-13にクライアント側署名（[TODO-003](#完了)）へ移行済みのため、検証対象は新しいCLIクライアント（`npm run client`）経由のフローになる | [プロジェクト管理文書 Phase 3](../docs/project-management/project-charter.md#4-マイルストーン想定) |
| TODO-004 | ハッシュロック期限切れ時の運用ルール策定 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | 交信相手局が承認しないままハッシュロックが期限切れになった場合の、承認督促や再発行の運用手順を決める | [プロジェクト管理文書 リスクR3](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-006 | GitHubリポジトリの公開判断 | 未着手 | 低 | 2026-09-12 | 2026-09-13 | 現在は非公開（プライベート）で運用中。公開判断の目安（G1〜G5）に照らして、公開のタイミングを判断する | [プロジェクト管理文書 7章](../docs/project-management/project-charter.md#7-githubリポジトリの公開基準) |
| TODO-007 | `symbol-crypto-wasm-node`のライセンス確認 | 進行中 | 低 | 2026-09-12 | 2026-09-13 | `symbol-sdk`の直接依存だがpackage.json・LICENSEファイルともにライセンス表記がない。ソース（`symbol/symbol`リポジトリの`sdk/javascript/wasm`、Rustクレート）の`Cargo.toml`にも記載なし、リポジトリ自体にルート`LICENSE`も無いことを確認したうえで、upstreamに[symbol/symbol#2188](https://github.com/symbol/symbol/issues/2188)を起票済み。upstreamからの回答待ち | [プロジェクト管理文書 リスクR5](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-009 | ADIFエクスポート機能の追加（公式award制度への橋渡し） | 未着手 | 高 | 2026-09-13 | 2026-09-13 | 承認済みQSLカードをADIF形式でエクスポートできるようにし、利用者がLoTW/eQSL等の公式award制度へ手動申請できる導線を用意する。2026-09-13のproduct-critic商品性評価で、DXCC等との連携皆無が最大の高優先度ギャップと指摘されたことを受けての対応。**実装方針**: サーバーの`GET /qsl/:hash`は変更せず、CLIクライアント（`client/`）側に取得結果をADIF形式へ変換して出力するサブコマンドを追加する形で実現する（単なるフォーマット変換でブロックチェーン通信・状態管理を伴わないため、サーバーAPIを増やす必要はない） | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-010 | ADIFインポート機能の追加（既存ロギングソフトとの連携） | 未着手 | 高 | 2026-09-13 | 2026-09-13 | 既存ロギングソフトが出力するADIFファイルから`QslCardData`へのマッピング機能を追加し、手入力なしでQSLカードを作成できるようにする。2026-09-13のproduct-critic商品性評価で高優先度ギャップと指摘。**実装方針**: TODO-003（クライアント側署名への移行）以降、`QslCardData`はサーバーに一切送信されずCLIクライアント（`client/cli.ts`の`create`コマンド）内でのみ組み立てられるため、ADIF→`QslCardData`変換は必然的にクライアント側での実装になる（サーバー側に実装の余地はない） | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |

## 保留

（なし）

## 完了

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-001 | qa-criticサブエージェントの動作確認 | 完了 | 中 | 2026-09-12 | 2026-09-13 | `qa-critic`を独立サブエージェントとして初めて実際に起動し、commit d155742（product-critic追加）を対象にQAサイクルを一巡実施。Critical/High 0件（T1合格）、Medium 3件・Low 1件は即時修正。詳細は[品質保証プロセスのQA実施記録](../docs/project-management/quality-assurance.md#8-qa実施記録)参照 | [品質保証プロセス](../docs/project-management/quality-assurance.md) |
| TODO-008 | product-criticによる初回の商品性評価の実施 | 完了 | 中 | 2026-09-13 | 2026-09-13 | `product-critic`を初めて実際に起動し、LoTW・eQSL・Club Log・QRZ・HRDLog・紙ビューロー等との比較マトリクスと7件のギャップ（高3・中3・低1）を取得。高優先度ギャップのうち、GUI不在・秘密鍵送信は既存の[TODO-003](#完了)（当時は未着手）と重複するためTODOは追加せず、新規の2件（ADIFエクスポート/インポート）を[TODO-009](#進行中未着手)・[TODO-010](#進行中未着手)として登録。中・低優先度の4件（本人確認の仕組み欠如、テストネット限定・単一ノード依存、一覧検索/一括発行のスコープ外、視覚的カード見た目なし）は対応任意として[商品性評価プロセスの実施記録](../docs/project-management/competitiveness-review.md#8-実施記録)に記録のみ | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-003 | クライアント側署名方式への置き換え | 完了 | 高 | 2026-09-12 | 2026-09-13 | 秘密鍵をAPIリクエストボディで受け取らない設計に置き換えた。同一リポジトリ内の新規`client/`ディレクトリにCLIクライアントを実装し、トランザクションの構築・署名はすべてローカルで行い、symqsl APIサーバーは署名済みペイロードを中継（アナウンス・確定待ち・順序制御）するのみに変更（新規`GET /network/params`、`POST /qsl`・`POST /qsl/:hash/approve`のリクエスト形状変更）。旧`src/symbol/facade.ts`・`transactionBuilder.ts`は`client/`へ移動。関連する要求仕様書・外部設計書・内部設計書・アーキテクチャ設計書・プロジェクト管理文書（R1・G1）・CLAUDE.md・README・技術者向け文書・エンドユーザ向け文書を更新。資金付きテストネットアカウントでのフルE2E実証は[TODO-002](#進行中未着手)側で別途行う | [プロジェクト管理文書 リスクR1](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-005 | Dockerfileの実ビルド・起動検証 | 完了 | 中 | 2026-09-12 | 2026-09-13 | ユーザーがローカル環境にDockerを導入。`docker build`（マルチステージビルド）・`docker run`で起動し、`GET /health`・`GET /network/params`（実際のテストネットノードから値を取得）・`POST /qsl`（バリデーションエラー応答）で疎通を確認。実行用ステージの`npm ci --omit=dev`が`symbol-sdk`を含まない69パッケージのみをインストールすることも確認（`client/`用に`devDependencies`化した変更と整合） | [アーキテクチャ設計書 4.2](../docs/architecture/architecture.md#42-コンテナ構成) |

## 中止

（なし）
