# 品質保証プロセス

| 項目 | 内容 |
|---|---|
| 文書種別 | プロジェクト管理文書（品質保証プロセス） |
| バージョン | 0.80.0 |
| 最終更新日 | 2026-12-26 |
| 対象システム | symqsl |

## 1. 目的

このプロジェクトのコードおよびプロジェクト文書の品質を、単独のエージェントの自己判断だけに頼らず、独立した批評者との対話を通じて継続的に高める。メインエージェントが自分の書いたものを自分だけで「良し」と判断してしまう構造的な甘さを避けることが狙い。

## 2. 登場人物

| 役割 | 実体 | 責務 |
|---|---|---|
| メインエージェント | このプロジェクトの作業を行うClaude Codeエージェント（通常の対話セッション） | 実装・文書作成、批評のトリアージ（採否判断）、修正の実施 |
| QAクリティック | サブエージェント `qa-critic`（`.claude/agents/qa-critic.md`） | コード・プロジェクト文書を独立した立場で批判的にレビューし、指摘を返す。ファイルの編集は行わない（読み取り専用） |
| ユーザー | プロジェクトオーナー | 終了条件に達しても解消しない指摘・意見の相違について最終判断を行う |

QAクリティックは**必ず「fork」ではなく独立したサブエージェントとして起動する**。メインエージェントの文脈やこれまでの判断をそのまま引き継ぐと、批評が甘くなり独立性が失われるため。

## 3. 対象範囲

- ソースコードの変更（`src/`・`client/`・`web/`・`scripts/`、およびCIの設定`.github/`）
- `docs/` 以下のプロジェクト文書の変更・新規作成と、利用者・開発者向けの文書（README、`CONTRIBUTING.md`、`SECURITY.md`、`packaging/cli/README.md`、`CLAUDE.md`）の変更
- 上記両者間の整合性（例: 外部設計書に書かれたAPI仕様と実際のコードの挙動が一致しているか）
- パッケージの設定情報と版（2026-11-29追加）: ルートの`package.json`と`packaging/cli/package.json`で、`version`・`engines`・`license`が同じ値であり、`description`が互いに矛盾せず（サーバーとCLIで書き分けている）、`author`・`repository`が正しいか（`repository`は公開するCLIのパッケージだけが持つ。ルートは`private`で、`author`だけを持つ）。これらが文書の記述（Node.jsの最低版、MVP・0.xといった成熟度、ライセンス）と一致しているか。`CHANGELOG.md`に現在の版の記載があり、実装済み・未実装の記述が実際と合っているか。利用者に見える変更（コマンド・オプション・APIの変更、既定値の変更）で`CHANGELOG.md`が更新されているか
- 文書・ヘルプ・エラーメッセージが読み手に求める操作（コマンド、オプション、メニューの場所、「版を書いてください」等）が、実在し、今実行できるか（2026-11-29追加）

## 4. 重大度分類

| 重大度 | 定義 |
|---|---|
| Critical | 正当性・セキュリティを破壊する、または明示的な要求に真っ向から反する。実害・実際の失敗につながる |
| High | 現実的な条件下で発生しうる本物のバグ、または読者を誤導する文書とコードの不整合 |
| Medium | 実害は限定的だが本物の問題（分かりにくい記述、軽微な考慮漏れ、本質的でない文書とコードのズレ） |
| Low | スタイル・言い回し・体裁など、機能や理解に影響しない指摘 |

## 5. QAサイクルの流れ

```mermaid
flowchart TD
    A[メインエージェントが作業を完了] --> B["QAクリティックを起動\n(fresh agent、対象範囲を明示)"]
    B --> C{Critical/High\nの指摘があるか}
    C -->|なし| D[PASS: QAログに記録して完了]
    C -->|あり| E[メインエージェントが指摘をトリアージ]
    E --> F{指摘は妥当か}
    F -->|妥当| G[修正を実施]
    F -->|反論あり| H[反論を添えて次ラウンドへ]
    G --> I[QAクリティックを再起動\n前回の指摘一覧を渡す]
    H --> I
    I --> J{終了条件に該当するか\nT2/T3/T4}
    J -->|該当する| K[ループを打ち切りユーザーへエスカレーション]
    J -->|該当しない| C
```

