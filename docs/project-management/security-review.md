# セキュリティレビュープロセス

| 項目 | 内容 |
|---|---|
| 文書種別 | プロジェクト管理文書（セキュリティレビュープロセス） |
| バージョン | 0.23.0 |
| 最終更新日 | 2026-11-26 |
| 対象システム | symqsl |

## 1. 目的

[品質保証プロセス](quality-assurance.md)（`qa-critic`）は「正しく動くか」を独立した立場で検証するが、「悪意ある入力・悪意あるネットワーク環境・悪意あるローカル環境で何が起きるか」というアドバーサリー（敵対的）な視点は、正当性検証とは異なる専門的な観点を要する。symqslは秘密鍵の取り扱い（`client/`）とSYMBOLブロックチェーン上の資金（ハッシュロック）を扱うため、この観点を独立したサブエージェント（`security-critic`）による専任レビューとして分離する。

## 2. 品質保証プロセスとの違い

| | [品質保証プロセス](quality-assurance.md) | セキュリティレビュープロセス（本文書） |
|---|---|---|
| 評価対象 | コード・プロジェクト文書の正当性・整合性 | 悪用可能性（秘密鍵漏えい、資金喪失、サプライチェーンリスク等） |
| 前提とする視点 | 善意の実装者が作り込みうるバグ | 悪意ある攻撃者・悪意ある入力 |
| 出力形式 | 重大度付きの指摘一覧＋PASS/FAILに相当する終了条件 | 同左（`security-critic`も同じ終了条件の枠組みを使う） |
| 実施頻度 | コード・文書に実質的な変更があった単位ごと | 秘密鍵・署名・APIバリデーションに触れる変更のたび、および公開判断のタイミング |

## 3. 登場人物

| 役割 | 実体 | 責務 |
|---|---|---|
| メインエージェント | このプロジェクトの作業を行うClaude Codeエージェント | 実装、批評のトリアージ（採否判断）、修正の実施 |
| セキュリティクリティック | サブエージェント `security-critic`（`.claude/agents/security-critic.md`） | コードを独立した立場でアドバーサリーに批判的にレビューし、指摘を返す。ファイルの編集は行わない（読み取り専用） |
| ユーザー | プロジェクトオーナー | 終了条件に達しても解消しない指摘・意見の相違について最終判断を行う |

セキュリティクリティックは**必ず「fork」ではなく独立したサブエージェントとして起動する**。メインエージェントの文脈やこれまでの判断をそのまま引き継ぐと、批評が甘くなり独立性が失われるため。

## 4. 対象範囲

- `client/`（秘密鍵の読み取り・トランザクションの構築・署名）
- `src/routes/`（ネットワーク越しに受け付ける入力の検証）
- 依存パッケージの追加・更新（サプライチェーンリスクの観点のみ）
- ハッシュロック（資金）に関わる設計判断

## 5. 重大度分類

`.claude/agents/security-critic.md`で定義される基準を正本とする。要点:

| 重大度 | 定義 |
|---|---|
| Critical | 現実的な攻撃者の労力で今すぐ悪用可能。鍵・資金の喪失、不正なトランザクション中継、リモートのリソース枯渇につながる |
| High | 現実的な条件下で悪用可能、またはメインネット移行時にCriticalへ転化する設計上のギャップ |
| Medium | 実害の範囲が限定的、または起こりにくい前提条件を要する現実の弱点 |
| Low | 悪用経路の無い防御的多層化・堅牢化の提案 |

## 6. サイクルの流れ・終了条件

[品質保証プロセス](quality-assurance.md)の§5・§6（T1〜T4）と同一の枠組みをそのまま適用する。相違点は評価者が`security-critic`である点のみ。T1（Critical/High指摘0件）到達で合格とし、8節の実施記録に結果を記録する。T2〜T4で打ち切った場合は、メインエージェントが自己判断で完了を宣言せず、必ずユーザーに状況を提示する。

## 7. いつ実施するか

