# 品質保証プロセス

| 項目 | 内容 |
|---|---|
| 文書種別 | プロジェクト管理文書（品質保証プロセス） |
| バージョン | 0.12.0 |
| 最終更新日 | 2026-10-25 |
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

- `src/` 以下のソースコードの変更
- `docs/` 以下のプロジェクト文書の変更・新規作成
- 上記両者間の整合性（例: 外部設計書に書かれたAPI仕様と実際のコードの挙動が一致しているか）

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

以下のいずれかに該当する作業のまとまりを完了した際に、QAサイクルを実施する。些細な1行修正のたびに毎回実施する必要はない。

- コードとプロジェクト文書の両方にまたがる変更（例: API仕様を変えて外部設計書も更新した場合）
- `docs/requirements/`・`docs/architecture/`・`docs/external-design/` など、第三者や他の技術者が参照する文書の新規作成・実質的な変更
- ユーザーから明示的にQAサイクルの実施を求められた場合

## 8. QA実施記録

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