トリアージで指摘への対応をリポジトリの公開やnpmへの公開の後に回すときは、メインエージェントは、後に回す指摘の一覧とその理由をユーザーに示し、判断を求める（自分の判断だけで後に回さない。どのレビューの指摘にも当てはまる。2026-11-29追加。[決定ログ](project-charter.md#5-意思決定ログ)）。

## 6. 終了条件

QAサイクルは以下のいずれかに該当した時点で終了する。エージェントが「もう十分良さそうだ」と主観的に判断してループを続ける／打ち切ることは認めない。

| ID | 条件 | 動作 |
|---|---|---|
| T1 | QAクリティックがCritical/High指摘0件（Confirmed）でレポートを返す | **合格**。8節のQA実施記録に結果を記録し、Medium/Low指摘があれば同表の「未解消・エスカレーション」列に転記のうえ作業完了とする |
| T2 | ラウンド数が3回に達しても T1 に至らない | ループを打ち切る。残っているCritical/High指摘と、これまでの試行内容をユーザーに提示し、判断を仰ぐ |
| T3 | 同一の指摘（対象ファイル・内容が同じもの）が、修正を試みたにもかかわらず2ラウンド連続でCritical/Highとして再指摘される | 停滞とみなし、ラウンド上限（T2）を待たずに直ちにループを打ち切りユーザーにエスカレーションする |
| T4 | メインエージェントが指摘を反論（誤検知と主張）し、次ラウンドでQAクリティックがその反論を検討してもなお同じ指摘を維持した | その指摘についてはループを打ち切り、「意見の相違・要人間判断」としてユーザーに提示する。他に指摘が残っていれば、それらについてはループを継続してよい |

T2〜T4のいずれで打ち切った場合も、メインエージェントは**自己判断で「問題ない」と結論づけて作業完了を宣言してはならない**。必ずユーザーに状況を提示し、続行・保留・別方針の指示を仰ぐこと。

**記録のタイミングに関する原則**: 8節のQA実施記録（および本ループを再利用する[セキュリティレビュープロセス](security-review.md)の実施記録）には、**実際にQAクリティック（または`security-critic`）のレポートを受け取った後の内容のみ**を記録する。「次のラウンドではResolvedになるはずだ」という見込みを先回りして記録してはならない。独立したレビューが批評の甘さを避けるための仕組みである以上、その結論を記録する主体（メインエージェント）が結論を予測して先に書いてしまっては、独立性が形骸化する（2026-09-13、`security-critic`ラウンド2で実際に指摘された）。

## 7. いつ実施するか

作業のまとまりを完了したら、何を変えたかで次の区分を決め、その区分のレビューを行う（2026-12-06、[TODO-084](../../todo/TODO.md)。[決定ログ](project-charter.md#5-意思決定ログ)）。区分は変更の量ではなく、何を変えるかで決める。プロジェクトは文書を正として管理するため、規範の文書は1行の変更でも区分Dとする。

| 区分 | 対象 | レビュー |
|---|---|---|
| A. 記録だけの変更 | `todo/TODO.md`・`todo/archive/`の行、レビューの実施記録の表への記録（それ以外のファイルの誤字は区分B） | 無し（`npm run verify`が通れば十分） |
| B. 意味を変えない文書の変更 | 誤字・書式・リンクの修正、原文に忠実な日英の同期（規範の文書でも、意味を変えないものはここ） | QAクリティックを1回。範囲は差分だけ |
| C. 説明の文書の中身の変更 | 技術ガイド・利用者ガイド・内部設計・READMEなどで、既に決まったことや今の動作の説明を直したり加えたりするもの。製品のコードのうち、テストのファイル・コメント・表示の文言だけの変更（承認のときに見せる内容と警告の文、および[セキュリティレビュー](security-review.md)§4の範囲のファイルとそれを固定するテストを除く） | QAクリティックを1回。範囲は差分、コードとの整合、その文書を参照している文書まで |
| D. 規範の文書の中身の変更（規模によらない） | 要件・アーキテクチャ・外部設計（API仕様）、[プロジェクト管理文書](project-charter.md)の決定とリスク、各プロセスの文書（本書・[セキュリティレビュー](security-review.md)・この区分そのものを含む）、`CLAUDE.md`の規則、`.claude/agents/`（クリティックの観点と重大度、エージェントの権限）・`.claude/skills/`・`.claude/settings.json`（許可と拒否のリスト）、`SECURITY.md`・`CODEOWNERS`・`.github/`のテンプレート・`todo/README.md`。意味が変わるなら1行でもここ | QAサイクルを§6の終了条件まで。[セキュリティレビュー](security-review.md)§4の範囲（鍵・署名・ハッシュロックの資金・ネットワーク越しの入力の検証・依存・生成AIに向けた面）か、レビューの実施条件・クリティックの観点と重大度・エージェントの権限・許可と拒否のリストに関わる記述なら、セキュリティレビューも終了条件まで |
| E. 開発用の道具の変更 | `scripts/`、`.github/workflows/ci.yml`、gitのフック、`package.json`の`scripts`、`tsconfig`・Prettier・ESLintの設定。いずれも、区分Fの公開の経路と安全のための禁止の規則に当たるものを除く | QAクリティックを1回。`ci.yml`・gitのフックに関わるなら`security-critic`も1回 |
| F. 製品のコード、鍵・署名・公開・依存の変更 | `src/`・`client/`・`web/`の区分C以外の変更、承認のときに見せる内容と警告の文、公開と配布（`.github/workflows/release-cli.yml`、公開のジョブが実行するか読み込むもの〔`scripts/build-cli-package.mjs`・`scripts/changelog.mjs`・`build:cli`の`package.json`の`scripts`・`client/tsconfig.build.json`等〕、配布物の中身を変えるもの、`packaging/`・同梱物の一覧とライセンス・`Dockerfile`）、`.gitignore`・`.dockerignore`、ESLintの安全のための禁止の規則（`eslint.config.js`の`no-restricted-imports`等）、依存の追加と更新、設定の既定値（`.env.example`・`src/config.ts`）。どの区分にも当たらないファイル | QAサイクルを§6の終了条件まで。[セキュリティレビュー](security-review.md)§7に当たれば、それも終了条件まで |

「1回」の区分でも、Critical/Highの指摘が出たら§6に従って直し、終了条件まで再確認する。区分B・C・Eが区分D・Fと違うのは、確かめる範囲を絞ることである。

共通の決まり:

- 意味が変わるかどうか迷うときは、変わるものとして扱う。説明の文書でも、新しい決定や約束を書き込むなら区分Dとする。英訳は原文と同じ区分とし、確かめるのは原文に忠実かどうかである。
- 複数の区分にまたがる変更は、重いほうの区分に合わせる。
- クリティックへの依頼では、完了の条件を明示し、報告を40〜60行までに収めるよう求める。
- 2回目以降のラウンドでは、前回の指摘が解消したかと、新しい問題だけを確かめる。
- T1で合格した後にLowの指摘だけを直したときは、確認のためにもう1回は回さない（[セキュリティレビュー](security-review.md)§4の範囲のファイルの修正を除く）。
- [セキュリティレビュー](security-review.md)§7の変更の項目に当たる変更は、どの区分でも、セキュリティレビューを終了条件まで行う。
- ユーザーから明示的にQAサイクルの実施を求められた場合は、区分によらず実施する。
- メインエージェントの作業の外でリポジトリに入った変更（メンテナーがGitHub上で行った編集やマージ、DependabotのPR）も、この表で区分を決め、手元に取り込む前に、その差分でその区分のレビューを行う。手順（確かめ方、上流の文章を読まないこと、取り込み方、DependabotのPRとCritical/Highの勧告の例外）は[セキュリティレビュー](security-review.md)§7.1に従う（2026-12-19、[TODO-095](../../todo/TODO.md)）。
- 依存の更新のうち、ロックファイルだけを変えるもの（`package.json`を変えない更新。DependabotのPRの多く）は、区分Fでも、[セキュリティレビュー](security-review.md)§7の依存の項目の`security-critic`のレビューだけでよく、QAクリティックは要らない（2026-12-19、ユーザー判断）。

## 8. QA実施記録

記録は`npm run review:log -- qa "<対象範囲>" <ラウンド数> "<結果>" "<Critical/High>" "<未解消>" "<変更履歴の要約>"`で加える（[セキュリティレビュー](security-review.md)の記録は`-- security`。同じコミットで版を2回上げない）。版と変更履歴の規則は[プロジェクト文書の位置づけ](../README.md#位置づけ)を参照。

| 日付 | 対象範囲 | ラウンド数 | 結果 | Critical/High（発見→解消） | 未解消・エスカレーション |
|---|---|---|---|---|---|
| 2026-09-12 | プロジェクト全体（`src/`全体、プロジェクト文書7種、`todo/`、ルート設定ファイル） | 1（再レビュー未実施） | 発見された指摘は全て修正・自己検証済み。ただし独立クリティックによる修正後の再確認（ラウンド2）は未実施 | 4件→4件（Critical 1件: 非推奨のアグリゲートトランザクションバージョン使用／High 3件: ライセンス調査結果の誇張、キャッシュ実装と文書の不一致、リクエスト未検証による誤ったHTTPステータス）。Medium 2件・Low 4件も含め全10件を修正済み | なし。ただし`qa-critic`本体はこのセッションでは未起動（`.claude/agents/qa-critic.md`をgeneral-purposeエージェントに読み込ませる代替手段で実施）のため、[TODO-001](../../todo/TODO.md)は引き続きオープン |
| 2026-09-13 | ラウンド1指摘の修正後の再確認＋同一範囲の再レビュー | 2 | Critical 0件・High 2件（ラウンド1修正が不完全だったもの: リクエストボディが不正なJSON／未指定の場合にまだ502が漏れていた、内部設計書に旧バージョンの記述が残っていた）とMedium 2件・Low 1件を発見。全て修正・自己検証済み | 0件→0件（新規発見分含め全5件を即時修正） | なし。T1（Critical/High 0件）に到達したため合格。`qa-critic`本体はまだ未起動のまま（TODO-001継続） |
| 2026-09-13 | commit d155742（`product-critic`サブエージェント・商品性評価プロセス文書一式の追加: `.claude/agents/product-critic.md`、`docs/project-management/competitiveness-review.md`、`project-charter.md`のG5追加、`docs/README.md`、`CLAUDE.md`、`todo/TODO.md`） | 1 | `qa-critic`本体を初めて実際に起動して実施（TODO-001）。Critical 0件・High 0件。Medium 3件（`product-critic.md`にfork起動禁止の明記がない／読み込み対象文書に`architecture.md`が抜けており導入コスト評価に必要な情報が欠落／`CLAUDE.md`の要約がトリアージの優先度別振り分け規則を落としていた）とLow 1件（比較マトリクスのテンプレートで競合列が不足）を発見 | 0件→0件（Medium/Low 4件は全て即時修正） | なし。T1（Critical/High 0件）に到達したため合格、再レビューは実施せず。**`qa-critic`のfresh agentとしての実起動を確認できた**ためTODO-001は完了とする |
| 2026-09-13 | クライアント側署名への移行（TODO-003）: `client/`新設、`src/qsl/qslService.ts`・`src/routes/qsl.ts`・`src/routes/validation.ts`・`src/app.ts`の変更、`docs/requirements/`・`docs/external-design/`・`docs/architecture/`・`docs/internal-design/`・`project-charter.md`・`CLAUDE.md`・`README.md`・`docs/technical-guide/`・`docs/user-guide/`・`todo/TODO.md`の更新 | 2 | ラウンド1: Critical 0件・High 2件（`client/keyInput.ts`のマスク入力プロンプトがラベル文字列自体を表示していなかった／外部設計書の節番号繰り下げに伴う`§3.2`参照の追従漏れ）とMedium 1件（`symbol-sdk`がサーバー用途では不要になったのに`dependencies`に残っていた）・Low 1件（ハッシュロック量が非整数だと`BigInt`変換でクラッシュしうる）を発見、全て即時修正・自己検証。ラウンド2（再レビュー）: 上記4件は全てResolvedと確認。新規Low 1件（`cli.ts`の引数パーサーが値なしフラグで`undefined`を許してしまう）を発見、即時修正 | 2件→0件（ラウンド1で発見したHigh 2件を即時修正し、ラウンド2で解消を確認） | なし。T1（Critical/High 0件）に到達したため合格。TODO-003は完了 |
| 2026-09-13 | ADIFインポート/エクスポート機能（TODO-009, TODO-010）: 新規`client/adif.ts`・`client/adif.test.ts`、`client/cli.ts`の変更、`docs/requirements/`・`docs/internal-design/`・`CLAUDE.md`・`README.md`・`docs/user-guide/`・`todo/TODO.md`の更新 | 2 | ラウンド1: Critical 0件・High 1件（ADIFの`LENGTH`をJS文字列の文字数として扱っており、日本語等マルチバイト文字を含む`COMMENT`等でサイレントにデータが破損・消失しうる。以前作り込んだ「`<EOR>`/`<EOH>`の裸タグ見落とし」バグと同種の失敗モード）とMedium 1件（同シナリオのテスト不足）・Low 1件（エンドユーザ向け文書にADIF機能の言及がない）を発見。`LENGTH`をバイト数として正しく扱うようパーサー・エンコーダともにバイト列ベースに書き直し（境界超過は明確なエラーに）、日本語コメントのラウンドトリップテストを追加、エンドユーザ向け文書に1文追記。ラウンド2（再レビュー）: 上記3件は全てResolvedと確認 | 1件→0件（ラウンド1で発見したHigh 1件を即時修正し、ラウンド2で解消を確認） | なし。T1（Critical/High 0件）に到達したため合格。TODO-009・TODO-010は完了 |
| 2026-09-13 | ディレクター体制の4名拡張（`security-critic`・`sustainability-critic`の新設、`qa-critic`・`product-critic`の観点追加）: `.claude/agents/`4ファイル、`docs/project-management/`の新規2文書＋既存3文書、`CLAUDE.md`・`docs/README.md`・`todo/TODO.md`の更新 | 2 | ラウンド1: Critical 0件・High 1件（`todo/TODO.md`のTODO-006が新設のG6・G7に追従せず「G1〜G5」のまま残っていた。以前作り込んだ「節番号・参照の追従漏れ」と同種の失敗モード）を発見、即時修正。ラウンド2（再レビュー）: 上記1件はResolvedと確認、他に新規指摘なし | 1件→0件（ラウンド1で発見したHigh 1件を即時修正し、ラウンド2で解消を確認） | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-09-13 | コーディングスタイル方針の導入（TODO-013）: `qa-critic`への観点追加、新規`eslint.config.js`・`tsconfig.eslint.json`・`.prettierrc.json`・`.prettierignore`、`client/`・`src/`の実指摘修正（6ファイル）、`typescript`を`~6.0.3`へダウングレード、`docs/internal-design/`（新規§10）・`project-charter.md`・`CLAUDE.md`・`README.md`・`todo/TODO.md`の更新 | 1（再レビュー未実施） | Critical 0件・High 0件。Medium 1件（`eslint.config.js`のコメントが、テストファイルを除外しているのは実際にはルートの`tsconfig.json`のみ（`client/tsconfig.json`は既に自身のテストファイルを含んでいた）にもかかわらず「ビルド用tsconfigが（複数形で）除外している」と誇張していた）を発見、即時修正 | 1件→1件（Medium 1件はT1合格に影響しないため修正のみで再レビューは実施せず） | なし。T1（Critical/High 0件）に到達したため合格。TODO-013は完了 |
| 2026-09-17 | サーバー・クライアント間認証方式（設計決定・未実装）のドキュメント反映: `docs/architecture/architecture.md`（v0.4.0）・`docs/external-design/external-design.md`（v0.3.0）・`docs/requirements/requirements.md`（v0.4.0）の新規記述。コード変更は無し | 1（再レビュー未実施） | Critical 0件・High 0件。Medium 4件（アカウントレジストリのスキーマ・登録フローが未確定のままTODO化されていなかった／`docs/technical-guide/`の記述が「設計検討が完了するまで」のままで設計決定済みの実態と乖離／外部設計書が「観測フェーズ」を無定義・無リンクで使用／`project-charter.md`決定ログの「反映予定」が本ラウンドの反映完了により陳腐化）とLow 3件（「本システムは状態を保持しない」という中核主張への時制の明記漏れ／課金の記載がexternal-design.mdに欠落／署名対象コンポーネントが`@authority`を含まずデプロイ間の転用可能性がある点の明記漏れ）を発見。Medium 4件・Low 3件全て即時修正（TODO-026新規登録、`docs/technical-guide/`更新、外部設計書へのアーキテクチャ設計書7.2節への参照追加、`project-charter.md`決定ログの反映済み化と課金記載の統一、時制修正、`@authority`非対応の既知の限界を明記） | 0件→0件（Medium/Low 7件は全て即時修正、再レビューは実施せず） | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-09-22 | サーバー・クライアント間認証（RFC 9421サブセット）とアカウントレジストリの実装（TODO-028）: `src/http/`・`src/auth/`新設、`src/routes/accounts.ts`・`src/routes/httpErrors.ts`新設、`src/routes/qsl.ts`・`src/app.ts`・`src/config.ts`・`src/routes/validation.ts`の変更、`client/httpSignature.ts`新設、`client/apiClient.ts`・`client/cli.ts`・`client/tsconfig.json`の変更、および`docs/architecture/`・`docs/external-design/`・`docs/internal-design/`・`docs/requirements/`・`docs/technical-guide/`・`CLAUDE.md`・`CONTRIBUTING.md`・`README.md`・`.env.example`・`Dockerfile`・`.gitignore`の更新（別途`security-critic`による2ラウンドのレビューも実施済み、[セキュリティレビュープロセスの実施記録](security-review.md#8-実施記録)参照） | 2 | ラウンド1: Critical 0件。High 2件（`CLAUDE.md`「Server-client authentication」節が、`security-critic`ラウンド1で是正済みの検証順序（nonce記録は署名検証の後）と矛盾する誤った順序を記載していた／`todo/TODO.md`のTODO-028行が「未着手」のまま更新されておらず、見出しの節番号変更（「設計決定・未実装」の削除）により参照アンカーも死んでいた）とMedium 1件（`/qsl`と`/accounts`のレート制限インスタンス分離という既存の修正済み事項に対し、`createApp()`の実配線を通した回帰テストが無かった）・Low 2件（`NonceCache.checkAndRecord`が実運用経路では未使用のデッドコードなのにその旨の明記が無い／Dockerfileへの`VOLUME`宣言追加後、architecture.mdのDocker動作確認済み表記が更新されていなかった）を発見。全5件を即時修正（`CLAUDE.md`の順序記述訂正、`todo/TODO.md`のTODO-028を完了へ移動しアンカー修正、`src/app.test.ts`に実配線の回帰テスト追加、`nonceCache.ts`のドキュメントコメント拡充、architecture.mdの検証範囲を限定する一文追加）。ラウンド2（再レビュー）: 上記5件は全てResolvedと確認。新規Low 1件（本テーブルに本ラウンドのログ行が無い）を発見、本行の追加で即時対応 | 2件→0件（ラウンド1で発見したHigh 2件を即時修正し、ラウンド2で解消を確認） | なし。T1（Critical/High 0件）に到達したため合格。TODO-028は完了 |
| 2026-09-22 | DXペディション向け任意項目（`frequencyMhz`・`dxccEntity`・`cqZone`・`ituZone`）を`QslCardData`に追加: `src/qsl/types.ts`・`client/adif.ts`の変更、`client/adif.test.ts`・`src/qsl/message.test.ts`のテスト追加、`docs/external-design/`・`docs/internal-design/`・`docs/requirements/`の更新 | 2 | ラウンド1: **Critical 1件**（`dxccEntity`・`cqZone`・`ituZone`のADIF対応が、自局側であるべきところADIFの接頭辞無し`DXCC`・`CQZ`・`ITUZ`（`CALL`と対になる**相手局側**の項目）を読み書きしており、`gridLocator`が正しく`MY_GRIDSQUARE`を使っているのと矛盾していた。実際のDXペディション局が自局のADIFログをエクスポートした場合、相手局のDXCCエンティティ・ゾーンが自局のものとして記録されてしまう、この機能の主目的そのものを損なう不具合）を発見。`MY_DXCC`・`MY_CQ_ZONE`・`MY_ITU_ZONE`（自局側）を使うよう即時修正し、テストフィクスチャ・関連文書（`src/qsl/types.ts`・外部設計書・内部設計書）を訂正。ラウンド2（再レビュー）: 読み書き双方の対称性、テストが実際に`MY_`接頭辞付きタグを検証していること、文書・コメントに接頭辞無しの誤用が残っていないことを確認し、Resolvedと判定。新規指摘なし | 1件→0件（ラウンド1で発見したCritical 1件を即時修正し、ラウンド2で解消を確認） | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-10-08 | `POST /qsl`のリソース枯渇対策（R7・TODO-015）とCLIの支出上限チェック（R8・TODO-016）のコード・テストと、関連文書（外部設計書・内部設計書・アーキテクチャ設計書・プロジェクト管理文書・技術者向け文書・エンドユーザ向け文書・README・CLAUDE.md・`todo/`）。コミット2dea83f→480a2c6→66e57cd | 3 | ラウンド1: Medium 4件・Low 3件。ラウンド2: Medium 4件・Low 3件。ラウンド3: Medium 1件・Low 4件、Critical/High 0件でT1合格 | 0件（全ラウンドを通じてCritical/Highの指摘なし） | 無し。ラウンド3のMedium 1件（不正な申請でもノードに読み取りの問い合わせが発生するのに、文書が「何も送らない」としていた）とLow 2件（手数料の目安の数値、記述の不足）は文書を修正。残るLow（`HASH_LOCK_AMOUNT_XYM`の未検証、テストの固定待ち時間）は[TODO-035](../../todo/TODO.md)に登録 |
| 2026-10-09 | 承認前の内容確認（R9・TODO-032）のコード・テストと、関連文書（要求仕様書・アーキテクチャ設計書・外部設計書・内部設計書・プロジェクト管理文書・技術者向け文書・エンドユーザ向け文書・README・CLAUDE.md・`todo/`）。コミット14aa8cf→ae9a3c4→b21b66d | 3 | ラウンド1: Medium 3件・Low 6件。ラウンド2: High 1件・Medium 3件・Low 2件。ラウンド3: Medium 1件・Low 3件、Critical/High 0件でT1合格 | High 1件発見→解消（ラウンド1の修正で承認側の検証だけを厳しくしたため、作成できても誰も承認できないカードが生まれ、ハッシュロックが没収される問題。`create`でも同じ規則を事前に検証するよう修正） | 無し。ラウンド3の指摘（外部設計書3.4節の正規形の記述漏れ、待機時間の記載、内部設計書の重複記述、エンドユーザ向け文書の文言）は文書を修正 |
| 2026-10-09 | 承認期限の延長と自分宛ての承認待ち一覧（TODO-040）のコード・テストと、関連文書（要求仕様書・アーキテクチャ設計書・外部設計書・内部設計書・技術者向け文書・エンドユーザ向け文書・README・CLAUDE.md・`.env.example`・`todo/`）。コミット4accd40→3164b2a→f286eb6 | 3 | ラウンド1: Medium 6件・Low 5件。ラウンド2: High 1件・Medium 3件・Low 4件。ラウンド3: Medium 1件・Low 1件、Critical/High 0件でT1合格 | High 1件発見→解消（ラウンド1の修正でサーバー側にも1時間の余裕を設けたため、クライアントの1時間の余裕と打ち消し合い、端末の時計がわずかに進んでいるだけで既定の設定の`create`が常に拒否された。サーバー側の余裕を10分に縮め、時計のずれ±30分で受け付けることのテストを追加） | 無し。ラウンド3のMedium（`security-critic`と同じ指摘）は[TODO-043](../../todo/TODO.md)に登録し、外部設計書3.9節に現状の制約として記載。Low（4章の429の表）は文書を修正 |
| 2026-10-09 | 英語のドキュメント（TODO-042）: `README.md`（英語版に変更、日本語版は`README.ja.md`）、外部設計書の英訳`docs/external-design/external-design.en.md`、`docs/README.md`・CLAUDE.mdの言語の方針。コミット250392d | 1 | Medium 3件・Low 3件、Critical/High 0件でT1合格。翻訳の忠実性（数値・上限・ステータスコード・項目名・MUST要件・3.4節の正規形の規則・エラー条件）は問題なしと判定 | 0件 | 無し。Medium（英語版READMEのADIF出力の注記の欠落、SECURITY.mdの古い見出しの参照、言語の方針の書き方）とLow（シーケンス図の差異、英語版の前書きの記述、英語版を直接変更する場合の規則）はすべて修正 |
| 2026-10-10 | 閲覧用のWebページ（TODO-031）: 新規`web/`（`index.html`・`app.js`・`display.js`・`style.css`）、`src/app.ts`・`src/config.ts`・`Dockerfile`・`eslint.config.js`の変更、セキュリティレビュー由来の`GET /qsl/:hash`の形状検証（`src/qsl/qslService.ts`・新規`src/symbol/address.ts`）、テスト、関連文書（要求仕様書・アーキテクチャ設計書・プロジェクト管理文書・外部設計書と英訳・内部設計書・技術者向け文書・エンドユーザ向け文書・README・CLAUDE.md・`todo/`）。コミット692a5ff→e9ea491→c3c4ff1→（ラウンド2のLow修正） | 2 | ラウンド1: High 2件（承認待ちの一覧を「自分宛て」と表示していたが、実際にはそのアドレスが発行したカードや第三者の記録も含む。要求仕様書・アーキテクチャ設計書・プロジェクト管理文書の範囲の記述が「GUIは存在しない」のままだった）、Medium 5件（内部設計書に`web/`が無い、日本語ラベルに「未検証」が無い、古い応答による上書き、重複ロジックのテスト不在、復号できない項目の説明不足）、Low 5件。全て修正。ラウンド2: Critical/High 0件でT1合格。Low 6件（内部設計書の旧関数名、外部設計書の版と履歴のずれ、内部設計書の履歴の漏れ、アーキテクチャ設計書の参照先、`GET /qsl/pending`の概要の表現、409の平易な表示）を全て修正 | 2件→2件 | なし。アクセシビリティ（`lang`属性・`aria-describedby`）は[TODO-045](../../todo/TODO.md)で追跡 |
| 2026-10-25 | 依存パッケージの脆弱性対応とそのセキュリティレビューの指摘への対応: `package-lock.json`（`npm audit fix`、`libc`の復元）、`src/app.ts`（`inflate: false`）・`src/app.test.ts`、`eslint.config.js`（`Bip32`のインポートの禁止）、外部設計書0.10.2（日英）・内部設計書・技術者向け文書・README（日英）・CLAUDE.md・`todo/`（TODO-046・047）・セキュリティレビューの記録。コミットca8b89b→37938a6→（本記録のコミット） | 1 | Critical/High/Medium 0件でT1合格。`inflate: false`で`415`になること、正規のクライアントに影響が無いこと、`npm ci --ignore-scripts`でCLIが動くことをクリティック自身も確認。Low 5件（ESLintの規則に実在しない書き出し名と経路が含まれていた、`415`の説明の過不足〔`identity`は受け付ける、charsetがUTF-8以外でも`415`〕、`--ignore-scripts`の案内がNode.js 26で未確認であることの明記、記録表のコミット番号の空欄、TODO-047のネイティブバイナリの表現）を全て修正 | 0件 | なし |
| 2026-10-25 | 目的適合性の課題（A1・A4〜A7）への対応: `POST /qsl`の事前検証の拡張（15項目、埋め込みトランザクションの読み取り）、中継の一時的なエラーの扱いと再試行・`502`、送信前の保存と`resubmit`、メインネットの選択（`--network`）、自局宛ての拒否、プロジェクト管理文書の目的と成功の目安、要求仕様書・外部設計書（日英）・内部設計書・アーキテクチャ設計書・技術者向け文書・エンドユーザ向け文書・README・CLAUDE.md・`todo/`。コミットb359400→e1cf4d0→8950c95→2e0792d→80ce7bc→（本記録のコミット） | 3 | ラウンド1: High 1件（送信後にサーバーが`4xx`を返すと、CLIが再送用のファイルを削除していた）、Medium 4件（ファイル操作と再送の判定のテスト不在、R2の「対応済み」が過大、成功の目安1を追うタスクが無い、セキュリティレビュー担当の前提がテストネットのみのまま）、Low 6件。ラウンド2: High 1件（再送で期限切れの確定済みハッシュロックを再アナウンスし「何もロックされていない」と報告しうる。セキュリティレビューと同じ指摘で、並行して修正済み）、Medium 3件（CLIの案内とサーバーのメッセージの矛盾、`502`の説明・技術者向け文書の未更新、ハッシュロックのアナウンスへの`429`の扱いの未記載）、Low 6件。ラウンド3: Critical/High 0件でT1合格。Low 4件（内部設計書の`502`の範囲の記述、ルートの配線のテスト不在、§9のファイル名、外部設計書の括弧書きの構成）を全て修正 | 2件→2件 | なし。CLIの`create`の失敗時のファイルの保持と`resubmit`の実行は自動テストの対象外（内部設計書§9に明記） |
| 2026-11-13 | (a) 商品性の高優先度ギャップの対応方針の記録（TODO-051）: プロジェクト管理文書・要求仕様書・商品性評価プロセス・`todo/`。コミットd2648c1→7f52da6。(b) CLIクライアントの単独パッケージ（TODO-047・TODO-031の(b)）: `scripts/build-cli-package.mjs`・`packaging/cli/`・`client/tsconfig.build.json`・`client/cli.ts`・CIと公開のワークフロー・README（日英）・技術者向け文書・アーキテクチャ設計書・内部設計書・CLAUDE.md・`todo/`。コミット3aca28b→c4b4b17→2040706→8fb48ac→17b3821→（本記録のコミット） | (a) 2、(b) 3 | (a) ラウンド1: High 1件（要求仕様書FR-5が「一括発行はスコープ外」のまま、改訂した§6と矛盾）、Medium 2件（内部設計書の古い根拠、GUIのスコープ外とR4が承認した方針と不整合）、Low 4件。ラウンド2（(b)のラウンド1と同時）: 全て解消を確認。(b) ラウンド1: High 1件（npmの名前`symqsl`が未登録のまま`npx symqsl`を案内）、Medium 2件、Low 4件。ラウンド2: Critical/High 0件。Medium 2件（CLIの案内のコマンドが動かず危険な`npx symqsl`を誘う、同梱READMEの版指定）、Low 4件。ラウンド3: Critical/High 0件でT1合格。Medium 1件（非公開リポジトリでの取得の失敗。セキュリティレビューの指摘で修正済み）、Low 4件を修正 | (a) 1件→1件、(b) 1件→1件 | なし。npmの名前の確保と最初の公開はメンテナーの作業として[TODO-052](../../todo/TODO.md)で追跡 |
| 2026-11-14 | ログ照合による一括確認とコールサインの対応表の設計検討書（TODO-048・TODO-049・TODO-023、決定前・未実装）: `docs/architecture/design-study-log-matching-and-directory.md`（新設、0.1.0→0.3.0）・`docs/README.md`・`todo/`。（本記録のコミット） | 2 | T1合格 | ラウンド1: **High 2件**（(1) 第1段階で、署名の無いメタデータの状態から証明済みと判定しており、サーバーが証明を捏造できた→証明は署名済みのトランザクションを手元で検証して判定。(2) メタデータのキーの算出方法が第三者が実装できるほど厳密でなかった→`metadataGenerateKey`と算出手順・計算例を明記）。Medium 9件・Low 4件も反映。ラウンド2: Critical/High 0件。Medium 5件（打ち切りの高さの比較対象、メタデータの差分更新と形の検証の矛盾、自己申告の条件が検証できない、読み取りの上限が一括確認に足りない、確認応答の取り消しの順序）・Low 3件も0.3.0で反映 | なし（D1〜D4はユーザーの判断待ち） |
| 2026-11-14 | 設計検討書の判断事項D1〜D4の決定の記録: 要求仕様書（FR-6・FR-7の追加、§1・§2・§5）・プロジェクト管理文書（決定ログ、R10）・設計検討書・アーキテクチャ設計書・内部設計書・`docs/README.md`・`todo/`。コミット（本記録のコミット） | 2 | T1合格 | ラウンド1: **High 1件**（FR-6が、未検証の送り手の記録には例外なく一括で確認応答しないと書き、設計の明示の指定による例外と食い違っていた。第三者が誤った安全上の保証と読むおそれ→設計どおりの例外と信用する証明者の条件を明記）。Medium 5件（記録の識別子・状態と参照、D3の反映、候補の選び方、§1との矛盾、手数料の前提）・Low 5件も反映。ラウンド2: Critical/High 0件、Low 1件（宛先だけの検索の記録は常に1件ずつ）も反映 | なし |
| 2026-11-14 | コールサインの対応表の第1段階の実装（TODO-049）: `src/directory/`・`src/routes/callsigns.ts`（いずれも新設）・`src/symbol/`・`src/app.ts`・`src/config.ts`・`.env.example`・`client/`（`callsignResolution.ts`・`knownCallsigns.ts`を新設、`cli.ts`ほか）・`scripts/build-cli-package.mjs`・CLAUDE.md・README（日英）・要求仕様書・アーキテクチャ設計書・外部設計書（日英）・内部設計書・技術者向け文書・利用者ガイド・設計検討書・`todo/`。（本記録のコミット） | 3 | T1合格 | ラウンド1: **Critical 1件**（自己申告の一覧で、ノードの`/accounts/{accountId}`に16進数のアドレスを渡しており、ノードが`409`を返すため一覧が常に不完全になった→base32に変換し、実際のテストネットのノードで確認）、Medium 3件・Low 6件（非ASCII文字の大文字化による検証の回避、テストの不足、文書の食い違い等）を修正。ラウンド2: **High 1件**（受け入れた鍵の記録の失敗が、送信の成功後なのに失敗に見え、やり直しで2つ目のハッシュロックを預けうる。同じラウンドの`security-critic`も指摘→結果を先に表示し、記録の失敗は警告だけに）、Medium 4件（「変われば警告」の記述の残り、鍵が正当に変わった後に受け入れ直す手段が無い、Windowsで2回目から記録ファイルが拒否される、使い捨ての鍵による申告で全体の枠を使い切れる）、Low 3件を修正。ラウンド3: Critical/High 0件。Medium 1件（接続元IP単位の上限の既定値が全体の上限と同じ30で、1つの接続元が全体の枠を使い切れた→専用の`CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`〔既定3〕を設けた）、Low 2件（使い方の表示の受け入れ直しの手順、ファイルがまだ無いときのフォルダの確認）も修正 | 1件→1件（Critical）、1件→1件（High） | なし。テストネットでの申告と引き当ての実地確認はTODO-002の(15)で行う |
| 2026-11-15 | TODO-002の実証で見つかった課題への対応（TODO-054・TODO-055）: `client/adif.ts`（`adifBandFor`・`adifBandForFrequency`）・`client/cli.ts`（`claim`の確定待ち、署名するアカウントの表示、`create`の鍵の入力の順序と中断時の案内、ADIFの警告）・`client/keyInput.ts`・`client/apiClient.ts`・`client/pollUntil.ts`（新設）・テスト・`scripts/build-cli-package.mjs`・CLAUDE.md・内部設計書0.15.0・利用者ガイド0.12.0・`todo/TODO.md` | 2 | ラウンド1: Critical/High 0件。Medium 1件（TODO-054(a)の「失敗を示す」が、一覧に現れないことの推測に留まり、その縮小が記録されていない）・Low 6件（文字列でない`band`で例外、`BAND`と`FREQ`の食い違い、空白入りのバンド名などの未対応、宛先の食い違いの確認が鍵の後、確定待ちがサーバー全体の枠を使う、TODOの未更新）。Mediumと宛先の確認は[TODO-058](../../todo/TODO.md)に分けて記録、ほかは修正。ラウンド2: 全件Resolved、新規指摘なし | 0件→0件 | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-11-15 | 公開前の全文書の点検・更新（和文を先行、その後に英文）と、承認期限の運用ルール（公開基準G3）、それを伝えるCLIの変更（TODO-060の(1)〜(3)、TODO-059の一部）: README（日英）・`CONTRIBUTING.md`・`SECURITY.md`・`packaging/cli/README.md`・CLAUDE.md・要求仕様書0.12.3・アーキテクチャ設計書・内部設計書0.16.0・技術者向けの文書0.18.0・利用者ガイド0.13.0（§6新設）・`docs/README.md`・プロジェクト管理文書0.26.0〜0.28.0・`todo/TODO.md`・`client/approvalNotice.ts`（新設）・`client/cli.ts`・`client/submissionFile.ts`・`client/displaySafe.ts`・`web/display.js`・テスト・`scripts/build-cli-package.mjs`・`.claude/agents/docs-steward.md`（新設）。途中で`product-critic`の評価を3回反映（最終チェックの後に、承認を頼まれた局向けのREADMEの節と依頼文の改訂を追加） | 7 | ラウンド1〜3: いずれもCritical/High 0件（Medium・Lowを修正。ラウンド3の後にユーザー判断でCLIを変更）。ラウンド4: High 1件（`get`の出力のJSONが、`displaySafe`がU+FFFFを超える文字を`\u{…}`で書くため、国旗の絵文字等を含むと読めなくなる。`pending`にも以前からあった）、Low 4件。ラウンド5: Critical/High 0件、Low 1件（IPv6のマルチキャスト、修正済み）。ラウンド6（READMEの承認を頼まれた局向けの節と依頼文の改訂）: High 1件（READMEが、`approve`は確認の後に秘密鍵を尋ねると説明していた。実際は最初に尋ねる）、Low 2件。ラウンド7: Critical/High 0件、Medium 1件（「資金の無いアカウントで承認する」は、カードが既に宛先のアカウントを指定しているため承認の時点では従えない。宛先のアカウントの資金を先に移すことの検討と、今後は資金を置かないアカウントの公開鍵を伝えることに改めた）、Low 5件。すべて修正。T1合格 | High 2件→2件（`displaySafe`をサロゲートペアの`\uXXXX`に改め、CLIとWebの両方を修正、JSONの往復のテストを追加。READMEの秘密鍵の入力の順序を実際の順序に改め、依頼文も合わせた） | なし。ラウンド4はCLIの変更後の初回で、T2（3ラウンドでT1に至らない）には該当しない |
| 2026-11-15 | 公開基準G4の全体レビュー（TODO-006、リポジトリの公開前）: リポジトリ全体（`src/`・`client/`・`web/`・パッケージ・CI・全文書・`todo/`）。ラウンド2以降は、G6の全体レビューと合わせた修正（`register`の署名文の固定、接続元・サーバー全体の受付数の上限、ADIFの読み込みをUTF-8に限る・書き出しで表示できるASCII以外の項目を除く、署名済みファイルを残す、Node.js 22.13以降の明記、`Dockerfile`・CIの強化）と、`docs-steward`による文書の更新 | 3 | ラウンド1: Critical 0件、High 1件（ADIFのファイルがUTF-8でないと、コメントが文字化けしたまま署名される）、Medium 3件（外部設計書の組み立て直しの手順が「テストネット」固定／ADIFの`COMMENT`に日本語を書き出す／憲章のR6が古い）、Low 8件。ラウンド2: Critical/High 0件、Medium 2件（他のクライアントが作ったカードの数値等の項目で`get --format adif`が異常終了／CLIのヘルプが「成功したらファイルを消す」のまま）、Low 4件。ラウンド3: Critical/High/Medium 0件、Low 3件（symbol-sdkで作った連署での検証のテストが無い／IPv4射影アドレスの完全表記／例外による制御）。Lowはすべて修正 | High 1件→1件 | なし |
| 2026-11-22 | 公開前の小さな修正（バッチA）: TODO-056（テストが`.env`を読まない）・TODO-061（`HOST`）・TODO-035の残り（起動時の設定の検証、テストの固定の待ち時間、信頼できない文字列の1行化、必須項目の空の値の拒否、(9)の実測による判断）と、TODO-058 (5)（`apiRequest`の時間制限と応答の大きさの上限）。コードと、技術者向けの文書・アーキテクチャ設計書・外部設計書（日英）・内部設計書・README（日英）・`CONTRIBUTING.md`・`CLAUDE.md`・`todo/` | 2 | T1合格 | High 1件（`.env.example`の`HOST`が`--env-file`でイメージの`ENV HOST=0.0.0.0`を上書きし、文書どおりのDockerの起動でコンテナに届かない）→ `.env.example`で`HOST`をコメントにし、文書に注意を追記して解消 | なし（ラウンド2のMedium〔`pending`が30秒の時間制限に掛かりうる〕とLowは修正済み。Dockerでの実際の起動の確認は、Dockerが停止していたため未実施〔TODO-061に記録〕） |
| 2026-11-22 | TODO-058（バッチB）: `GET /transactions/:hash/status`・`GET /balances/:address`、`claim`の状態の追跡と拒否の理由、`create`・`claim`の残高の確認、メインネットの署名アカウントの確認（`--expect-account`）、`--to-callsign`の事前の確認、`resubmit`・`register`のアドレスの表示。コードと、外部設計書（日英）・内部設計書・アーキテクチャ設計書・技術者向けの文書・利用者ガイド・README（日英）・パッケージのREADME・`CLAUDE.md`・`todo/` | 2 | T1合格 | High 1件（技術者向けの文書の`claim`の`429`の行が、古いメッセージと、もう関係しない上限を示していた）→ 書き換えて解消 | なし（ラウンド2のLow 4件は修正済み） |
| 2026-11-22 | TODO-059・TODO-060 (4)（バッチC）: 送ったカードの手元の記録と`outbox`、`--ics`、`client/ownerOnlyFile.ts`（`knownCallsigns.ts`の書き換えを含む）。コードと、README（日英）・パッケージのREADME・利用者ガイド・内部設計書・`CLAUDE.md`・`todo/` | 2 | T1合格 | なし（ラウンド1のMedium 3件〔読み戻せない記録の書き込み、`--prune`の間に記録したカードの消失、`--ics`の誤りが送信の後で判明〕は修正） | なし |
| 2026-11-22 | TODO-062（バッチD）: サーバー全体の上限の公平な配分（`FairShareRateLimiter`・`reserveKey`）。コードと、技術者向けの文書・外部設計書（日英）・アーキテクチャ設計書・プロジェクト管理文書R7・内部設計書・`.env.example`・`CLAUDE.md` | 2 | T1合格 | High 2件（IPv6の攻撃の費用を約15倍過大に記述〔/48に32回まで許す設計〕→ 予約の単位をIPv4のアドレスかIPv6の/48の1つに改めて解消。内部設計書に新しい仕組みが無い → 追記して解消） | 残るリスクの受け入れ（インターネットに公開するサーバーの前提、TODO-062）はユーザーの判断待ち |
| 2026-11-22 | TODO-023（バッチE）: 第三者による証明（作成・連署・取り消し・判断、`create --to-callsign`・`approve`・`get`への表示、サーバーの送信・一覧）と、`build:cli`の同梱ファイルの一覧の修正。あわせてTODO-045（Webページのアクセシビリティ）・TODO-030の(b)(c)。コードと、外部設計書（日英）・内部設計書・要求仕様書・利用者ガイド・技術者向けの文書・設計検討書・アーキテクチャ設計書・プロジェクト管理文書・README（日英）・パッケージのREADME・`CLAUDE.md`・`todo/` | 3 | T1合格 | High 3件（サーバーが報告する確定の高さ・時刻の過信 → 署名された期限で時刻を制限し、残る限界を文書化。利用者ガイド・内部設計書の古い記述 → 書き換え。証明者からの普通の転送で証明が使えなくなる〔ラウンド2の修正で発生〕→ 取り消しの形のものだけを数えるよう修正） | なし |
| 2026-11-22 | TODO-029（署名対象への`@authority`の追加、`PUBLIC_AUTHORITY`）と、TODO-044（要求仕様書・利用者ガイドの英訳、docs-stewardが作成）。コードと、外部設計書（日英）・内部設計書・アーキテクチャ設計書・技術者向けの文書・`.env.example`・README（日英）・`docs/README.md`・`CLAUDE.md`・`todo/` | 2 | T1合格 | High 1件（外部設計書1.1節のヘッダーの表が、署名対象を3つのままにしていた）→ 4つに修正して解消 | なし |
| 2026-11-22 | TODO-044の残り（技術者向けの文書の英訳、アワードの運営者向けの検証手順書〔日英〕）と、CLIの`get`のネットワークの確認。`client/cli.ts`・技術者向けの文書（日英）・検証手順書（日英）・内部設計書・README（日英）・`docs/README.md`・`CLAUDE.md`・`docs-steward`・`todo/` | 2 | T1合格 | High 1件（手順書が`--network mainnet`でメインネットのカードを確かめられるとしていたが、`get`はサーバーのネットワークを確かめず、テストネットのカードをメインネットのものとして受け付けうる）→ `get`に`assertServerNetwork`を加え、手順書にネットワークの確かめ方を追記して解消。Medium 4件（「承認した局」の言い過ぎ、厳密なメッセージの確認の欠落、証明の一覧の失敗時の説明、`get`の旧挙動の記述）・Low 8件も修正 | なし（ラウンド2のLow〔`/network/params`が`null`のときの分かりにくいエラー〕は、他のコマンドと同じ既存の挙動のため対応しない） |
| 2026-11-23 | TODO-064（検証する側のための`get`の改善）とTODOの整理。`src/qsl/qslService.ts`・`src/qsl/types.ts`・`client/cli.ts`・`client/cardVerification.ts`（新規）・`client/attestationJudgment.ts`・`client/spendingLimits.ts`・テスト・外部設計書（日英）・内部設計書・検証手順書（日英）・技術者向けの文書（日英）・設計検討書・`CLAUDE.md` | 2 | T1合格 | なし（Critical/High無し） | ラウンド1のMedium 3件（小文字だけのコールサインを接頭部・接尾部ありと注記、厳密な確認に失敗したカードの寛容な`data`で注意と証明の判断を行う、内部設計書のモジュール一覧に`cardVerification.ts`が無い）とLow（保存ファイルの案内がネットワークの確認より前、`get`の分岐の自動テストの不足など）を修正。証明の時刻の条件は、現在の時点の判断では適用しないことにした（ノードの時計の進み）。ラウンド2のLow 3件のうち2件（0〜99年の日付、警告の文字列）を修正し、1件（厳密な確認に失敗したカードでも保存ファイルの案内を出す。発行局自身の確定したカードのため害は無い）は受容。`runGet`の分岐の自動テストは、`cli.ts`にテストが無い現状のまま |
| 2026-11-25 | TODO-066（CLIクライアントのMCPサーバー機能）の方針の記録と設計検討書。`docs/architecture/design-study-mcp-server.md`（新規）・プロジェクト管理文書（決定ログ）・`docs/README.md`・`todo/` | 2 | T1合格 | High 1件（ESLintによる読み込みの禁止を、秘密鍵に触れないことの「機械的な保証」としていたが、鍵を`export`した端末からホストを起動すると、鍵は環境変数からMCPサーバーのプロセスに入る）→ 脅威に追加し、起動時に`_PRIVATE_KEY`で終わる環境変数があれば拒否する実行時の対策を加え、ESLintの禁止は誤りの防止と改めて解消 | ラウンド1のMedium 6件（`lookup_callsign`と`attest check`の対応、切り出しの前のテスト、ツールを呼ぶたびのネットワークの確認、同梱する依存の増加と対策、案Cとブラウザーでの鍵の入力の決定、リスクR11の追加）とLow 3件は解消。ラウンド2のLow 2件（ホストによる環境変数の引き継ぎの言い過ぎ、受付数の消費）も解消。Low 1件（プロジェクト管理文書の変更履歴の並び順。変更前から混在）は対象外として残した |
| 2026-11-25 | TODO-066のD8の(2)（要求仕様書〔日英〕FR-8、外部設計書〔日英〕6章、内部設計書§6.11・§9、アーキテクチャ設計書、プロジェクト管理文書の決定ログ・R5・R11・§3.2・G7）と、5つのサブエージェントの評価を受けた設計検討書0.4.0〜0.5.0の改訂、`todo/`（TODO-067〜070） | 3 | T1合格 | High 3件（`get_qsl_card`の確認を「クライアントが検証した値」に分類していたが、サーバーの報告の整合性の確認にすぎない、証明の判定から発行局と`fromCallsign`の組と判定を行わない条件が抜けていた、`client/commands/`が署名のモジュールを読み込まずには作れない構成だった）→ 結果を5区分にし、判定の条件を補い、読み取りと署名のモジュールの分離とMCP専用の入口を設計に加えて解消。ラウンド2のHigh 1件（`lookup_callsign`の候補を`verifiedByClient`に置いていた）→ `checkedAgainstServerReport`に移して解消 | ラウンド1のMedium 4件・Low 3件、ラウンド2のMedium 5件・Low 3件は解消（証明の判定の経路の分離、ADIFの記録の無害化の例外、D5の変更が確認待ちであることの明記、決定ログの補い、環境変数の検査の誤検出、60秒の表現、FR-8の区分等）。ラウンド3のMedium 1件（3か所に古い環境変数の規則が残っていた）とLow 3件（記録のフォルダーの読み取りの許可、日英の文の位置、許可する環境変数に`NODE_EXTRA_CA_CERTS`等）も修正した |
| 2026-11-26 | TODO-066のD8の(3): 読み取りのコマンド（`get`・`pending`・`outbox`・`lookup`・`attest check`）の出力と終了コードを固定するテスト`client/cli.readCommands.test.ts`（新規）とそのスナップショット、内部設計書§9、`todo/` | 3 | T1合格 | High 2件（厳密な確認に失敗したカードで証明を判定しないことを確かめるテストに信頼する証明者がおらず、その性質が崩れても失敗しなかった → 信頼する証明者と有効な証明を用意し、証明の問い合わせが無いことも確かめた。保存した送信のファイルの注意を確かめるテストのファイル名が誤っており、注意が出ないまま固定されていた → CLIと同じ関数でファイル名を作り、注意が出ることを明示的に確かめた） | ラウンド1のMedium 6件（各コマンドのネットワークの確認、`get`・`pending`・`outbox`・`attest check`の固定されていない分岐）とLow 4件（偽のAPIの照合の緩さ、`process.env`の置き換え、未使用の記号、§9の記載）は、テストを19件から33件に広げて解消。ラウンド2のMedium 1件（テストのソースに双方向の制御文字U+202Eがそのまま入っていた）も解消。作業中に、取り消しのテストデータの確定の時刻が署名の期限の範囲外で証明が数えられていなかったことに気づき、修正した |
| 2026-11-26 | TODO-066のD8の(4): 読み取りと署名のモジュールの分離（`client/signedApi.ts`・`client/qslCard.ts`・`client/attestationVerify.ts`）、読み取りのコマンドの処理と表示の分離（`client/commands/`）、`client/cli.ts`、`eslint.config.js`、`scripts/build-cli-package.mjs`、テスト（`client/commands/*.test.ts`）、内部設計書・外部設計書（日英）・`CLAUDE.md`・`todo/` | 3 | T1合格 | なし（Critical/High無し） | ラウンド1のMedium 2件（`CheckedServer`の型が迂回でき、`judgeCallsign`は受け取らなかった → 実行時の確認〔凍結とWeakSet、確認の有効期限〕と`judgeCallsign(server, …)`。MCPで残る作業の一覧の不足 → すべての項目を書き出した）とLow 4件（古いコメント、失敗した場合の出力の順序〔受け入れて記録〕、結果の型の`readonly`化〔(5)へ先送り〕、見出しのコメントの位置〔受け入れ〕）。ラウンド2のMedium 1件（確認の有効期限5分がMCPの60秒〔D4〕と食い違い、文書も互いに食い違っていた → 有効期限を`checkServer`で作るときに決め、CLIは5分、MCPは呼び出しごとに60秒以下）とLow 2件（`strictFailed`で何も表示しない、型の上では偽装できること）。ラウンド3のLow 1件（`maxAgeMs`の不正な値）も修正した。出力を固定したスナップショットは変わらなかった |
| 2026-11-27 | 公開前のリポジトリ全体のQA（G4の再確認）: 全文書（日英）・README・`CLAUDE.md`・`todo/`、2026-11-15以降に変わったコード（`client/`・`src/`・`web/`・`scripts/`・`.github/`）と、その修正 | 4 | T1合格（ラウンド3） | 1件→1件（High: `create`が、`get`が受け付けないとする交信日時〔日本時間の`+09:00`付き、空白区切り、存在しない日〕のカードを署名し、担保を預けていた → `create`の署名の前の確認〔`assertQsoDateTimeIsUtc`〕とADIFの`QSO_DATE`・`TIME_ON`の形の確認） | ラウンド1は範囲の一部しか読めなかったため、ラウンド2で残り（署名・証明のコード、英文の外部設計書、プロセス文書等）を読んだ。Medium（両ラウンド計8件）: 検証手順書の矛盾、アーキテクチャ設計書のDockerの確認の状態、内部設計書の借用ファイル数、レビューの記録の行が変更履歴の表にあった、`--yes`の説明、外部設計書の429の行、セキュリティレビューの対象範囲 → いずれも修正。サーバーのテストが型検査されず18件の誤りが隠れていた件 → [TODO-071](../../todo/TODO.md)へ先送り。Low（約20件: 古い一覧・数、切れたアンカー、テストの名前と中身のずれ等）は修正。ラウンド3: Medium 1件（秒の無い交信日時を`create`は受け付けるが`get --format adif`が書き出せない → 書き出しを直した）とLow 3件（修正）。ラウンド4（差分と`CODE_OF_CONDUCT.md`の確認）: Critical/High/Medium無し、Low 2件（移した行のリンク、行動規範の文言）を修正。ラウンド4の後の修正は再レビューしていない。文書の修正の多くは`docs-steward`が行った |
| 2026-11-28 | 外部からのプルリクエストを受け付けない方針（README〔日英〕・`CONTRIBUTING.md`、PRのテンプレートの削除、決定ログ、TODO-063・071・073、`sustainability-critic`の観点） | 1 | T1合格 | なし | Low 5件（`sustainability-critic`の指示に削除したテンプレートと「外部からの貢献」の前提が残っていた、サステナビリティ評価の対象範囲、プロジェクト管理文書1章の「貢献できる」、TODO-063の(11)を(4)の次に行う旨）を修正。修正後の再レビューはしていない |
| 2026-11-29 | 版番号と変更履歴（TODO-069の前倒し: ルートの`version`を`0.1.0`に、CLIの`--version`、`CHANGELOG.md`、`SECURITY.md`・`CONTRIBUTING.md`・README・Issueのテンプレート、`docs-steward`が直した`docs/`の7文書、CLIのパッケージの`engines`）と、見逃しを防ぐための指示の見直し（`docs-steward`・`qa-critic`・`sustainability-critic`の定義、品質保証・セキュリティレビュー・商品性評価・サステナビリティ評価の手順、決定ログ、`CLAUDE.md`） | 1 | T1合格 | なし | 今回加えた2つの観点（設定情報と版の一致、文書が求める操作が実行できるか）を、この変更自体に当てた。Medium 3件: 案内した`symqsl --version`が今の入手方法では実行できない、Issueのテンプレートに版の欄が無い、後に回す指摘の規則がサステナビリティ評価の手順にしか無い → いずれも修正（`npx --no-install symqsl --version`／`npm run client -- --version`、テンプレートに版・入手方法・ネットワークの欄、4つの手順と`CLAUDE.md`の共通の節に規則）。Low 8件（2つの`package.json`の一致の定義、`<コマンド> --version`の分かりにくいエラー、`CHANGELOG.md`の見出しを`[Unreleased]`に、TODO-072の制約、§9に残っていた§8の行2つ、テストの書き方、`CLAUDE.md`の規則の出典、`packaging/cli/README.md`の折り返し）もすべて修正。修正後の再レビューはしていない |
| 2026-11-29 | リポジトリの公開の反映（`CODE_OF_CONDUCT.md`の報告先、`SECURITY.md`、プロジェクト管理文書の1.1節・Phase X・7章・決定ログ、TODO-006・063の完了とアーカイブ、TODO-070） | 1 | T1合格 | なし | Medium 2件: (1) 1.1節の「利用者数等の数値目標は、リポジトリの公開判断の際に定める」が、公開したのに定められていない → ユーザーの判断を求めた（後に回す指摘の規則による。本記録の時点で未決）、(2) 行動規範の「メンテナーは投稿をすべて読み、通報が無くても対処する」は1人のメンテナーには約束できない → 「目を通しており、対処することがある」に弱め、メンテナーに知らせる方法（リンクだけのIssue）を加えた。Low 5件（英文に「メンテナーへ報告する機能は無い」の追記と和文の「ロック」、7章の時制と成功の目安2、TODO.mdの見出しの日付とTODO-073の(11)の注記、アーカイブの行のアンカー、`SECURITY.md`の、報告の選択肢が見えないときの案内）はすべて修正。修正後の再レビューはしていない |
| 2026-11-29 | GitHubのIssueの仕分けの体制（新設の`.claude/agents/issue-triager.md`、`.claude/settings.json`の読み取りの禁止、`CLAUDE.md`の「Issue triage」、プロジェクト管理文書0.39.0、TODO-073） | 3 | T1合格（ラウンド2・3） | ラウンド1: High 1件（Issueの書き出しのコマンドに、存在しないフィールド`authorAssociation`があり、実行すると失敗した）→ 実際に通るフィールドに直し、コメントごとの`authorAssociation`を使う | ラウンド1: Medium 10件（ラベルやgitの追跡を確かめる手段が無い、閉じたIssueとの重複、非表示・編集では秘密が消えない、TODOの行にIssueの文が入る、慎重に扱うファイルの一覧、行動規範の報告のIssue、`security`のラベル、npmの仮の版、編集と再オープン、体制が記録されていない）・Low 4件をすべて反映（体制は`CLAUDE.md`と決定ログに記録）。ラウンド2: Medium 1件（慎重に扱うファイルの一覧の不足 → 例外以外はすべて慎重に扱う形に反転）・Low 3件を反映。ラウンド3: Medium 1件（例外に入れた`client/adif.ts`・`client/approvalNotice.ts`は署名の内容と安全のための絞り込みに関わる → 例外から外した）・Low 5件（`needs-info`の扱い、重複で閉じる`--duplicate-of`、誤字の例外の範囲、`updatedAt`の確かめ方、`.env`の変種）を反映。ラウンド3の後の修正は再レビューしていない |
| 2026-12-06 | エージェントの指示の点検（`/claude-api prompt-audit`）による修正: `qa-critic`の定義の、解消済みのR1を「既知の制約」として鍵の露出を許す例外の削除と、ルートの`package.json`には`author`が無いという誤り（`qa-critic`・`docs-steward`の定義）の訂正、`docs-steward`の定義と`CLAUDE.md`「Deferring findings」の経緯の注記の削除 | 1 | T1合格 | なし | Medium 1件: 本書§3にも同じ誤り（`author`・`repository`はCLIのパッケージだけが持つ）が残っていた → 訂正。Low 1件（和文の文書には「2026-11-29追加」の注記を残しており、英文の定義との違いは意図したものか）→ 経緯は和文の文書に残す方針のため変更なし。修正後の再レビューはしていない |
| 2026-12-06 | `CLAUDE.md`の縮小（全セッション・全サブエージェントが読み込むため）: 「Architecture」「Layers」「Client-side signing」「Server-client authentication」を約42KBから約15KBに縮め、詳細は内部設計書・技術者向けの文書・外部設計書を指す形にし、破りやすい規則・禁止事項・セキュリティに関わる振る舞いを残した（全体で約57KB→約30KB）。「symbol-sdk v3 gotchas」と他の節は変更なし | 1 | T1合格 | なし | 削った規則をすべて洗い出し、どれも`CLAUDE.md`が指す文書（内部設計書§4・§6・§7、技術者向けの文書§2.3・§2.4、設計検討書）に残っていることを確認。Medium 1件: ディレクトリの項がメインネットでの`--accept-unverified`の制限（初めての鍵は対話での同意が必要）を落とし、全ネットワークの規則のように読めた。メインネットで環境変数の鍵による`create`に確認か`--expect-account`を求める規則も落ちていた → 両方を戻し、信頼する証明者が証明した申告を確認なしに使うことも追記。Low 3件（`npx --no-install`の規則が`npm run client --`との使い分けを落としていた、承認の節の参照先が§6.3だけだった、MCPの実装の開始の順序〔TODO-066〕への言及が無かった）→ すべて修正。残りのLow（内部設計書にある詳細の削除）は方針どおりで変更なし。修正後の再レビューはしていない |
| 2026-12-06 | CLIの単独パッケージの同梱物のライセンス（TODO-068の(1)〜(5)）: `scripts/build-cli-package.mjs`（同梱物の一覧との照合・許可リスト・ブラウザ用のビルドの除去・`THIRD_PARTY_NOTICES.md`の作成）、`packaging/cli/third-party/`、`packaging/cli/`のREADME・`package.json`、技術者向けの文書§2.4（日英）、内部設計書§1・§6.11、決定ログ・R5、CHANGELOG、`CLAUDE.md`、`todo/`（TODO-068・TODO-080） | 2 | T1合格（ラウンド2） | High 1件→解消 | ラウンド1: High 1件（取り込まれたコードは`pbkdf2.js`だけという記述が誤りで、`symbol-sdk`がtweetnacl-jsの改変版を署名の処理に使っていた）→ 一覧の`embedded`に3つ（tweetnacl・wasmのRustのクレート・`pbkdf2.js`）を記録し、文書を訂正。Medium 4件（「約80」のパッケージの数が再現できない→ソースマップによる103・うち51と明記、文面も例外も無い項目が通る→ビルドを止める、内部設計書の未更新→更新、手順7の`integrity`の説明と順序→訂正）・Low 4件→対応（`isarray`の`&lt;`は文字どおりの照合のため残す）。ラウンド2: Low 5件（wasmの注記に`serde`が無い、決定ログで`pbkdf2.js`を例外と呼んでいた、同じ版が2つのパスにあるときの注記の食い違い、`notice.source`の未確認、`CLAUDE.md`の文字化け〔`b4fe5d3`で混入〕）→ すべて修正。修正後の再レビューはしていない |
| 2026-12-06 | CLIのEd25519の実装の切り替え（TODO-080）: `client/ed25519Backend.ts`・`signatureCheck.ts`とテスト、CLIの検証5か所、`eslint.config.js`、`scripts/build-cli-package.mjs`、同梱物の一覧、`CLAUDE.md`、内部設計（§1・§6.11・§9・§11.1）、技術ガイド§2.4（日英）、`CHANGELOG.md`、決定ログ、`todo/` | 2 | T1合格 | High 1→1（JavaScriptの実装の検証が単位元の公開鍵に対する偽の署名を通すのに、文書が検証の一致を謳っていた→`signatureCheck.ts`で拒否し、記述を訂正） | なし（第2ラウンドのMedium 1件・Low 3件は解消） |
| 2026-12-06 | TODO-080（5f3ddd1）のプロジェクト全体への反映と変更履歴の点検（ユーザーの依頼）: 全ての追跡対象のファイル（コード・文書・`todo/`）と、TODO-081の保留への変更 | 1 | T1合格 | なし | なし（Medium 1件: `security-review.md`の記録の変更に版・履歴が無い→0.32.0。Low 4件: `SymbolFacade.Verifier`がESLintの禁止を迂回できる→禁止に追加、`todo/`の書き方→追記の形と並び順を修正、TODO-081の判断が決定ログに無い→決定ログとR9に追記、`packaging/cli/README.md`にwasmのRUSTSECの記載が無い→追記） |
| 2026-12-06 | TODO-069の残り（`scripts/changelog.mjs`・`changelog.test.mjs`、`build-cli-package.mjs`の`--release`、`release-cli.yml`のコメント、技術ガイド§2.4〔日英〕、内部設計§1、`todo/`）と、プロジェクト全体のバージョン管理の点検（パッケージの版、版の付いた文書14件と英訳5件、記録の表と変更履歴、`todo/`、gitのタグ） | 2 | T1合格 | High 1→1（試験が本物の`CHANGELOG.md`を読み、手順どおりのリリースのコミットで失敗してmainに入れられなくなる→固定の文字列で試験） | なし（Medium 2件: 公開する節に公開前の文言が残る→手順に追記し検査で拒否、2026-11-15の記録の行に版・履歴が無い→QA 0.41.0・セキュリティ0.33.0で記録。Low 12件は解消。過去〔9〜10月〕のコミット済みの履歴の行の書き換えは対応不要） |
| 2026-12-06 | 版と変更履歴の機械的な検査（TODO-082）: `scripts/versioning.mjs`・`check-versioning.mjs`・`doc-bump.mjs`・`install-hooks.mjs`とテスト、`ci.yml`、`package.json`、`eslint.config.js`、`CLAUDE.md`・`CONTRIBUTING.md`・READMEの日英、内部設計§1 | 1 | T1合格 | なし | なし（114のコミットを各々の親と比べて誤検知が無いことと、過去の実際の誤り〔c57face・aa16e65等〕を検出することを確認。Medium 4件: 修正中のコミットのamendが拒否される→基準をupstreamに、nodeの更新でフックが壊れる→無ければPATHのnodeと再インストールの案内、日付がUTC→ローカルの日付、規則5つに試験が無い→追加。Low: `doc:bump`の誤りの表示を修正。名前の変わった文書・TODO-1000以降・古い複製の警告・許可リストへの`check:versioning`の追加は未対応） |
| 2026-12-06 | 定型作業のスクリプト化とskill（TODO-083）とTODO-082の残りのLow: `scripts/todo.mjs`・`todoEdit.mjs`・`verify.mjs`・`review-log.mjs`・`upstream-status.mjs`、`check-versioning.mjs`・`versioning.mjs`・`install-hooks.mjs`、skill `commit-push`、`.claude/settings.json`、CLAUDE.md・CONTRIBUTING.md・READMEの日英・`todo/README.md`・内部設計§1 | 2 | T1合格 | High 1→1（完了したタスクへの`todo note`が完了の索引を壊し、検査も見逃した→対象を表の行に限り、セルの数を検査） | なし（Medium 3件: verifyが版の検査を基準無しで実行→`--base HEAD`、skillが別のコミットのCIを見うる→`--commit`、READMEの日英の対の記載漏れ→解消。Low 10件中9件を解消。アーカイブの行の`../TODO.md#`へのリンクは、行を書き換えない規則のため対応しない） |
| 2026-12-06 | レビューの区分A〜F（TODO-084）: 品質保証プロセス§7、セキュリティレビュー§7、決定ログ、`CLAUDE.md`、skill `commit-push`、比較表の実施頻度 | 2 | T1合格 | High 1→1（区分EとFが重なり、公開のワークフローと配布物の組み立てのセキュリティレビューが1回で済みえた→境界を明記） | なし（Medium 6件: §7の前置きがG6を条件づけた、古い1行修正の記述、誤字の区分、CLAUDE.mdとの食い違い2件、区分Dのセキュリティの範囲→解消。2ラウンド目のMedium 1件〔`.claude/`〕・Low 2件はセキュリティレビューの指摘とあわせて解消） |
| 2026-12-06 | CLAUDE.mdにしか無かった規則のdocs/への記載（TODO-085）: Issue仕分けプロセスの新設、内部設計§1・§6.9・§9・§10・§11.3、`docs/README.md`の版の規則、品質保証プロセス§8、セキュリティレビュー§4・§7、憲章、`CLAUDE.md`の正本の参照、`qa-critic`・`issue-triager`の定義 | 1 | T1合格 | なし | なし（Medium 2件: `create`が`--yes`を拒む理由の取り違え、コーディングの慣習の「サービスは`createX(deps)`」が`qslService`等と食い違い→修正。Low 4件→修正） |
| 2026-12-07 | Issue仕分けの書き出しにPRの番号と状態を追加（2026-12-07のユーザーの決定）: Issue仕分けプロセス§3・§5、`CLAUDE.md`の写し、`issue-triager`の定義 | 2 | T1合格 | なし | なし（Low 1件: 500件の注意書きがエージェントの定義にだけある→報告のしかたなので妥当として据え置き） |
| 2026-12-07 | 署名付きリクエストのnonceのキャッシュと固定窓のレート制限の修正（2026-12-07、非公開の下書きのセキュリティアドバイザリ2件）: `src/auth/nonceCache.ts`・`rateLimiter.ts`・`headerParser.ts`・`src/app.ts`とテスト、内部設計書§7・§7.5、外部設計書1.1節（日英） | 4 | T1合格（3ラウンド目で合格、修正後に確認の1ラウンド） | High 1→1（内部設計書§7.5が、署名が増加の歯止めになるという誤った前提を残していた→書き直し） | なし（Low 1件: `size`のgetterの切り替え→意図どおりとして据え置き） |
| 2026-12-07 | リプレイ防止の組の数の上限（NONCE_CACHE_MAX_ENTRIES、接続元の単位ごとの持ち分と予約、503/429）：src/auth/・src/app.ts・src/config.ts・.env.example・内部設計書§7・外部設計書4章（日英）・技術ガイド§2.3・§4.3（日英） | 4 | 合格 | High 1件（1つの/48で全体を埋めて全員を締め出せる）→修正（接続元の単位ごとの持ち分） | なし（3回目の後のLowの修正を、ユーザーの承認を得て追加の回で確認） |
| 2026-12-08 | アカウントレジストリの強化（期限切れのチャレンジの索引付きの削除、ACCOUNTS_PER_IP_PER_MINUTE・ACCOUNTS_PER_MINUTE・ACCOUNT_REGISTRY_MAX_ACCOUNTS、challengeIdの形式）：src/auth/accountRegistry.ts・src/routes/accounts.ts・src/app.ts・src/config.ts・.env.example・外部設計書3.6・3.7・4章（日英）・技術ガイド§2.3（日英）・内部設計書§7・アーキテクチャ | 4 | 合格 | なし | なし（追加の回のLow 2件〔テストの追加と内部設計書の文言〕は、指摘のとおりに反映し、npm run verifyで確認） |
| 2026-12-08 | Monotonic clocks: FixedWindowRateLimiter, FairShareRateLimiter, waitForConfirmation, deadline-limits cache (networkInfo.ts), tests, internal design 6.1/6.2/7.5 | 3 | Pass (T1) | 0/0 | None. Round 3 Lows (test comment, JSDoc wording) fixed after the round, checked by npm run verify only |
| 2026-12-08 | TODO-087: strict CLI argument parsing (client/cliArgs.ts, cli.ts usage text, build-cli-package.mjs file list, user guide 5 + en, internal design 1, CHANGELOG) | 3 | Pass (T1) | 0/0 | None. Round 3 Low (test samples for four dash characters) added after the round, checked by npm run verify only |
| 2026-12-08 | TODO-088: startup warning for observation mode with settings suggesting outside reach (src/config.ts, src/envParsers.ts exposureHints/isLoopbackHost, technical guide 2.2/2.3 + en, internal design 7.6, CHANGELOG) | 2 | Pass (T1) | 0/0 | Accepted Low: rare loopback spellings such as ::ffff:7f00:1 give an extra warning (safe side). Round 2 Low (unsigned requests are not logged) fixed after the round, checked by npm run verify only |
| 2026-12-08 | TODO-090: node error text and response size (src/symbol/restClient.ts, chainReads.ts, networkInfo.ts, src/qsl/qslService.ts, src/routes/chain.ts, tests, external design ch. 4 + en, internal design 8, technical guide 2.3/4.3 + en) | 3 | Pass (T2, round cap with Lows only) | 0/0 | Round 3 Lows (nodeStatus doc comment, one internal design sentence on 2xx non-JSON answers) fixed after the round, checked by npm run verify only |
| 2026-12-08 | TODO-070: project charter 0.46.0 (risk R12, decision log 2026-12-08, G7 note), todo/TODO.md (TODO-070 hold, TODO-052 notes, TODO-094, overview) | 2 | Pass (T1) | 0/0 | none |
| 2026-12-08 | TODO-094: SECURITY.md (Telling a genuine release apart), packaging/cli/README.md, README.md / README.ja.md, CHANGELOG | 3 | Pass (T1) | 1/1 | Compare the text with a real npmjs.com Provenance section after the first publish (noted on TODO-052) |
| 2026-12-13 | TODO-068の(6): symbol-crypto-wasm-node の代わりのパッケージの同梱（区分F・D）。build-cli-package.mjs・packaging/cli/・client/wasmStub.test.ts・ワークフロー・技術者向け文書§2.4（日英）・外部設計6章（日英）・内部設計・プロジェクト管理文書（決定ログ・R5）・READMEs・CHANGELOG・CLAUDE.md・todo/ | 3 | 合格（T1） | 0件 | Low 0件 |
| 2026-12-19 | 外部でリポジトリが更新されたときの運用原則（TODO-095）: `security-review.md`§7.1・§4・§7、`quality-assurance.md`§7、決定ログ2026-12-19、`CLAUDE.md`の「Changes made outside this session」、`.claude/skills/commit-push/SKILL.md`（区分D） | 4 | 合格（T1） | High 2→0 | なし |
| 2026-12-19 | TODO-096: release-cli.yml stage publish, technical guide §2.4 (ja/en), charter R12/decision log, SECURITY.md, TODO-052 | 2 | Pass (T1) | 0/0 | Low: npm stage view fields and manageDistTags to confirm at first staging (TODO-096 note); duplicated date in TODO-052 note left as is |
| 2026-12-19 | TODO-097: pre-release fixes (CLI hints npx symqsl@<version>, get note TODO-072 (3), approval request standalone route, npm-page README, technical guide §2.4 failure handling, homepage/bugs, example callsigns to Q prefix, docs) | 2 | Pass (T1) | 0/0 | Low: no CLI-level test of the get note for a remote server (unit tests only); round-2 Medium (failed-staging case vs step 5(a)) and Low (IPv6 quotes) fixed without a further round |
| 2026-12-20 | CI/release smoke test after TODO-097 hint change (ci.yml, release-cli.yml) | 1 | Pass (T1) | none | Low: tech guide 2.4 smoke-test description not updated (still accurate, optional) |
| 2026-12-20 | CHANGELOG.md [Unreleased] -> [0.1.0] - 2026-12-20 | 1 | Pass (T1) | none | Medium (outside diff): post-release wording in READMEs and tech guide 2.4, already listed in TODO-052 (6), changed after approval on npm |
| 2026-12-20 | Post-release wording for 0.1.0 (TODO-052 (6)): READMEs, SECURITY.md, issue-triager, tech guide 2.4, user guide 6.2, architecture, charter, packaging/cli/README.md | 2 | Pass (T1) | High 1 -> fixed (issue-triager reply allowlist) | Low: --no-install may still look the version up / use the npx cache (wording kept) |
| 2026-12-20 | TODO-093: Docker image AUTH_MODE=required, empty AUTH_MODE refused (Dockerfile, .env.example, src/envParsers.ts, src/config.ts, docs) | 2 | Pass (T1) | none | Low: JSDoc example of an unset variable applies to Compose, not docker run --env-file; duplicated union type; test name broader than checks (kept: no round 3 for Lows in src/) |
| 2026-12-20 | TODO-086: no network in npm test (test/noNetwork.ts, vitest configs, mocks in 3 tests), test:live and weekly live-testnet.yml, docs | 2 | Pass (T1) | none | Low: attempts at module load or in beforeAll are reported against the first test (doc says so) |
| 2026-12-20 | TODO-089（平文httpの警告・メインネットでの拒否・不正なアドレスとリダイレクトの拒否）、TODO-091（HASH_LOCK_AMOUNT_XYMの厳密なマイクロXYM換算）の未コミット差分 | 3 | T1（合格） | R2 High 1件（mainnetファイルのresubmitが警告のみ）→修正 | Low 1件（READMEのリダイレクト）→対応済み |
| 2026-12-20 | npm run todo -- priority の追加（scripts/todo.mjs・todoEdit.mjs・テスト、todo/README.md・CLAUDE.md・commit-pushスキルの一覧）と、TODO-072の優先度の変更・TODO-076の追記 | 2 | T1（合格） | なし | Low 1件（in演算子が継承されたキーも受け入れる。既存の書き方と同じで、todoProblemsが書き込みを止めるため受容） |
| 2026-12-20 | TODO-098: Issueの仕分けの書き出しと実行前の確認のスクリプト（scripts/triage.mjs・triageCore.mjs・テスト）、issue-triage.md 0.2.0・CLAUDE.mdの写し・issue-triager.md・security-review.md§4 | 3 | T1（合格） | なし（R1 Medium 3件: 失敗した書き出しのディレクトリが残る、TODO-098の行が古い方針、スクリプトが§4の範囲外 → 修正） | Low 1件: 文書が確認するディレクトリの条件のうち「一時ディレクトリの下・リポジトリの外」を書いていない（§3と「triage:exportが作ったもの」で足りるため受容） |
| 2026-12-25 | TODO-023 (3)（`GET /callsigns/attestations`の`toHeight`: `src/directory/`・`src/routes/`・`client/attestationCheck.ts`・`client/apiClient.ts`とテスト、外部設計書〔日英〕・内部設計書・`CHANGELOG.md`） | 2 | T1合格 | 0→0 | 無し（Medium 1件〔古いサーバーでの動作の説明の誤り〕とLow 3件は対応済み） |
| 2026-12-25 | TODO-099: npm release criteria (technical guide §2.4 ja/en, decision log 2026-12-25, CLAUDE.md, SECURITY.md) | 3 | Pass (T1) | 0/0 | none |
| 2026-12-25 | TODO-072: get checks an approved card's signatures itself (client/qslCard.ts, client/commands/get.ts, client/cli.ts, src/qsl/qslService.ts, external design §3.5/§6, verification procedure) | 2 | Pass (T1) | 0/0 | none |
| 2026-12-25 | 0.2.0の公開の準備（TODO-101: 版・CHANGELOG・`get`の終了コード・README。TODO-102: ビルドの修正、`release:compare`、技術者向けの文書§2.4） | 3 | T1合格 | 0/0 | 無し（ラウンド1〜3のMedium 2件・Low 9件はすべて解消） |
| 2026-12-26 | TODO-067: 注入されたコマンドへのCLIの対策（対話での確認の必須化、`attest create`の確認、支出の上限の緩和とAIのシェルからの署名の制限、記録ファイルの場所の表示）と関連文書 | 5 | T1合格 | 0/0 | 無し（ラウンド1〜5のMedium 7件・Low 12件はすべて解消。端末での質問の自動テストが無いことは内部設計書§9に手での確認の手順を記載）。ラウンド4・5は、ユーザー判断による仕様の変更の確認 |
| 2026-12-26 | TODO-105: AIの指示を検証する部品の計画書・調査資料（instruction-gate/）、TODO-103の整理、決定ログ、CLAUDE.md | 2 | T1合格 | 1→0 | 無し（ラウンド1のHigh 1件・Medium 7件・Low 4件、ラウンド2のMedium 2件・Low 5件はすべて反映。OpenIDの仕様の使い方D6は未決定の判断事項として残す） |
| 2026-12-26 | TODO-073・TODO-079: CIの強化（最低の版のNode.js・`npm audit`・Dockerの組み立て）、Dependabot、基礎イメージの固定、4xxのログ、未来の交信日時の拒否、issueのフォーム、§7.1の更新PRの確認手順 | 2 | T1合格 | 1→0 | 無し（High 1件・Medium 4件・Low 6件はすべて解消） |
| 2026-12-26 | DependabotのPR #15〜#17（express 5.3.0、dotenv 18.0.10、開発用の一括更新）と、続く変更（`@types/node` 26.6.12の手作業の更新、dotenvの設定の明示、更新の扱いの追加） | 2 | T1合格 | 1→0 | #15はマージせず、`@types/node`を除いて作り直されたものを改めて確かめる。続く変更の指摘はすべて解消 |
| 2026-12-26 | DependabotのPR #18（開発用の一括更新。#15から`@types/node`を除いて作り直されたもの。先頭`735889d`） | 0 | 合格（レビュー済みの#15との照合のみ。criticの再実行なし） | 0→0 | なし。#15の残件（作り直されたものの確認）はこれで解消 |
| 2026-12-26 | 0.3.0の公開前のレビュー（cli-v0.2.0からの変更の全体、版とCHANGELOG、パッケージの中身、勧告の文面） | 2 | T1合格 | 1→0 | 無し（ラウンド1のHigh 1件〔勧告と旧版への警告が公開の手順に無い〕・Medium 1件・Low 3件と、ラウンド2のMedium 1件・Low 3件〔文言〕はすべて反映。ラウンド2の文言の修正の後の再確認はしていない）。`docs-steward`の公開前の点検も阻害なし |
| 2026-12-26 | 0.3.0の公開の後の記録と、技術者向けの文書§2.4の手順5（npm上の承認の前後の確認） | 1 | T1合格 | 0/0 | 無し（Medium 2件・Low 2件はすべて反映。反映の後の再確認はしていない） |
| 2026-12-26 | TODO-107: メインネットの端末での`create`が、送る前にカードの全体を示して必ず確認を求める（`client/cli.ts`・`signingAccount.ts`）と関連文書 | 2 | T1合格 | 0/0 | 無し（ラウンド1のMedium 2件・Low 5件、ラウンド2のLow 2件はすべて反映。端末での質問の自動テストが無いことは内部設計書§9に手での確認の手順を記載）。FR-8の第2段の条件を満たすかは、第2段の着手時に判断する |
| 2026-12-26 | TODO-048: 交信記録と確認応答の詳細設計（`docs/architecture/design-study-log-records.md`）と、手数料・期限の決定の反映（要求仕様書FR-6・決定ログ・前の検討書） | 4 | T1合格 | 0/4→0（ラウンド2で新規1、ラウンド3・4で0） | 無し（各ラウンドのMedium・Lowはすべて反映）。判断事項E1〜E7はユーザーが決定し、ラウンド4でその反映を確認 |
| 2026-12-26 | TODO-048 段階1（交信記録と確認応答の形式・組み立てと検証・状態の判定・ADIFの正規化）と関連文書 | 3 | 合格 | 0件 | 無し（Low 2件は文書の補足で、終了後に反映） |

## 9. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | 体制改善（ディレクター4名体制）に伴い、`qa-critic`の観点に「外部仕様・プロトコルへの適合性」を追加（`.claude/agents/qa-critic.md`参照） |
| 0.3.0 | 2026-09-13 | コーディングスタイル方針の決定に伴い、`qa-critic`の観点に「Idiomatic style & effective language use」を追加（`.claude/agents/qa-critic.md`参照）。ESLint/Prettierによる機械的強制と併用する（[内部設計書 §11](../internal-design/internal-design.md#11-コーディングスタイル方針)参照） |
| 0.4.0 | 2026-09-13 | §6に「記録のタイミングに関する原則」を追加。`security-critic`ラウンド2で、再レビュー結果を実際の受領前に記録してしまっていた事例が指摘されたため |
| 0.5.0 | 2026-09-22 | サーバー・クライアント間認証・アカウントレジストリ実装（TODO-028）の`qa-critic`レビュー（2ラウンド、T1合格）の結果を§8に記録 |
| 0.6.0 | 2026-09-22 | DXペディション向け項目追加の`qa-critic`レビュー（2ラウンド、Critical 1件発見・即時解消、T1合格）の結果を§8に記録 |
| 0.7.0 | 2026-10-08 | R7・R8対応（TODO-015・TODO-016）の`qa-critic`レビュー（3ラウンド、T1合格）の結果を§8に記録 |
| 0.8.0 | 2026-10-09 | R9対応（TODO-032）の`qa-critic`レビュー（3ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.9.0 | 2026-10-09 | TODO-040の`qa-critic`レビュー（3ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.10.0 | 2026-10-10 | TODO-042（英語のドキュメント）の`qa-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.11.0 | 2026-10-10 | TODO-031（閲覧用のWebページ）の`qa-critic`レビュー（2ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.12.0 | 2026-10-25 | 依存パッケージの脆弱性対応の`qa-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.13.0 | 2026-10-25 | 目的適合性の課題への対応の`qa-critic`レビュー（3ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.14.0 | 2026-11-13 | TODO-051の記録とCLIの単独パッケージの`qa-critic`レビュー（(a) 2ラウンド、(b) 3ラウンド、High各1件を発見・解消、T1合格）の結果を§8に記録 |
| 0.15.0 | 2026-11-14 | ログ照合による一括確認とコールサインの対応表の設計検討書の`qa-critic`レビュー（2ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.16.0 | 2026-11-14 | 判断事項D1〜D4の決定の記録の`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.17.0 | 2026-11-14 | コールサインの対応表の第1段階の実装の`qa-critic`レビュー（3ラウンド、Critical 1件・High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.18.0 | 2026-11-15 | 公開前の全文書の点検・更新、承認期限の運用ルール（G3）とCLIの案内の`qa-critic`レビュー（7ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.19.0 | 2026-11-15 | 公開基準G4の全体レビュー（`qa-critic`、3ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.20.0 | 2026-11-22 | 公開前の小さな修正（バッチA）の`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.21.0 | 2026-11-22 | TODO-058（バッチB）の`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.22.0 | 2026-11-22 | TODO-059/060 (4)（バッチC）とTODO-062（バッチD）の`qa-critic`レビューの結果を§8に記録 |
| 0.23.0 | 2026-11-22 | TODO-023（バッチE）ほかの`qa-critic`レビュー（3ラウンド、High 3件発見・解消、T1合格）の結果を§8に記録 |
| 0.24.0 | 2026-11-22 | TODO-029・TODO-044の`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.25.0 | 2026-11-22 | TODO-044の残りの`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.26.0 | 2026-11-23 | TODO-064の`qa-critic`レビュー（2ラウンド、Critical/High無し、T1合格）の結果を§8に記録 |
| 0.27.0 | 2026-11-25 | TODO-066の設計検討書の`qa-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.28.0 | 2026-11-25 | TODO-066のD8の(2)の文書の`qa-critic`レビュー（3ラウンド、High 4件発見・解消、T1合格）の結果を§8に記録 |
| 0.29.0 | 2026-11-26 | TODO-066のD8の(3)のテストの`qa-critic`レビュー（3ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.30.0 | 2026-11-26 | TODO-066のD8の(4)の`qa-critic`レビュー（3ラウンド、Critical/High無し、T1合格）の結果を§8に記録 |
| 0.31.0 | 2026-11-27 | §3の対象範囲に`client/`・`web/`・`scripts/`・`.github/`と利用者・開発者向けの文書を加えた。§8に記録の行を移した（§9に誤って置いていた3行）。2026-11-27の公開前のQA（4ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.32.0 | 2026-11-28 | 外部からのPRを受け付けない方針の変更の`qa-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.33.0 | 2026-11-29 | §3の対象範囲に、パッケージの設定情報と版（`package.json`の2つのファイルと`CHANGELOG.md`）の一致と、文書が読み手に求める操作が実行できることを加えた（ルートの`1.0.0`と`CHANGELOG.md`の不在、版を表示できないのに版を求める`CONTRIBUTING.md`を、別のエージェントの点検まで見逃したため）。§5に、後に回す指摘はユーザーに一覧で示して判断を求めることを追加。§9に誤って置いていた記録の行2つを§8に移し、2026-11-29のレビューの結果を§8に記録 |
| 0.34.0 | 2026-11-29 | リポジトリの公開の反映の`qa-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.35.0 | 2026-11-29 | Issueの仕分けの体制の`qa-critic`レビュー（3ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.36.0 | 2026-12-06 | §3の、ルートの`package.json`には`author`が無いという誤りを訂正。エージェントの指示の点検による修正の`qa-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.37.0 | 2026-12-06 | §8に`CLAUDE.md`の縮小のQAの記録を追加 |
| 0.38.0 | 2026-12-06 | §8にTODO-068の(1)〜(5)のQAの記録を追加 |
| 0.39.0 | 2026-12-06 | §8にTODO-080のQAの記録を追加 |
| 0.40.0 | 2026-12-06 | §8にTODO-080の反映の点検の記録を追加 |
| 0.41.0 | 2026-12-06 | §8の2026-11-15の記録（TODO-054・055）は、追加したとき（c57face）に版と変更履歴を更新していなかったため、ここで記録する（行の内容は変えない）。TODO-069の残りのQAの記録を§8に追加 |
| 0.42.0 | 2026-12-06 | §8にTODO-082のQAの記録を追加 |
| 0.43.0 | 2026-12-06 | §8にTODO-083のQAの記録を追加 |
| 0.44.0 | 2026-12-06 | §7を、変更の区分（A〜F）によるレビューの要否と範囲に改めた（TODO-084）。§8にTODO-084のQAの記録を追加 |
| 0.44.1 | 2026-12-06 | §8に記録のコマンドと版の規則の参照を追加（TODO-085）。§8にTODO-085のQAの記録を追加 |
| 0.45.0 | 2026-12-07 | Low 2件: `--jq`・`--template`の禁止がIssueの項目だけ→PRの項目にも、PRが500件を超えると黙って落ちる→triagerが不完全と報告→解消 |
| 0.46.0 | 2026-12-07 | Medium 2件→解消: 保持時間の上限の記述（TTLの3倍弱まで）、壁時計が進んだ後に戻ると組を早く忘れる→世代ごとの最後の記録時刻で判定。Low 4件→解消 |
| 0.47.0 | 2026-12-07 | 1回目: High 1・Medium 3・Low 3。2回目: Medium 1・Low 3（429の表、設定の下限、Retry-After）。3回目: Low 1（observationの警告の文言）。追加の回: 指摘なし |
| 0.48.0 | 2026-12-08 | 1回目: Low 2。2回目: Low 1（§7の結果の一覧）。3回目: Low 2（有効でない鍵の上限、一時ディレクトリ）。追加の回（ユーザーの承認）: Low 2 |
| 0.49.0 | 2026-12-08 | R1: Medium, the cache missed host-suspend time (now wall + monotonic), Low, test did not prove caching. R2: Low, test step passed without the monotonic check; Low, JSDoc detached from getDeadlineLimits. R3: confirmed fixes |
| 0.50.0 | 2026-12-08 | R1: Medium, drift test checked only the union of flags (now per command against the usage text); Lows: attest usage lines incomplete, types. R2: Low, a dash-leading --submission-file broke the resubmit hint (dash-leading values now refused). R3: confirmed |
| 0.51.0 | 2026-12-08 | R1: Medium, the documented Docker run always warns unexplained (now explained in 2.2 and in the warning); Lows: internal design, loopback list, wording. R2: Low, unsigned requests pass without a log line (wording fixed); Low accepted |
| 0.52.0 | 2026-12-08 | R1: Lows (chain.ts dropped detail, large error bodies lost the excerpt, wording, tests, docs). R2: Medium, no operator guidance that SYMBOL_NODE_URL must not redirect (technical guide 2.3/4.3); Lows: relay classification after the 401/407 remap (nodeStatus), 5xx passthrough documented, more invisible characters, a test that node values are not quoted. R3: confirmed |
| 0.53.0 | 2026-12-08 | R1: Medium, the todo overview still listed TODO-070 as open; Lows: doubled dates in notes, decision-log reason overstated the protection. R2: Lows, TODO-094 missing from the overview chain, README.ja.md not named (fixed) |
| 0.54.0 | 2026-12-08 | R1: High, npm audit signatures does not check the repository or workflow, nor the CLI installed from a tgz (removed); Mediums: placeholders without provenance, pinning vs fixes, per-version page. R2: Medium, the Provenance section shows no ref row (now source commit + tag pointing to it). R3: Low, line wrapping (fixed) |
| 0.55.0 | 2026-12-13 | R1（レジストリから取得する形）: High 1件（security-critic の評価の前にTODO-068を完了にした）→評価を実施して記録。Medium 3件（R5の状態、コメント、文書の保護の記述）を修正。R2: Medium 2件・Low 4件、取得する形の取りやめで対象が無くなった。R3（代わりのパッケージの形）: Medium 2件（決定ログが2026-12-01に採らなかった案を改めて採ることを明記していない、MCPの権限の確認が.wasmに依存）・Low 4件を修正 |
| 0.56.0 | 2026-12-19 | 外部でリポジトリが更新されたときの運用原則を追加（TODO-095）。ラウンド1: High 2件（PRの差分の`git diff`が何も示さない、`git pull --ff-only`が見ていないコミットを取り込み失敗時の手順が無い）、Medium 4件（このレビュー自体のセキュリティレビュー、§7の項目と§7.1の食い違い・依存の更新の区分、Dependabotの作者の確認とPRの文章、決定ログの指摘の出どころ、skill・hooks:installへの参照）。ユーザーの判断で原則を厳しくして書き直した（取り込む前のレビュー、確かめたSHAだけを`git merge --ff-only`、ロックファイルだけの更新は`security-critic`だけ）。ラウンド2〜4: Critical/High無し。Medium（`%G?`は手元のgpgでGitHubの検証でない→`gh api`の`verification`、`HEAD <SHA>`の2点の差分→3点、手元でpullした後のレビューの範囲、`git log --name-status`はマージの変更を示さない、`git reflog`の`%gs`は外部の件名を含む、pullの後の4の残り）はすべて直した。採らなかったLow: `gh pr view`への`--jq`（Issue triageの規則が禁じる）、README・CONTRIBUTINGの文言 |
| 0.57.0 | 2026-12-19 | R1: 3 Medium (SECURITY.md takeover wording, R12 overclaim, TODO-052 old flow) fixed, Lows fixed; R2: all resolved, 3 Low |
| 0.58.0 | 2026-12-19 | R1: 6 Medium (hard-coded version example, internal design §6.9, failure paragraph, unpublished-version route, README command form, post-publication text) and 7 Low fixed or recorded; R2: all resolved, 1 Medium + 1 Low fixed |
| 0.59.0 | 2026-12-20 | Smoke test greps the exact-version hint; comment reworded per Low |
| 0.60.0 | 2026-12-20 | Follows tech guide 2.4 step 4; Low (0.0.0 placeholder) fixed |
| 0.61.0 | 2026-12-20 | Published-state wording; .tgz route uses npx --no-install symqsl@<version>; TODO-066 note for the MCP example |
| 0.62.0 | 2026-12-20 | Decision logged in charter; architecture history row fixed |
| 0.63.0 | 2026-12-20 | Guard also asserts in afterAll; live config includes **/*.live.test.ts; testnet-reset note |
| 0.64.0 | 2026-12-20 | 利用者ガイド§5追記、CLI単位のテスト追加、リダイレクトの説明を追加 |
| 0.65.0 | 2026-12-20 | 中止の行の拒否・テスト3件・コマンドの一覧を追加 |
| 0.66.0 | 2026-12-20 | 内容のSHA-256での比較、ディレクトリの条件、§4への追加、文書の書き方 |
| 0.67.0 | 2026-12-25 | TODO-023 (3)のレビューを記録 |
| 0.68.0 | 2026-12-25 | TODO-099（npmに新しい版を公開する基準）のQA記録を追加 |
| 0.69.0 | 2026-12-25 | TODO-072（`get`による承認済みのカードの署名の検証）のQA記録を追加 |
| 0.70.0 | 2026-12-25 | 0.2.0の公開の準備（TODO-101・102）のQA記録を追加 |
| 0.71.0 | 2026-12-26 | TODO-067のQAの結果を記録 |
| 0.72.0 | 2026-12-26 | TODO-105の計画書・調査資料のQAの結果を記録 |
| 0.73.0 | 2026-12-26 | TODO-073・TODO-079のQAの結果を記録 |
| 0.74.0 | 2026-12-26 | DependabotのPR #15〜#17と続く変更のQAの結果を記録 |
| 0.75.0 | 2026-12-26 | DependabotのPR #18の確認の結果を記録 |
| 0.76.0 | 2026-12-26 | 0.3.0の公開前のQAの結果を記録 |
| 0.77.0 | 2026-12-26 | 0.3.0の公開の後の文書のQAの結果を記録 |
| 0.78.0 | 2026-12-26 | TODO-107のQAの結果を記録 |
| 0.79.0 | 2026-12-26 | TODO-048の詳細設計のQAの結果を記録 |
| 0.80.0 | 2026-12-26 | TODO-048 段階1のQAの記録を追加 |
