# ToDoリスト

運用ルールは[README.md](README.md)を参照。

## 進行中・未着手

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-002 | テストネット資金付きアカウントでのE2E実証 | 未着手 | 高 | 2026-09-12 | 2026-09-13 | 実際に資金を持つテストネットアカウントで作成→承認→参照までを一通り実行し、特に確定済みトランザクションからのQSLデータデコード経路（`extractQslData`）を実地検証する。2026-09-13にクライアント側署名（[TODO-003](#完了)）へ移行済みのため、検証対象は新しいCLIクライアント（`npm run client`）経由のフローになる | [プロジェクト管理文書 Phase 3](../docs/project-management/project-charter.md#4-マイルストーン想定) |
| TODO-004 | ハッシュロック期限切れ時の運用ルール策定 | 未着手 | 低 | 2026-09-12 | 2026-09-12 | 交信相手局が承認しないままハッシュロックが期限切れになった場合の、承認督促や再発行の運用手順を決める | [プロジェクト管理文書 リスクR3](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-006 | GitHubリポジトリの公開判断 | 未着手 | 低 | 2026-09-12 | 2026-09-13 | 現在は非公開（プライベート）で運用中。公開判断の目安（7章の公開基準、現在G1〜G7）に照らして、公開のタイミングを判断する | [プロジェクト管理文書 7章](../docs/project-management/project-charter.md#7-githubリポジトリの公開基準) |
| TODO-007 | `symbol-crypto-wasm-node`のライセンス確認 | 進行中 | 低 | 2026-09-12 | 2026-09-13 | `symbol-sdk`の直接依存だがpackage.json・LICENSEファイルともにライセンス表記がない。ソース（`symbol/symbol`リポジトリの`sdk/javascript/wasm`、Rustクレート）の`Cargo.toml`にも記載なし、リポジトリ自体にルート`LICENSE`も無いことを確認したうえで、upstreamに[symbol/symbol#2188](https://github.com/symbol/symbol/issues/2188)を起票済み。upstreamからの回答待ち | [プロジェクト管理文書 リスクR5](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-014 | TypeScript 7系への復帰 | 未着手 | 低 | 2026-09-13 | 2026-09-13 | ESLint/Prettier導入（TODO-013）にあたり`typescript-eslint`がTS7系に非対応だったため、`typescript`を`~6.0.3`に一時ダウングレードした。[typescript-eslint/typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)でTS7対応が入り次第、7系への復帰を検討する | [プロジェクト管理文書 決定ログ](../docs/project-management/project-charter.md#5-意思決定ログ) |
| TODO-015 | `POST /qsl`のリソース枯渇対策 | 未着手 | 中 | 2026-09-13 | 2026-09-13 | `security-critic`初回レビューでHigh指摘（R7）。サーバーが署名済みペイロードの中身を検証せず中継し、確認待ちで最大60秒ブロックするため、リソース枯渇の踏み台になりうる。レート制限の追加、サーバー側でのハッシュ・ペイロードの整合性検証、待機時間の見直しを検討する。テストネット限定の現フェーズでは実害が無いため優先度は中 | [プロジェクト管理文書 リスクR7](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-016 | CLIの手数料・ハッシュロック量への上限チェック追加 | 未着手 | 中 | 2026-09-13 | 2026-09-13 | `security-critic`初回レビューでHigh指摘（R8）。CLIが`GET /network/params`から受け取った手数料・ハッシュロック量を無検証で使用しており、サーバー乗っ取りや偽サーバー接続時に上限なく資金を消費しうる。CLI側で許容上限を設定し、超過時は確認を求めるか拒否するようにする。テストネットでは無害だがメインネット化前の必須対応候補 | [プロジェクト管理文書 リスクR8](../docs/project-management/project-charter.md#6-リスク課題一覧) |

## 保留

（なし）

## 完了

| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |
|---|---|---|---|---|---|---|---|
| TODO-001 | qa-criticサブエージェントの動作確認 | 完了 | 中 | 2026-09-12 | 2026-09-13 | `qa-critic`を独立サブエージェントとして初めて実際に起動し、commit d155742（product-critic追加）を対象にQAサイクルを一巡実施。Critical/High 0件（T1合格）、Medium 3件・Low 1件は即時修正。詳細は[品質保証プロセスのQA実施記録](../docs/project-management/quality-assurance.md#8-qa実施記録)参照 | [品質保証プロセス](../docs/project-management/quality-assurance.md) |
| TODO-008 | product-criticによる初回の商品性評価の実施 | 完了 | 中 | 2026-09-13 | 2026-09-13 | `product-critic`を初めて実際に起動し、LoTW・eQSL・Club Log・QRZ・HRDLog・紙ビューロー等との比較マトリクスと7件のギャップ（高3・中3・低1）を取得。高優先度ギャップのうち、GUI不在・秘密鍵送信は既存の[TODO-003](#完了)（当時は未着手）と重複するためTODOは追加せず、新規の2件（ADIFエクスポート/インポート）を[TODO-009](#完了)・[TODO-010](#完了)として登録（両方とも後日完了）。中・低優先度の4件（本人確認の仕組み欠如、テストネット限定・単一ノード依存、一覧検索/一括発行のスコープ外、視覚的カード見た目なし）は対応任意として[商品性評価プロセスの実施記録](../docs/project-management/competitiveness-review.md#8-実施記録)に記録のみ | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-003 | クライアント側署名方式への置き換え | 完了 | 高 | 2026-09-12 | 2026-09-13 | 秘密鍵をAPIリクエストボディで受け取らない設計に置き換えた。同一リポジトリ内の新規`client/`ディレクトリにCLIクライアントを実装し、トランザクションの構築・署名はすべてローカルで行い、symqsl APIサーバーは署名済みペイロードを中継（アナウンス・確定待ち・順序制御）するのみに変更（新規`GET /network/params`、`POST /qsl`・`POST /qsl/:hash/approve`のリクエスト形状変更）。旧`src/symbol/facade.ts`・`transactionBuilder.ts`は`client/`へ移動。関連する要求仕様書・外部設計書・内部設計書・アーキテクチャ設計書・プロジェクト管理文書（R1・G1）・CLAUDE.md・README・技術者向け文書・エンドユーザ向け文書を更新。資金付きテストネットアカウントでのフルE2E実証は[TODO-002](#進行中未着手)側で別途行う | [プロジェクト管理文書 リスクR1](../docs/project-management/project-charter.md#6-リスク課題一覧) |
| TODO-005 | Dockerfileの実ビルド・起動検証 | 完了 | 中 | 2026-09-12 | 2026-09-13 | ユーザーがローカル環境にDockerを導入。`docker build`（マルチステージビルド）・`docker run`で起動し、`GET /health`・`GET /network/params`（実際のテストネットノードから値を取得）・`POST /qsl`（バリデーションエラー応答）で疎通を確認。実行用ステージの`npm ci --omit=dev`が`symbol-sdk`を含まない69パッケージのみをインストールすることも確認（`client/`用に`devDependencies`化した変更と整合） | [アーキテクチャ設計書 4.2](../docs/architecture/architecture.md#42-コンテナ構成) |
| TODO-009 | ADIFエクスポート機能の追加（公式award制度への橋渡し） | 完了 | 高 | 2026-09-13 | 2026-09-13 | 新規`client/adif.ts`（純粋関数）で`QslCardData`→ADIFレコードの変換を実装し、`get`コマンドに`--format adif`を追加。承認済みカードのみエクスポート可（未承認はエラー）。サーバーAPIの変更は不要だった。要求仕様書にFR-5として追加 | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-010 | ADIFインポート機能の追加（既存ロギングソフトとの連携） | 完了 | 高 | 2026-09-13 | 2026-09-13 | `client/adif.ts`にADIFレコード→`QslCardData`の変換（`STATION_CALLSIGN`→`fromCallsign`、`CALL`→`toCallsign`、`MY_GRIDSQUARE`→`gridLocator`等）を実装し、`create`コマンドに`--adif-file`（＋任意の`--from-callsign`）を追加。ADIFファイルに複数レコードがある場合は一括発行との混同を避けるため明確なエラーで拒否。実装中、ADIFの`<EOR>`/`<EOH>`が`:LENGTH`を持たない裸のタグであることを見落として全レコードが0件になるバグをテストで検出・修正した。要求仕様書にFR-5として追加 | [商品性評価プロセス](../docs/project-management/competitiveness-review.md) |
| TODO-013 | コーディングスタイル方針の導入（ESLint/Prettier、`qa-critic`観点追加） | 完了 | 中 | 2026-09-13 | 2026-09-13 | 「言語で推奨されるスタイル・機能の効果的な使用」を品質方針として明文化。機械的強制としてESLint（`typescript-eslint`のrecommendedTypeChecked＋stylisticTypeChecked）・Prettierを導入（`npm run lint`/`format`）し、`qa-critic`にリンターでは拾えない観点（型システムの活用不足等）のレビュー角度を追加。導入時に検出された実際の指摘（`any`の不安全な代入、非nullish合体演算子未使用、Express エラーハンドラの未使用引数の扱い等）は全て修正済み。導入過程で`typescript-eslint`がTS7系に非対応と判明し、`typescript`を`~6.0.3`へ一時ダウングレード（[TODO-014](#進行中未着手)で復帰を追跡） | [内部設計書 §10](../docs/internal-design/internal-design.md#10-コーディングスタイル方針) |
| TODO-011 | security-criticサブエージェントの初回実施 | 完了 | 中 | 2026-09-13 | 2026-09-13 | `security-critic`を初めて実際に起動し、`client/`（鍵取り扱い・署名）・`src/routes/`（入力検証）・ハッシュロック設計・依存パッケージのサプライチェーンをレビュー。**Critical 1件**（アグリゲートが単一の埋め込み転送のみで構成され、相手局のコサインがSYMBOLプロトコル上構造的に必須でなかった。R6）を発見し即時修正・再レビューでResolved確認。High 2件（R7・R8）は[TODO-015](#進行中未着手)・[TODO-016](#進行中未着手)に登録。Medium/Lowは[セキュリティレビュープロセスの実施記録](../docs/project-management/security-review.md#8-実施記録)に記録のみ | [セキュリティレビュープロセス](../docs/project-management/security-review.md) |
| TODO-012 | sustainability-criticサブエージェントの初回実施 | 完了 | 中 | 2026-09-13 | 2026-09-13 | `sustainability-critic`を初めて実際に起動し、OSSガバナンス・CI・依存ライセンス・bus factorを監査。高優先度ギャップ3件（CI/CD不在・`CONTRIBUTING.md`等の不在・`SECURITY.md`不在）を[TODO-017](#完了)・[TODO-018](#完了)・[TODO-019](#完了)として登録。中・低優先度3件（バージョニング/CHANGELOG不在、ライセンス監査/文書間参照検証の未自動化）は[サステナビリティ評価プロセスの実施記録](../docs/project-management/sustainability-review.md#7-実施記録)に記録のみ | [サステナビリティ評価プロセス](../docs/project-management/sustainability-review.md) |
| TODO-017 | CI/CDパイプラインの導入 | 完了 | 高 | 2026-09-13 | 2026-09-13 | `sustainability-critic`初回監査でHigh指摘（最大レバレッジと評価）。新規`.github/workflows/ci.yml`を追加し、`main`へのpush・全PRで`npm ci`後にtypecheck・typecheck:client・lint・format:check・test・buildを自動実行する構成にした。同一コマンド列をローカルで通しで実行し、現在のリポジトリ状態で全ステップが成功することを確認済み（GitHub上での実際の実行結果は次回push/PR時に確認） | [サステナビリティ評価プロセス](../docs/project-management/sustainability-review.md) |
| TODO-018 | CONTRIBUTING.md・CODEOWNERSの整備 | 完了 | 高 | 2026-09-13 | 2026-09-13 | `sustainability-critic`初回監査でHigh指摘。新規`CONTRIBUTING.md`（開発環境構築、PR前チェックリスト、バグ報告とセキュリティ報告の使い分け）・`CODEOWNERS`（現時点は単一オーナーだが明示化）・`.github/ISSUE_TEMPLATE/`（bug report・feature request）・`.github/PULL_REQUEST_TEMPLATE.md`を追加。README.mdからも参照 | [サステナビリティ評価プロセス](../docs/project-management/sustainability-review.md) |
| TODO-019 | SECURITY.md（脆弱性報告窓口）の整備 | 完了 | 高 | 2026-09-13 | 2026-09-13 | `sustainability-critic`初回監査でHigh指摘。新規`SECURITY.md`を追加。個人メールアドレスは記載せず、GitHubの非公開脆弱性報告機能（Security → Advisories → Report a vulnerability）を案内する方針とした（ユーザーの判断）。リポジトリが実際に公開される際は、GitHub側でこの機能を有効化する必要がある | [サステナビリティ評価プロセス](../docs/project-management/sustainability-review.md) |

## 中止

（なし）