- 秘密鍵の読み取り・署名・トランザクション構築に関わるコード（`client/facade.ts`・`client/transactionBuilder.ts`・`client/keyInput.ts`）を変更したとき
- `src/routes/`（ネットワーク越しの入力検証）を変更したとき
- 新規依存パッケージを追加、または既存依存パッケージを更新したとき（サプライチェーン観点のみの軽量レビューでよい）
- [プロジェクト管理文書 7章「GitHubリポジトリの公開基準」](project-charter.md#7-githubリポジトリの公開基準)における公開判断のタイミング（G6として追加）
- ユーザーから明示的にセキュリティレビューの実施を求められた場合

些細な1行修正のたびに毎回実施する必要はない。

## 8. 実施記録

| 日付 | 対象範囲 | ラウンド数 | 結果 | Critical/High（発見→解消） | 未解消・エスカレーション |
|---|---|---|---|---|---|
| 2026-09-13 | `client/`（鍵取り扱い・署名）、`src/routes/`（入力検証）、ハッシュロック設計、依存パッケージのサプライチェーン。`security-critic`を初めて実際に起動して実施（TODO-011） | 2 | ラウンド1: Critical 1件（`buildQslAggregateBonded`が単一の埋め込み転送のみで構成され、相手局のコサインがSYMBOLプロトコル上構造的に必須になっていなかった。R6として記録）とHigh 2件（`POST /qsl`の未検証中継によるリソース枯渇の可能性／CLIが手数料・ハッシュロック量を無検証で使用。R7・R8として記録）とMedium 1件（不正な秘密鍵入力時、SDKのエラーメッセージに鍵の断片が漏れうる）・Low 2件（ADIFパースでの`__proto__`キー代入パターン／`express.json()`のボディサイズ上限未設定）を発見。Criticalは即時修正（`client/transactionBuilder.ts`に相手局署名の確認応答転送を追加、`client/transactionBuilder.test.ts`で構造を検証）。ラウンド1のMedium/Low 3件は`todo/`（TODO-020・TODO-021・TODO-022）に登録し対応は別途行う。ラウンド2（再レビュー）: Critical 1件をfirst principlesから再検証・新規テストを実行した上でResolvedと確認。新たにMedium 1件（メインエージェントが、実際のラウンド2レポート受領前に本記録へ「Resolved確認」と先回りして記録していた。QAループの独立性を損なう手順上の問題として指摘。[品質保証プロセス§6](quality-assurance.md#6-終了条件)に再発防止の原則を追記）とLow 2件（`extractQslData`にfixtureベースの単体テストが無かった→即時追加、`src/qsl/qslService.test.ts`／コールサインと公開鍵の対応は暗号学的に検証されない、という既存の信頼モデルの再確認）を発見 | 1件→0件（Critical 1件を即時修正しラウンド2で解消を確認。High 2件は未解消のまま） | **T1（Critical/High 0件）には未到達**（High 2件が残存）。ただしHigh 2件はテストネット限定の現フェーズでは実害が無く、ユーザーの事前承認のもと`todo/`（TODO-015・TODO-016）で継続管理する方針とし、Criticalの解消をもって本ラウンドは終了とする。ラウンド2のMedium 1件は品質保証プロセス文書の改訂で対応済み、Low 2件は`qslService.test.ts`追加で1件対応・1件は記録のみ。TODO-011は完了 |
| 2026-09-17 | 上記ラウンド1のMedium 1件・Low 2件（TODO-020・TODO-021・TODO-022）の修正確認。対象: `client/transactionBuilder.ts`・`client/keyInput.ts`・`client/adif.ts`・`src/app.ts`と、新規/追加テスト（`client/transactionBuilder.test.ts`・`client/keyInput.test.ts`・`client/adif.test.ts`・`src/app.test.ts`） | 1（再レビュー不要） | `accountFromPrivateKey`をtry/catchで包み汎用エラーに置き換え（`hexToUint8`が実際に鍵断片を含む例外を投げることをSDKソースで確認した上でResolvedと判定）／`keyInput.ts`の環境変数読み取りに`.trim()`追加／ADIFレコードを`Object.create(null)`化（既存の全利用箇所がプロトタイプ非依存のプロパティアクセスのみであることを確認）／`express.json({ limit: '20kb' })`（実際に最悪ケースに近いQSLペイロードを構築し約3.5KBで20KBに対し十分な余裕があることを実測で確認）。Medium 1件・Low 2件全てResolved、新規指摘なし | 0件→0件（対象はもとよりMedium/Lowのみ） | なし。T1相当（Critical/High 0件、かつ対象の全指摘がResolved）に到達したため合格。TODO-020・TODO-021・TODO-022は完了 |
| 2026-09-22 | サーバー・クライアント間認証（RFC 9421サブセット）とアカウントレジストリの実装（TODO-028）。対象: `src/http/`・`src/auth/`・`src/routes/accounts.ts`・`src/routes/httpErrors.ts`・`src/routes/qsl.ts`・`src/app.ts`・`client/httpSignature.ts`・`client/apiClient.ts`・`client/cli.ts`（新規`register`サブコマンド） | 2 | ラウンド1: High 2件（`POST /accounts/:challengeId/confirm`にレート制限が無く、認証不要のまま実質無制限にSQLite・Ed25519検証コストを消費できた／`registration_challenges`の期限切れ行を削除する仕組みが無く、`POST /accounts`の継続的な呼び出しでSQLiteファイルが再起動をまたいで無制限に肥大化しえた）、Medium 2件（`FixedWindowRateLimiter`のMapが掃除されず、送信元IPを使い捨てる攻撃者がプロセスメモリを無制限に消費できた／`requestVerifier.ts`でnonceの使用済み記録を署名検証より先に行っており、経路上の観測者が偽署名で正規リクエストのnonceを先に消費させる妨害が可能だった）、Low 2件（`/qsl`と`/accounts`でレート制限インスタンスを共有しており設計文書の「別予算」と実装が乖離／アカウント登録チャレンジのnonce署名にドメイン分離プレフィックスが無い）を発見。High 2件・Medium 2件・Low 1件（レート制限インスタンス分離）を即時修正し、各修正に回帰テストを追加（`src/routes/accounts.test.ts`・`src/auth/accountRegistry.test.ts`・`src/auth/rateLimiter.test.ts`・`src/auth/requestVerifier.test.ts`・`src/auth/nonceCache.test.ts`）。Low 1件（ドメイン分離プレフィックス）は現状衝突経路が無いことを確認した上で意図的に見送り。ラウンド2（再レビュー）: ラウンド1の6件すべてを独立に再検証しResolvedと確認した一方、Medium 1件を新規発見（`FixedWindowRateLimiter`の掃除を毎呼び出しで全件走査する実装にしたため、無制限メモリ消費という元の問題を、多数の送信元IPを使うだけでイベントループを専有するO(n²)のCPU消費DoSへ質的に悪化させていた）。掃除頻度を`windowMs`につき最大1回に制限するよう即時修正（`src/auth/rateLimiter.ts`） | 2件→0件（High 2件はラウンド1で即時修正、ラウンド2でResolved確認） | なし。T1（Critical/High 0件）に到達したため合格。ラウンド2で新規発見したMedium 1件も即時修正済み（別ラウンドでの再検証は、修正内容が機械的に検証可能な軽微な変更のため省略）。TODO-028は完了 |
| 2026-10-08 | `POST /qsl`のリソース枯渇対策（R7・TODO-015）とCLIの支出上限チェック（R8・TODO-016）。対象: `src/symbol/transactionPayload.ts`・`src/symbol/networkInfo.ts`・`src/symbol/restClient.ts`・`src/qsl/qslService.ts`・`src/routes/qsl.ts`・`src/routes/concurrencyLimiter.ts`・`src/routes/httpErrors.ts`・`src/app.ts`・`src/config.ts`・`client/spendingLimits.ts`・`client/cli.ts`・`client/transactionBuilder.ts`と各テスト、関連文書。コミット2dea83f→480a2c6→66e57cd | 3 | ラウンド1: High 2件・Medium 1件・Low 2件。ラウンド2: Medium 1件・Low 2件（今回の変更によるCritical/Highは0件）。ラウンド3: Medium 1件（既存の問題）・Low 2件、今回の差分によるCritical/High 0件でT1合格 | High 2件発見→1件解消（1つのアカウントが同時実行の枠を占有できる問題: 検証を枠の取得前に移し、処理中の同一申請の再送を409で拒否し、署名者ごとの上限を追加）。残る1件（`approve`が承認対象の中身を確認せずにコサインする、既存の問題）は外部設計の判断が必要なため、リスクR9・[TODO-032](../../todo/TODO.md)として登録し、ユーザーにエスカレーション | R9（High、既存）はユーザー判断待ち。Medium・Lowは修正済み、または以下に登録: ハッシュロックのアナウンス直後の404による中継中断（既存、Medium）→TODO-034、`POST /qsl`検証前のノード問い合わせ・`HASH_LOCK_AMOUNT_XYM`未検証（Low）→TODO-035。サーバーがハッシュロックのパラメータを広告値と照合しない（ラウンド1のLow）はラウンド2で実装 |
| 2026-10-09 | 承認前の内容確認（R9・TODO-032）。対象: `src/qsl/qslService.ts`（`getPendingQslCard`・`waitForConfirmation`）・`src/qsl/message.ts`（`decodeQslMessageStrict`・`assertApprovableQslCardData`）・`src/qsl/types.ts`・`src/routes/qsl.ts`・`src/symbol/restClient.ts`・`client/transactionBuilder.ts`（`verifyPendingQslCard`・`createQslAggregate`）・`client/cli.ts`・`client/apiClient.ts`・`client/displaySafe.ts`と各テスト、関連文書。コミット14aa8cf→ae9a3c4→b21b66d | 3 | ラウンド1: Medium 1件・Low 4件。ラウンド2: Medium 3件・Low 2件。ラウンド3: Medium 2件・Low 3件。全ラウンドでCritical/High 0件、T1合格。資金面（承認局に、自局宛てのQSLカード以外へ署名させること）は、悪意ある発行局・サーバー・ノードのいずれによっても不可能と判定 | 0件（R9自体はこのレビューの対象となった修正で解消） | Medium・Lowは各ラウンドで修正済み、または以下に登録: メッセージのサイズ上限の未検証（Medium）→TODO-037、確定待ち中の5xx・通信エラーによる中断（Medium）→TODO-038、ハッシュロック確定後の中継失敗（ラウンド2のMedium）→TODO-036、エラー出力の改行・`get`出力のエスケープ・GET系のレート制限（Low）→TODO-035 |
| 2026-10-09 | 承認期限の延長と自分宛ての承認待ち一覧（TODO-040）。対象: `client/transactionBuilder.ts`（`approvalWindowHours`）・`client/cli.ts`（`pending`）・`client/spendingLimits.ts`・`src/symbol/networkInfo.ts`（`getDeadlineLimits`・`getNetworkTimeMs`）・`src/symbol/restClient.ts`・`src/symbol/transactionPayload.ts`・`src/qsl/qslService.ts`（期限の事前検証、`listPendingQslCards`）・`src/routes/qsl.ts`・`src/routes/validation.ts`・`src/app.ts`・`src/config.ts`と各テスト、関連文書。コミット4accd40→3164b2a→f286eb6 | 3 | ラウンド1: Medium 4件・Low 3件。ラウンド2: Medium 1件・Low 5件。ラウンド3: Medium 1件・Low 1件。全ラウンドでCritical/High 0件、T1合格 | 0件 | ラウンド1・2のMedium（期限の上限のハードコード、一覧APIによるノードへの負荷の増幅、20件の打ち切りの無通知、`pending`の出力の未エスケープ、全体の呼び出し回数の上限の欠如）は修正済み。ラウンド3のMedium（1つの接続元で一覧APIのサーバー全体の枠を使い切れる。ラウンド2の修正で生じた）→[TODO-043](../../todo/TODO.md)、期限の余裕の比例化（Low）→TODO-035 (9) |
| 2026-10-10 | 閲覧用のWebページ（TODO-031）。対象: 新規`web/`（`app.js`・`display.js`・`index.html`）・`src/app.ts`（CSP等のヘッダー、静的配信）・`src/config.ts`（`WEB_UI_ENABLED`）・`src/qsl/qslService.ts`（`getQslCard`の読み取り経路）。コミット692a5ff→e9ea491→c3c4ff1 | 2 | ラウンド1: **High 1件**（`GET /qsl/:hash`が確定済みトランザクションの形も承認者も確かめずに「承認済み」と答えており、1つのアカウントだけで、QSLカード風の転送を1本含むアグリゲート〔コンプリートを含む〕を確定させれば「承認済み」と表示させられた）。`extractConfirmedQslCard`で`createQslAggregate`と同じ形〔アグリゲートボンデッド、モザイクを送らない2本の転送、発行局→承認局のアドレスへのQSLデータ、承認局→発行局のアドレスへの受領確認、承認局≠発行局〕を確かめ、違えば409とし、2つのアカウントの公開鍵を返すよう修正（アドレスは`node:crypto`で算出し、`symbol-sdk`と照合するテストを追加）。Medium 1件（アカウントの識別情報を表示していない）、Low 5件（一覧の見出し、`WEB_UI_ENABLED`の解釈、ヘッダーが静的ファイルだけ、改行のエスケープ、TLS・フィッシングの注意）も全て修正。ラウンド2: Critical/High 0件でT1合格。Low 2件（復号できない・型の違うメッセージが502または型違いの`data`になる、テストのコメントが未確認の前提を事実として書いていた）を修正 | 1件→1件 | なし。正規のカードが409にならないことの前提（ノードの応答のJSON形式）は[TODO-002](../../todo/TODO.md)の(11)で実地確認する |
| 2026-10-25 | 依存パッケージの脆弱性対応（`npm audit fix`、`package-lock.json`のみ）。本番の依存: `proxy-addr` 2.0.7→2.0.8（Critical、GHSA-jqcg-44mw-7w3h）、`body-parser` 2.3.0→2.4.0（High、GHSA-27r3-jxmh-p828）、`qs` 6.16.0→6.16.1。開発用の依存: `vitest` 5.0.5、`vite` 8.3.5ほか。コミットca8b89b→37938a6 | 1 | Critical/High 0件でT1合格。更新の妥当性（取得元がすべて`registry.npmjs.org`、ハッシュがsha512、新規パッケージ無し、ライセンスは許容的なまま）を確認。2件の本番の脆弱性の関連性: `proxy-addr`は`TRUST_PROXY`にサブネットを設定した場合だけ影響（既定の未設定と段数指定は対象外）、`body-parser`は`express.json`が圧縮された本文を展開する既定の設定のため到達可能だった。どちらも更新で解消。Low 4件: (1) 異なるnpmで作り直したため`package-lock.json`から`libc`の情報が消えた→npm 11で復元。(2) `bitcore-lib`系が将来使われるのを防ぐ仕組みが無い→`Bip32`のインポートをESLintで禁止。(3) 正規のクライアントが送らない圧縮された本文を受け付けていた→`inflate: false`で`415`とし、外部設計書（日英）に記載、テストを追加。(4) CLIの利用者の端末に開発用ツール一式が入る→`npm ci --ignore-scripts`を文書化し、[TODO-047](../../todo/TODO.md)で追跡 | 0件 | 残る`symbol-sdk`経由の`bn.js`・`elliptic`（低1・中4、到達経路無し、サーバーには含まれない）はリスクを受け入れ、[TODO-046](../../todo/TODO.md)で追跡 |
| 2026-10-25 | 目的適合性の課題（A1・A4〜A7）への対応。対象: `src/qsl/qslService.ts`（事前検証の15項目、`assertQslAggregateShape`、再送の判定、中継）・`src/symbol/transactionPayload.ts`（`embeddedTransactions`）・`src/symbol/networkInfo.ts`・`src/routes/qsl.ts`・`client/cli.ts`（`--network`・保存・`resubmit`）・`client/transactionBuilder.ts`・`client/spendingLimits.ts`・`client/submissionFile.ts`。コミットb359400→e1cf4d0→8950c95→2e0792d→80ce7bc→（本記録のコミット） | 3 | ラウンド1: **High 2件**（(1) 新設したアグリゲートの手数料の確認もクライアントの手数料も、後から付く承認者のコサインを含めておらず、承認されても確定せずにハッシュロック量を失いうる→クライアントはコサイン1件分を含めて計算し、サーバーも同じ基準で判定。TODO-033を完了。(2) ハッシュロックのアナウンス後にサーバーが`4xx`を返す経路があり、CLIが再送用のファイルを削除していた→アナウンス後の失敗はすべて`502`とし、CLIは失敗時に必ずファイルを残す）、Medium 1件（埋め込みトランザクションが署名の対象の`transactionsHash`と照合されておらず、署名後に差し替えられた→マークルルートを照合）、Low 4件（バージョン・ネットワークの未照合、局所的な検証の前のノードへの問い合わせ〔TODO-035に追記〕、ファイルの上書き〔`wx`〕、文書）。ラウンド2: Critical/High 0件。Medium 1件（再送で確定済みのハッシュロックを再アナウンスし、失敗と誤報告しうる→再送では再アナウンスも確定待ちもしない）、Low 1件を修正。ラウンド3: Critical/High/Medium 0件でT1合格。Low 2件（別のサーバーからの再アナウンスと確定が重なる場合の誤報告→失敗の報告後に状態を確かめ直す。再送時にこのサーバーの設定や現在の最低手数料でハッシュロックを拒否しうる→確定済みなら確かめない）を修正 | 2件→2件 | なし。局所的な検証の前のノードへの問い合わせは[TODO-035](../../todo/TODO.md)で追跡。ノードの実際の挙動に関する前提は[TODO-002](../../todo/TODO.md)の(12)〜(14)で実地確認する |
| 2026-11-13 | CLIクライアントの単独パッケージ（TODO-047）。対象: `scripts/build-cli-package.mjs`・`packaging/cli/`・`.github/workflows/ci.yml`・`.github/workflows/release-cli.yml`（新設）・`client/cli.ts`・README（日英）・技術者向け文書§2.4。コミット3aca28b→c4b4b17→2040706→8fb48ac→17b3821→（本記録のコミット） | 3 | ラウンド1: **High 1件**（npmの名前`symqsl`が未登録のまま、READMEが秘密鍵を扱う`npx symqsl`を案内しており、第三者の先回り登録で秘密鍵を盗まれうる→公開までは`npx --no-install`、公開後は版を明示する案内に変更し、名前の確保をTODO-052に登録）、Medium 3件（公開手順に2段階認証・来歴証明が無い、間接的な依存が固定されていない〔npm 10は依存先の`npm-shrinkwrap.json`に従わなかったため、リポジトリで試験した版の依存一式を同梱する方式に〕、READMEの例が秘密鍵をコマンド行に打つ形）、Low 3件。ラウンド2: **High 1件**（公開用のOIDCの認証情報が開発用の依存すべてから参照できた→ビルドと公開のジョブを分離し、アクションをコミットのSHAで固定）、Medium 1件（環境とタグの保護が未文書化）、Low 3件。ラウンド3: Critical/High 0件でT1合格。Medium 2件（ビルドジョブの出力を公開ジョブのスクリプトに埋め込んでいた→環境変数で受け取り形式を検査、ビルドジョブで開発用ツールが動く範囲が広い→lint・試験を外す）、Low 2件を修正 | 2件→2件 | なし。名前の確保・環境の保護設定・信頼できる公開元の登録はメンテナーの作業（[TODO-052](../../todo/TODO.md)）。CIからの公開はリポジトリの公開（TODO-006）の後 |
| 2026-11-14 | ログ照合による一括確認とコールサインの対応表の設計検討書（TODO-048・TODO-049・TODO-023、決定前・未実装）: `docs/architecture/design-study-log-matching-and-directory.md`（新設、0.1.0→0.3.0）・`docs/README.md`・`todo/`。（本記録のコミット） | 2 | T1合格 | ラウンド1: **Critical 1件**（証明者が組み立てたアグリゲートへの局の連署に検証が無く、資金の移動やマルチシグの変更を紛れ込ませられた→許された唯一の形で組み立て直してハッシュを照合）、**High 5件**（状態だけで証明済みと表示、「確認済み」がコールサインに結び付かない、自己申告の`fromCallsign`によるなりすましで確認応答させられる、宛先だけの無制限の読み取り、鍵の漏えい・取り消し・再割り当ての時点の扱いが無い→署名による判定と時点での判定、確認の2段階、送り手ごとの検索と1対1の照合、未検証の送り手の分離、取り消しを転送に）。Medium 4件・Low 2件も反映。ラウンド2: Critical/High 0件。Medium 2件（証明者の鍵の漏えい時の遡った取り消し、確認応答の取り消しの鍵の条件・隠蔽・順序）・Low 3件も0.3.0で反映 | なし（取り消しの隠蔽は第1段階では検出できない残余のリスクとして、D2でユーザーの判断を求める） |
| 2026-11-14 | コールサインの対応表の第1段階の実装（TODO-049）: `src/directory/`（新設）・`src/routes/callsigns.ts`（新設）・`src/symbol/{transactionPayload,restClient,address,networkInfo}.ts`・`src/app.ts`・`src/config.ts`・`client/{callsignResolution,knownCallsigns}.ts`（新設）・`client/{cli,apiClient,transactionBuilder}.ts`・外部設計書3.10・3.11節（日英）・内部設計書§6.8・利用者ガイド§3ほか。（本記録のコミット） | 2 | T1合格 | ラウンド1: Critical/High 0件。Medium 2件（S1: 過去に受け入れた鍵から変わった鍵を警告だけで使えた→`--accept-unverified`があっても拒否し、`--recipient-public-key`での明示を求める。S4: `POST /callsigns/claims`が安価な検証の前にノードへ問い合わせた→キャッシュ済みの値だけで形を確かめる段階と、手数料・期限の段階に分け、間にサーバー全体の枠`CALLSIGN_CLAIMS_PER_MINUTE`）、Low 7件（S2: 一覧はサーバーが選ぶこと〔省略・偽造〕を表示と文書に明記、S3: 非ASCII文字の大文字化による検証の回避、S5: 記録ファイルの所有者・権限・書き込み方、S6: 送信前に鍵を記録、S7: `claim`の出力のエスケープとハッシュの照合、S8: フラグの適用範囲、S9: ノードの応答のオブジェクトでない要素で500）をすべて修正。ラウンド2: Critical/High 0件。Medium 3件（鍵の記録の失敗が送信の失敗に見え、やり直しで2つ目のハッシュロックを預けうる→結果を先に表示し、記録の失敗は警告だけに。メインネットで`--accept-unverified`が初回の鍵を人の確認なしに受け入れる→メインネットでは過去に受け入れた鍵の再利用だけに限定。使い捨ての鍵による有効な申告で全体の枠を使い切れる→接続元IP単位の枠を先に。既定値は、同時期の`qa-critic`ラウンド3の指摘により、全体の上限より十分小さい専用の`CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`〔既定3〕とした）、Low 4件（使い方の表示の「警告」、記録ファイルのシンボリックリンクとフォルダの権限〔`O_NOFOLLOW`とファイル記述子での確認〕、`claim`の「申告済み」がサーバーの報告であることの明示、`GET /callsigns/:callsign`の全体の枠を検証の後に）もすべて修正 | 0件→0件 | なし。残余のリスク（申告は未検証であり、悪意のあるサーバーは一覧から申告を省いたり作り出したり、自局の申告を済みと偽って`claim`を妨げたりできる）は、文書と表示で明示したうえで、第三者による証明の段階（設計検討書5章の(3)）まで受け入れる。Windowsでは記録ファイルの所有者・権限の確認が効かない |
| 2026-11-15 | 秘密鍵の伏せ字入力の不具合の修正（TODO-002の実証で発見）。対象: `client/keyInput.ts`・`client/keyInput.test.ts`。readlineの`_writeToOutput`を差し替える方式は、readlineが読み取り開始時に行を消去する制御文字を出すため、入力欄のラベルが実際の端末で消えていた（入力は受け付けていたため、利用者は入力欄の場所が分からず、`create --to-callsign`では直前の確認〔入力が表示される〕に鍵を貼る危険があった）。rawモードでキー入力を自分で読む方式に変更し、キー処理を純粋関数`applyMaskedInput`に分けて単体テストを追加 | 2 | ラウンド1: Critical/High 0件。Medium 1件（標準入力が端末でないとき、伏せられないのに「input hidden」と表示）・Low 3件（入力中に標準入力が終わると、プロミスが解決されず終了コード0で黙って終わる／入力欄を標準出力に出していた／エスケープシーケンスの途中でCtrl-Cが効かない）を修正。ラウンド2: 4件ともResolved。新規Low 1件（後片付けで端末がrawモードの解除を拒むと、例外が捕捉されずに漏れる）を修正 | 0件→0件 | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-11-15 | TODO-054・TODO-055の対応。対象: `client/keyInput.ts`（環境変数の鍵を使ったことの表示）・`client/cli.ts`（`create`の鍵の入力を宛先の解決より前に、送信中のSIGINTの案内、署名するアカウントの表示、`claim`の確定待ち、ADIFの警告）・`client/apiClient.ts`・`client/pollUntil.ts`・`client/adif.ts` | 2 | ラウンド1: Critical/High 0件、Low 5件（確定待ちがサーバー全体の問い合わせの枠を使い、429で誤った助言を出す／悪意のあるサーバーで「Confirmed」と表示されうる／待機が終わらない可能性と応答の大きさの無制限／文字列でない`band`で例外／メインネットで環境変数の鍵を確認なしに使う）。1・2・4と3の待機の打ち切りを修正。ラウンド2: 修正分はResolved。残りのLow 2件（応答の大きさの上限、メインネットでの確認）は[TODO-058](../../todo/TODO.md)の(5)・(3)に記録。表示用の値に`String()`を使うと例外になりうる軽微な点も修正 | 0件→0件 | なし。T1（Critical/High 0件）に到達したため合格 |
| 2026-11-15 | 承認期限の案内のCLIの変更（TODO-060の(1)〜(3)、TODO-059の一部）。対象: `client/approvalNotice.ts`（新設。`create`・`resubmit`の送信の後に、相手局へ転送する依頼文と確かめる日時を表示）・`client/cli.ts`（`get`がサーバーの報告する承認期限を表示）・`client/submissionFile.ts`・`scripts/build-cli-package.mjs`、ラウンド3ではREADMEの承認を頼まれた局向けの節と、依頼文の改訂（リポジトリの複製の手順へのリンク、QSOの要約） | 3 | ラウンド1: Critical/High 0件、Medium 1件（依頼文は相手局のシェルに貼り付けられるのに、サーバーのURLを無加工で載せていた。`$()`・`;`・改行が通る）、Low 6件（`resubmit`のファイルのIDと期限が未検査、`get`の期限がサーバーの値であることが標準出力で分からない、`get`のJSONが未エスケープ、構内のアドレスの判定漏れ、ネットワークの不一致が隠れる、相手局へのコマンドが素の`symqsl`）。すべて修正（URLは厳格な許可リストと手元・構内のアドレスの除外、IDと期限の検査、項目名`serverReportedApprovalDeadlineUtc`、`displaySafe`でのエスケープ等）。ラウンド2: Critical/High 0件、Low 4件（IPv6の角括弧がzshでグロブになる、空の応答で`get`が落ちる、判定漏れ、5桁の年）。すべて修正。ラウンド3: Critical/High 0件、Medium 1件（依頼文のリンクから複製したリポジトリに秘密鍵を入力させる流れで、よく似た偽のリポジトリに鍵を盗まれうる。本物のリポジトリを名指しし、アドレスを自分で確かめるよう促し、リンクではなくアドレスと節の名前で示し、承認にXYMが要らないことを書いた）、Low 3件（READMEの秘密鍵の入力の順序、開発用サーバーがすべてのインタフェースで待ち受ける〔READMEで承認後に止めるよう案内、TODO-061〕、鍵を入力する端末で開発用の依存が動く〔公開後に単独パッケージへ切り替え、TODO-052〕）。T1合格 | 0件 | なし（TODO-061・TODO-052に追跡） |
| 2026-11-15 | 公開基準G6の全体レビュー（TODO-039、リポジトリの公開前）: リポジトリ全体を攻撃者の視点で確認（`client/`の鍵と署名、`src/`の入力検証と中継・受付数の上限、ハッシュロックの資金、依頼文、Web UI、依存パッケージ・CLIの配布物・CI） | 3 | ラウンド1: **Critical 1件**（`register`がサーバーの送った値をそのまま署名するため、悪意のあるサーバーが取引のハッシュを送れば、資金を移す・アカウントを乗っ取る取引への連署を得られる。署名する文を`symqsl-account-registration-v1:<challengeId>:<nonce>`に固定し、形式を厳しく確かめるよう修正）、**High 1件**（署名付きの要求の回数制限が署名者の鍵単位のため、費用のかからない新しい鍵で回避でき、ノードへの問い合わせと中継の枠を使い切れる。接続元単位の上限、ノードに問い合わせる前の検証、サーバー全体の受付数の上限、接続元ごとの同時実行数、連署の署名の検証、参照の上限を追加）、Medium 2件（`create`が202の直後に署名済みファイルを消す／TODO-043）、Low 4件（ADIFを端末にそのまま出力／承認の中継が4項目以外も渡す／CIのアクションのタグ指定・`Dockerfile`のroot実行／既に追跡中の項目）。ラウンド2: Critical/High 0件、Medium 1件（接続元の上限をIPv6の/64で回避でき、サーバー全体の枠を使い切れる。/64でまとめ、参照にサーバー全体の上限を追加）、Low 3件（サーバーの答えだけでファイルの削除を勧める／`401`が接続元の枠を使わない／`POST /qsl`が`payload`以外も渡す）。ラウンド3: Critical/High 0件、Medium 1件（先着順のサーバー全体の枠は、参照の枠が最も安く使い切れる）、Low 2件（/56・/48を持つ者は多くの接続元の枠を得る／`TRUST_PROXY`の誤設定で任意のキーになる。警告の記録とIPv4射影アドレスのすべての表記を追加） | Critical 1件→1件、High 1件→1件 | Mediumの残り（先着順のサーバー全体の枠の公平な配分）はTODO-062に記録。`security-critic`は、TODO-062の範囲を参照・承認待ちの一覧・コールサインの枠に広げ、インターネットに公開するサーバーを立てる前に必ず対応することを条件に、リポジトリの公開を先に行うことを可とした |
| 2026-11-22 | 公開前の小さな修正（バッチA）: 設定の読み込みと検証（`.env`をテストで読まない、`HOST`の既定`127.0.0.1`、Dockerの`ENV HOST=0.0.0.0`）、CLIの出力の偽装の対策（信頼できない文字列の1行化、`displaySafeLine`・`quoted`）、`apiRequest`の時間制限と応答の大きさの上限、TODO-035 (9)の判断 | 2 | 合格（Critical/High無し） | なし | なし（Lowはすべて修正。TODO-035 (9)は、テストネットの実測に基づく残るリスクとして受容し、メインネットの実測をTODO-050の前提にした） |
| 2026-11-22 | TODO-058（バッチB）: 認証の要らない新しい読み取り（`GET /transactions/:hash/status`・`GET /balances/:address`）、サーバーが報告する状態・残高のCLIでの扱い、メインネットで環境変数の鍵を使う`create`の確認、鍵を読む順序 | 2 | 合格（Critical/High無し） | なし | なし（Medium 1件〔端末が無いと、メインネットの確認が黙って省かれる〕は、`--expect-account`が無ければ拒否する形に改めて解消。Lowも修正。ノードのエラーの本文を`restClient`が上限なく読むのは既存の問題として残る） |
| 2026-11-22 | TODO-059・TODO-060 (4)（バッチC）: CLIが書く手元のファイル（送ったカードの記録、`.ics`）、`knownCallsigns.ts`の`ownerOnlyFile.ts`への書き換え、`outbox --prune` | 2 | 合格（Critical/High無し） | なし | なし（Low〔悪意のあるサーバーの「承認済み」で記録を消させうる等〕は、消したIDの表示と注意書き等で修正） |
| 2026-11-22 | TODO-062（バッチD）: サーバー全体の上限の公平な配分 | 2 | 合格（Critical/High無し） | なし | ラウンド1のMedium（/48に32回まで許す設計で、1〜2の/48で作成・承認の上限を使い切れる、残るリスクの数字の過小）は、予約の単位をIPv4のアドレスかIPv6の/48に改め、上限ごとの数字を記載して解消。**残るリスク（予約を使い切るのに、既定値で承認15・作成8のIPv4アドレスか/48。Torで足りる。可用性だけ）を受け入れて、インターネットに公開するサーバーを立ててよいかは、ユーザーの判断待ち**（TODO-062は進行中のまま） |
| 2026-11-22 | TODO-023（バッチE）: 第三者による証明（局が連署する前の組み立て直しと照合、確定した証明・取り消しの検証と判断、`create --to-callsign`の自動の解決、サーバーの形の検証と中継・一覧） | 3 | 合格（Critical/High解消） | High 1件（証明があると、以前に受け入れた鍵からの変更を黙って受け入れていた）→ 拒否するよう修正 | Low 1件を残す（漏えいした証明者の鍵で、局へ100件以上の普通の転送を送ると、その証明者が「確かめられなかった」になる。安全側に倒れ、資金への影響は無い。TODO-023に記録）。確定の高さはサーバーの報告であり、打ち切りの高さは誠実なサーバーに対してだけ働く（設計検討書3.8節、R10に記録） |
| 2026-11-22 | TODO-029: HTTPリクエストの署名対象への`@authority`の追加 | 2 | 合格（Critical/High無し） | なし | なし（Medium〔`PUBLIC_AUTHORITY`が無いと`Host`で照合し、意図的な流用を防げない〕は、`AUTH_MODE=required`では`PUBLIC_AUTHORITY`を必須にし、`from-host`の明示を要する形に改めて解消。Lowも修正） |
| 2026-11-22 | TODO-044: アワードの運営者向けの検証手順書（日英）と、CLIの`get`のネットワークの確認 | 1 | 合格（Critical/High無し） | なし | Medium 3件（`get`は厳密なメッセージの確認をしない、証明はQSOの時点ではなく確定の時点の判断、複合コールサインの接頭部・接尾部は証明の対象外）と、Low（同じコールサイン同士のカード、30日を超える局の鍵の漏えい、打ち切りの高さの選び方、ノードが取り消しを隠しうること、ADIFの出力、ASCIIの紛らわしい文字、`--yes`）は、手順書に明記して利用者に確かめさせる形で対応。`get`での警告・厳密な確認等のコードの改善はTODO-064 |
| 2026-11-23 | TODO-064: 検証する側のための`get`の改善（メッセージの厳密な確認、カードのネットワークの照合、交信日時・接頭部と接尾部・同じ基本のコールサインの注意、証明の時刻の条件、`network`の無いサーバーの拒否） | 1 | 合格（Critical/High無し） | なし | Low 5件を修正: 厳密な確認に失敗したカードで寛容に読んだコールサインを「証明済み」と表示しうる（判断を行わず、警告を繰り返す）、敵対的なサーバーの`data`で`get`が落ちる（厳密に復号したデータだけに注意を適用）、存在しない日付（2月30日等）を受け付ける（`utcInstantMs`）、ネットワークの不一致の前に保存ファイルの削除を案内する（順序を変更）、証明の時刻の条件のコメントの過大な記述。残るリスク（`get`の確かめる値はすべてサーバーの報告）は、検証手順書§3.1・§3.2に記載済み |

## 9. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-13 | 初版作成 |
| 0.2.0 | 2026-09-13 | `security-critic`初回実施（TODO-011）の2ラウンドの結果を記録。ラウンド1のMedium/Low 3件をTODO-020〜022として追跡 |
| 0.3.0 | 2026-09-22 | サーバー・クライアント間認証・アカウントレジストリ実装（TODO-028）の`security-critic`レビュー（2ラウンド、T1合格）の結果を記録 |
| 0.4.0 | 2026-10-08 | R7・R8対応（TODO-015・TODO-016）の`security-critic`レビュー（3ラウンド、T1合格、既存のHigh 1件をR9・TODO-032としてエスカレーション）の結果を§8に記録 |
| 0.5.0 | 2026-10-09 | R9対応（TODO-032）の`security-critic`レビュー（3ラウンド、T1合格）の結果を§8に記録 |
| 0.6.0 | 2026-10-09 | TODO-040の`security-critic`レビュー（3ラウンド、T1合格）の結果を§8に記録 |
| 0.7.0 | 2026-10-10 | TODO-031（閲覧用のWebページ）の`security-critic`レビュー（2ラウンド、High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.8.0 | 2026-10-25 | 依存パッケージの脆弱性対応の`security-critic`レビュー（1ラウンド、T1合格）の結果を§8に記録 |
| 0.9.0 | 2026-10-25 | 目的適合性の課題への対応の`security-critic`レビュー（3ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.10.0 | 2026-11-13 | CLIの単独パッケージの`security-critic`レビュー（3ラウンド、High 2件発見・解消、T1合格）の結果を§8に記録 |
| 0.11.0 | 2026-11-14 | ログ照合による一括確認とコールサインの対応表の設計検討書の`security-critic`レビュー（2ラウンド、Critical 1件・High 5件発見・解消、T1合格）の結果を§8に記録 |
| 0.12.0 | 2026-11-14 | コールサインの対応表の第1段階の実装の`security-critic`レビュー（2ラウンド、Critical/High 0件、T1合格）の結果を§8に記録 |
| 0.13.0 | 2026-11-15 | 承認期限の案内のCLIの変更と、承認を頼まれた局向けの案内の`security-critic`レビュー（3ラウンド、Critical/High 0件、T1合格）の結果を§8に記録 |
| 0.14.0 | 2026-11-15 | 公開基準G6の全体レビュー（`security-critic`、3ラウンド、Critical 1件・High 1件発見・解消、T1合格）の結果を§8に記録 |
| 0.15.0 | 2026-11-22 | 公開前の小さな修正（バッチA）の`security-critic`レビュー（2ラウンド、Critical/High無し）の結果を§8に記録 |
| 0.16.0 | 2026-11-22 | TODO-058（バッチB）の`security-critic`レビュー（2ラウンド、Critical/High無し）の結果を§8に記録 |
| 0.17.0 | 2026-11-22 | TODO-059/060 (4)（バッチC）とTODO-062（バッチD）の`security-critic`レビューの結果を§8に記録 |
| 0.18.0 | 2026-11-22 | TODO-023（バッチE）の`security-critic`レビュー（3ラウンド、High 1件発見・解消）の結果を§8に記録 |
| 0.19.0 | 2026-11-22 | TODO-029の`security-critic`レビュー（2ラウンド、Critical/High無し）の結果を§8に記録 |
| 0.20.0 | 2026-11-22 | TODO-044の検証手順書の`security-critic`レビュー（1ラウンド、Critical/High無し）の結果を§8に記録 |
| 0.21.0 | 2026-11-23 | TODO-064の`security-critic`レビュー（1ラウンド、Critical/High無し）の結果を§8に記録 |
| 0.22.0 | 2026-11-25 | TODO-066の設計の`security-critic`レビュー（2ラウンド、High 3件発見・設計で解消、合格）の結果を§8に記録 |
| 0.23.0 | 2026-11-26 | TODO-066のD8の(4)の`security-critic`レビュー（2ラウンド、Critical/High無し、合格）の結果を§8に記録 |
| 2026-11-25 | TODO-066: CLIクライアントのMCPサーバー機能の設計（未実装。設計検討書・外部設計書6章・内部設計書§6.11・要求仕様書FR-8・R11）。ユーザーの依頼による、5つのサブエージェントの評価の一つ | 2 | 合格（ラウンド2でCritical/High無し） | High 3件: (1) `create`には署名の前の確認の画面が無く、第2段の「AIが作ったコマンドを人が貼り付ける」流れでは、AIが選んだ宛先の鍵・サーバー・ネットワーク・支出の上限がそのまま使われ、明示した鍵がコールサインの手元の記録を黙って書き換えうる → 第2段の条件（案のファイル、決まった形のコマンド、禁止する指定、CLI側でのテストネットの固定、省けない確認の画面）を設計検討書3.1節に定め、記録の書き換えの確認をTODO-067に登録。(2) シェルやファイルの操作の機能を持つホストでは、注入された指示で`attestors add`・`approve --yes`等が実行され、メインネット用の信頼の記録も書き換えられうる → R11と設計検討書に記録し、CLIの対話での確認の強化を[TODO-067](../../todo/TODO.md)とし、MCPの公開の前提にした。(3) MCPの依存の侵害で、MCPのモードを使う利用者の署名するCLIのファイルが書き換えられうる（動的な読み込みでは防げない） → 残余のリスクとしてR11に記録し、権限モデル・同梱するパッケージの許可リスト・取り込まれたコードの点検（[TODO-068](../../todo/TODO.md)）を加えた | ラウンド1のMedium 5件（結果の区分、信頼できない値の置き場所、公開鍵の入力による鍵の貼り付け〔D5の変更案、ユーザーの確認待ち〕、環境変数の名前だけの検査、端末での`--yes`）・Low 3件は解消。ラウンド2のMedium 4件（ESMの読み込みの順序とリポジトリからの起動の経路 → 組み込みモジュールだけの振り分けのモジュールと許可リストの環境変数で子プロセスを起動する2段階の起動、検査の抜けと誤検出、`lookup_callsign`の区分、TODO-067を公開の前提に）とLow 3件（`structuredContent`の判定、判定の文言、権限モデルの限界）も設計に反映した。実装の後に改めてレビューする |
| 2026-11-26 | TODO-066のD8の(4): 承認前の検証（`verifyPendingQslCard`・`createQslAggregate`）と、確定した証明・取り消しの検証の、署名を行わないモジュールへの移動、署名付きの要求の分離、読み取りのコマンドの`client/commands/`への切り出し、`approve`の証明の表示、ESLintの禁止 | 2 | 合格（Critical/High無し） | なし | 移したコードは変わっていないこと、読み取りのモジュールが鍵の読み込み・署名に推移的にも届かないことを、ビルドしたJavaScriptの読み込みのグラフで確かめた。ラウンド1のMedium 3件: (1) 厳密な確認に失敗したカードの証明を判定しない守りが`cli.ts`にしかなかった → `judgeCardAttestations`が`readCard`の結果を受け取り、厳密に復号したコールサインだけを判定し、失敗したカードでは`strictFailed`を返す。(2) `CheckedServer`がコンパイル時だけの確認で、キャスト・使い回し・`judgeCallsign`による迂回ができた → 実行時の確認と有効期限、`judgeCallsign`も`CheckedServer`を受け取る。(3) 結果の文字列が発行局・サーバーの書いた値を含む → MCPの実装（(5)、ユーザーの決定で公開の後）で直すこととし、対象の項目を内部設計書§6.11に記録した（CLIでは出力時にエスケープするため悪用できない）。Low 3件のうち、ESLintの禁止の追加（`cli.js`・`PrivateKey`・`KeyPair`）と読み込みのグラフのテスト（`client/commands/imports.test.ts`）を実施。書き込みの関数がグラフに含まれる点は、MCPの子プロセスの書き込みの禁止（`--permission`）で扱う。ラウンド2のLow 3件（MCPでの60秒の強制、`params`の凍結、`require`の検出）も対応した |
