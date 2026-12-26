# symqsl

[English README](README.md)

SYMBOLブロックチェーンを使って、アマチュア無線局向けのQSLカード情報を作成・承認・保管・参照するREST APIサービス。

QSLカードの一生（作成 → 承認 → 保管 → 参照）を、SYMBOLのアグリゲートボンデッドトランザクション（発行局の署名＋交信相手局のコサインで確定するトランザクション）にそのまま対応させています。詳細な設計は[プロジェクト文書](docs/README.md)を参照してください。

**始める前に（現在の制約と予定）**: QSLカードは、交信相手局が作成からおよそ47時間以内に承認しなければ失効し、発行局が預けたXYM（通常10 XYM。標準のテストネットではテスト用のXYM）は戻りません。この上限はSYMBOLのネットワークの設定（承認待ちのトランザクションは最長48時間）によるもので、symqslの側では延ばせません。拒否・取り消し・期限の延長の操作と、通知の仕組みはありません。発行局は、カードのIDを自分で相手局へ伝える必要があり（`create`が送るための依頼文を表示します）、相手局には、symqslのCLIと、同じネットワークのsymqslのサーバーが必要です（手順は下の「QSLカードの承認を頼まれたら」。自分のパソコンでサーバーを動かせます）。今後の予定（未実装・時期未定）として、各局が自分のログを記録し、相手局が照合して確認する方式（FR-6）を、現在のカードと並ぶ新しい業務フローとして加えます。ハッシュロックも期限も要らない方式です。現在のカードは、その後も有効です。なお、symqslの確認は、LoTW・DXCC等のアワードのクレジットにはなりません。

## セットアップ

```bash
npm ci
cp .env.example .env
npm run dev
```

起動後、ブラウザで http://localhost:3000/ を開くと、閲覧用のWebページ（QSLカードの参照と、このアドレスが関わる承認待ちの一覧。作成・承認はできません）が表示されます（`WEB_UI_ENABLED=false`で無効）。

標準ではSYMBOL **テストネット**に接続します。テスト用のXYMは [テストネットフォーセット](https://testnet.symbol.tools) から取得できます。メインネットは、明示的に指定した場合に限り使えます（サーバーの`SYMBOL_NODE_URL`をメインネットのノードにし、CLIの各コマンドに`--network mainnet`を付けるか、環境変数`SYMQSL_NETWORK=mainnet`を設定します）。実際の価値を持つXYMを使うため、メインネットでの確認（[TODO-050](todo/TODO.md)）が済むまでは試験的な扱いです。テストネットでは、2026-11-15にコールサインの申告→`create --to-callsign`→`approve`→`get`の一連の流れを確認しました（[TODO-002](todo/TODO.md)）。確定したカードの一つ: [A506CED4…73CC](https://testnet.symbol.fyi/transactions/A506CED4165ED3E9F6ED56EB2B2E66A6860E24EF0A58BDE35132B41DA75273CC)。サーバーのノードのネットワークが、指定したネットワークと違う場合、CLIは何も署名しません。

## コマンド

- `npm run dev` — `tsx watch` によるホットリロード開発サーバー
- `npm run build` — `dist/` へのTypeScriptビルド
- `npm start` — ビルド済みサーバーの起動
- `npm run typecheck` — サーバー（`src/`）の型チェックのみ実行
- `npm run typecheck:client` — CLIクライアント（`client/`）の型チェックのみ実行
- `npm test` — vitest によるユニットテスト実行（単体テストは `npm test -- <ファイル名>` のように絞り込み可能）。ネットワークには接続しない
- `npm run test:live` — 実際のSYMBOLテストネットのノードが、サーバーの想定どおりに応答するかの確認（CIでも週1回実行。合否の判定には使わない）
- `npm run lint` / `npm run lint:fix` — ESLint（型情報を使った規則を含む）によるコード品質チェック
- `npm run format` / `npm run format:check` — Prettierによるフォーマット統一（対象はソースコードのみ、ドキュメントは対象外）
- `npm run verify` — typecheck・lint・format:check・check:versioning・test・buildを順に実行し、失敗したものだけを表示する
- `npm run check:versioning` — 文書と`todo/`の版・変更履歴の記録の検査（文書の版は`npm run doc:bump`で上げる。`npm run hooks:install`でこの検査を実行するpre-commitフックを入れる）

上記のtypecheck・lint・format:check・test・check:versioning・buildは、`main`へのpushおよびすべてのPull Requestで[GitHub Actions](.github/workflows/ci.yml)により自動実行されます。対応する最も古いNode.jsでのテスト、`npm audit`、Dockerイメージの組み立ても行います。

## QSLカードの承認を頼まれたら

交信相手からsymqslのQSLカードの承認を頼まれた場合の手順です。承認に費用はかかりません（手数料は発行局が払っています）。依頼に書かれた期限（UTC）を過ぎると、承認できなくなります。

必要なもの: Node.js 22.13以降（動作確認はv26）、git（下の`npx symqsl@<版>`の場合は不要）、発行局に伝えた公開鍵（またはコールサインを申告したアカウント）のSYMBOLの秘密鍵。秘密鍵は、あなたのパソコンの中で署名に使われるだけで、どこにも送信されません。

**本物のリポジトリは`https://github.com/LightSpeed-J/symqsl`だけです。** 依頼に書かれたリンクをそのまま開かず、アドレスを自分で入力するか、一字ずつ確かめてください。よく似た名前の偽物は、入力した秘密鍵を盗むおそれがあります。また、承認にXYMは要りません。カードは、あなたが発行局に伝えた公開鍵（またはコールサインを申告したアカウント）宛てに作られているため、承認できるのはそのアカウントだけです。そのアカウントに資金がある場合は、秘密鍵を入力する前に、資金を別のアカウントへ移すことを検討してください。今後、発行局に公開鍵を伝えるときは、資金を置かない（コールサインの申告の手数料など、必要な分だけの）アカウントのものにしてください。取引所のアカウントの鍵は使えません。

**依頼のコマンドが`npx symqsl@<版>`で始まる場合**（発行局がCLIの単独パッケージを使い、`--server`で自分のサーバーを示している場合）は、Node.jsだけで足り、gitも手元のサーバーも要りません。まず、その版を[SECURITY.md](SECURITY.md)の「Telling a genuine release apart」のとおりに確かめます（Provenanceにこのリポジトリが示されていること）。次に、ほかのプロジェクトの中ではない新しい空のフォルダー（例: `mktemp -d`で作る）で、依頼のコマンドを実行します。コマンドは、`npx symqsl@<版> approve <カードのID> --server <URL>`（メインネットのカードなら末尾に` --network mainnet`）の形そのもので、ほかに何も付いていないこと（`;`・`|`・`&`やほかのオプションが無いこと）を確かめてください。（IPv6のサーバーのアドレスは、単一引用符で囲まれていることがあります。）違う場合は実行せず、発行局に問い合わせてください。版を付けない`npx symqsl`や`@latest`は実行しないでください。下の説明のうち、`approve`そのものについてのもの（秘密鍵の入力、確認の内容、内容が違う場合の対応）はこちらにも当てはまり、手元のサーバー・`.env`・`npm run dev`についてのものは当てはまりません。

**それ以外**（コマンドが`npm run client --`で始まる場合）は、リポジトリを複製し、手元でサーバーを動かします。

```bash
git clone https://github.com/LightSpeed-J/symqsl.git
cd symqsl
npm ci --ignore-scripts
cp .env.example .env
npm run dev    # 手元でsymqslのサーバーを起動（テストネット、http://localhost:3000）。承認が済むまで開いたままにする
```

別の端末で、同じフォルダーから、依頼に書かれたコマンドを実行します。

```bash
npm run client -- approve <依頼に書かれたカードのID>
```

- 手元のサーバーは、既定では同じ端末からの接続だけを受け付けます（秘密鍵は持ちません）。承認が済んだら、Ctrl-Cで止めてください。
- 依頼のコマンドに`--server`が付いている場合は、発行局が示したサーバーを使うため、`npm run dev`は不要です。
- 依頼がメインネット（`--network mainnet`付き）の場合は、手元のサーバーをメインネットのノードにつなぐ必要があります（`.env`の`SYMBOL_NODE_URL`。メインネットは試験的な扱いです）。
- `approve`は、最初に秘密鍵を伏せ字の入力欄で尋ねます（環境変数`COSIGNER_PRIVATE_KEY`が設定されていれば、尋ねずにそれを使い、そう表示します）。次に、カードがその鍵のアカウント宛てのQSLカードそのものであることを確かめ、QSOの内容と発行局のアカウントを表示して、承認してよいかを尋ねます。`y`と答えるまで、何も署名・送信しません。
- 内容が違う場合や、覚えのない交信の場合は、承認せずに発行局へ知らせてください（承認しなくても費用はかかりません）。同じ交信で新しいIDが送られてきた場合は、新しいほうだけを承認してください。

## CLIクライアント（`client/`）

QSLカードの作成・承認にはSYMBOLの秘密鍵での署名が必要です。秘密鍵はAPIサーバーには一切送信されず、同梱のCLIクライアントがローカル環境でトランザクションを構築・署名してからAPIサーバーに送信します。

```bash
# 発行局: QSLカードを作成（qsl-data.jsonにQSLカードの内容を記述しておく。項目はすべて文字列で、
# comment以外は半角英数字・記号のみ。外部設計書2章の制約を満たさないデータは送信前に拒否される）
npm run client -- create \
  --qsl-data qsl-data.json --recipient-public-key <相手局の公開鍵>

# 発行局: 相手局がコールサインを申告していれば（下記のclaim）、コールサインで宛先を指定できる。
# 引いた公開鍵は相手局自身の「未検証」の申告にすぎないため、表示して確認を求め、同意した場合
# （または--accept-unverified）だけ使う（自分が信用する証明者の証明があれば確認なしに使う。メインネットでの初回は確認を求める。下記のattest）。
# 複数のアカウントが申告している場合は選ばない
npm run client -- create --qsl-data qsl-data.json --to-callsign QA1ABC

# 発行局: 既存ロギングソフトが出力したADIFファイルからも作成できる（1レコードのみ）。
# ファイル（--qsl-dataも）はUTF-8で用意する（UTF-8でないファイルは拒否される。Shift_JIS等は先に変換する）
npm run client -- create \
  --adif-file qso.adi --from-callsign QA1ZZZ --recipient-public-key <相手局の公開鍵>

# 発行局: ハッシュロックを預けた後に create が失敗した場合、保存された内容を送り直す
# （新たなXYMは不要。ファイル名はエラーに表示されます）
npm run client -- resubmit symqsl-submission-<ID>.json

# 交信相手局: 自分宛ての承認待ちQSLカードを一覧（公開鍵だけで使え、秘密鍵は不要）
npm run client -- pending --public-key <自局の公開鍵（秘密鍵ではない）>

# 交信相手局: aggregateTransactionHashを指定して承認（QSO内容が表示され、確認を求められる）
npm run client -- approve <aggregateTransactionHash>

# 誰でも: QSLカードの状態を参照
npm run client -- get <aggregateTransactionHash>

# 誰でも: 承認済みQSLカードをADIF形式で出力（既存ロギングソフトへの取り込みに。LoTW等のアワードのクレジットにはならない）。
# ADIF（.adi）に書けるのは表示可能なASCII文字だけのため、日本語のコメント等の項目は出力せず、警告を表示する
npm run client -- get <aggregateTransactionHash> --format adif

# どの局でも: 自局のコールサインを自局のアカウントに申告し、他局が--to-callsignで使えるようにする
# （わずかな手数料がかかる。自己申告であり、誰でも任意のコールサインを申告できる）
npm run client -- claim QA1ZZZ

# 誰でも: コールサインを申告しているアカウントを一覧（すべて未検証の自己申告）
npm run client -- lookup QA1ABC

# コールサインの証明（任意）: 証明者（クラブ等）が局のための証明を作り、局が確かめて連署する。
# 信用する証明者を自分で登録すると、その証明のある申告が「証明済み」になる
npm run client -- attest create --station-public-key <局の公開鍵> --callsign QA1ABC \
  --valid-until 2027-12-31T23:59:59Z --method license-document   # 証明者
npm run client -- attest cosign symqsl-attestation-QA1ABC-XXXXXXXX.json      # 局
npm run client -- attestors add <証明者の公開鍵> --name "Example Club"        # 利用者（確認を求める）
npm run client -- attest check QA1ABC

# 任意: 自分の公開鍵をアカウントレジストリに登録（現時点ではfreeティアのみだが、
# 将来の上位ティアに備えて登録しておける。未登録でもfreeティア相当のレート制限で呼び出せる）
npm run client -- register
```

**CLIの単独パッケージ。** CLIは単独でもインストールできます。秘密鍵を入力する端末には、CLIと実行に必要な依存（リポジトリで試験した版のまま同梱。インストール時にレジストリから他に何も取得せず、インストールスクリプトも実行しません）だけが入り、開発用ツールは入りません。npmに`symqsl`として公開しています（0.1.0から）。別のプロジェクトの中ではないフォルダで、`npx symqsl@<版> <コマンド>`のように版を明示して実行します（コマンドは上記と同じで、`npm run client --`の代わりに`npx symqsl@<版>`と書きます）。版を付けない`npx symqsl`や`npx symqsl@latest`は、その名前で最新のものを実行するため、使わないでください。その版を初めて実行する前に、正規のものかを確かめてください（npmの来歴〔provenance〕に、このリポジトリとそのリリース用のワークフローが示され、そのコミットが`cli-v<版>`のタグのものであること。[SECURITY.md](SECURITY.md#telling-a-genuine-release-apart)〔英語〕の「Telling a genuine release apart」を参照。プロジェクトの動きが止まったときの扱いも書いてあります）。コマンドの一覧は、npmのページのREADME（[`packaging/cli/README.md`](packaging/cli/README.md)〔英語〕）にあります。リポジトリを複製した環境（秘密鍵を持つ端末とは別の端末が望ましい）で`npm run build:cli`を実行して自分でビルドすることもできます（`dist-cli/symqsl-<版>.tgz`ができます）。その場合は、空のディレクトリ（`npm init -y`で作成）で、そのファイルを`npm install --ignore-scripts <.tgzのパス>`でインストールし、そのディレクトリで同じ版を明示し、`--no-install`を付けて`npx --no-install symqsl@<版> <コマンド>`として実行します（そのインストールが使われ、版が合わなければ、レジストリから取得せずに失敗します）。

リポジトリを複製してCLIを使う場合は、上の`npm ci`の代わりに`npm ci --ignore-scripts`で足ります。開発用ツールのインストールスクリプトを実行せずに済みます（Node.js 22と26で確認）。

署名を伴うコマンドは、秘密鍵を対話式のマスク入力プロンプトで尋ねます（上記の例のとおり）。環境変数が設定されていれば、尋ねずにその鍵を使い、そのことを表示します（`create`・`resubmit`・`register`・`claim`・`attest create|cosign|revoke`は`SENDER_PRIVATE_KEY`、`approve`は`COSIGNER_PRIVATE_KEY`。`--key-env`で別名にも変更可）。`create`・`approve`・`claim`・`resubmit`・`register`・`attest create|cosign|revoke`は署名に使うアカウントのアドレスも表示するので、意図したアカウントか確かめてください（以前の作業で設定したままの環境変数が残っていると、別のアカウントで署名されます。メインネットでは、`create`が、双方のアカウント・サーバー・費用・交信の内容を表示し、カードを送る前に確認を求めます。標準入力が端末でない場合（cron・CI・パイプ・リダイレクト）は、表示したうえで尋ねずに送ります。その場合、環境変数の鍵を使うには`--expect-account <アドレス>`が必要です。`resubmit`は尋ねないので、接続先の`--server`を確かめてください）。`create`と`claim`は、送る前にアカウントの残高が費用に足りるかを確かめます。また、`SENDER_PRIVATE_KEY=... npm run client -- create`のようにコマンド行に秘密鍵を書かないでください（シェル履歴に残ります）。環境変数を使う場合は、画面に表示せずに設定します（`read -rs SENDER_PRIVATE_KEY && export SENDER_PRIVATE_KEY`）。鍵を設定したシェルから、生成AIなどのコマンドを実行するツールを起動しないでください。ツールの実行したコマンドが、確認なしにその鍵で署名できます（メインネットでは、AIのシェルと見分けられ、端末が無い場合の署名を拒みますが、これだけに頼らないでください。擬似端末でコマンドを実行するツールによる、既定の支出の上限の範囲での署名は止められません。見分けられないツールは上限も緩められるため、損失はさらに大きくなりえます。AIとの共存を優先し、現時点ではこの危険を許容しています）。コマンドライン引数にも秘密鍵を渡さないでください。既定の接続先は`http://localhost:3000`で、`--server`（または環境変数`SYMQSL_SERVER_URL`）で変更できます。`--from-callsign`は、ADIFファイルに`STATION_CALLSIGN`（自局コールサイン）が含まれない場合のみ必要です。

`create`・`resubmit`・`approve`・`claim`・`attest cosign`・`attest revoke`は、SYMBOLトランザクションへの署名（`resubmit`は署名済みの内容を送り直すだけ）に加えて、HTTPリクエスト自体にも同じ鍵で署名します（RFC 9421サブセット）。サーバーが`AUTH_MODE=required`で動作している場合はこの署名が必須になります（既定の`AUTH_MODE=observation`では省略しても動作します）。

別の端末のサーバーには`https://`のアドレスを使ってください。サーバーと通信するコマンドはどれも、`--server`（または`SYMQSL_SERVER_URL`）が、この端末（`localhost`・`127.x.x.x`・`[::1]`）以外への平文の`http://`のとき、警告を表示します。経路上の誰でも、サーバーの応答（承認待ちのカード、コールサインの申告、`get`の判定など）を読み、書き換えられるためです。署名付きのリクエストは、書き換えると署名の検証に失敗します。また`approve`は、署名する前にカードを自分で組み立て直して確かめます。預けるXYMが本物のメインネットでは、警告ではなく、そのようなサーバーを拒否します。`http(s)://<ホスト>`の形でないサーバーのアドレスは、常に拒否します。サーバーからのリダイレクトには従いません。

承認できるのは、`create`の出力の`approvalDeadlineUtc`までです（標準の設定で作成からおよそ47時間。サーバーのハッシュロック期間の設定によって短くなります）。`pending`の一覧はベストエフォートで、取りこぼしがありうるため、確実なのはハッシュを伝えて`approve <hash>`で承認する方法です。期限を過ぎて未承認のカードは失効し、ハッシュロックしたXYMは没収されます（取り消し・期限の延長・拒否の操作はありません）。運用ルールの要点は次のとおりです（詳しくは[エンドユーザ向けの文書](docs/user-guide/user-guide.md)§6）。

- **発行局**: symqslで承認できる（CLIと同じネットワークのサーバーを使える）相手局で、メールなどで連絡の取れる局に送る。作成したらすぐに、`create`が表示する依頼文（ID、承認期限、交信の要約、承認のコマンド。相手局が使えるサーバーならそのアドレスも）を相手局へ送り、IDを控えておく。
- **発行局**: `create`が表示する日時（期限のおよそ半分と、期限の3時間前）に`get <ID>`で確かめ、承認待ちなら督促する（承認待ちのあいだは、`get`が承認期限も表示する）。送ったカードは手元に記録され、`outbox`で一覧できる（状態・期限・次に確かめる日時。`outbox --prune`で承認済み・期限切れのものを消す。状態はサーバーの報告であり、消したIDが表示されるので、疑わしければ別のサーバーで確かめる）。`create --ics <ファイル>`で、確かめる日時をカレンダーの予定として書き出せる。
- **発行局**: 期限までは同じ交信のカードを作り直さない（両方が承認されると重複し、XYMも2回分預ける）。ただし、相手局が「承認しない」と伝えてきた場合は、作り直してよい。
- **発行局**: 判断の基準は期限の日時。期限を過ぎたカードは`get`の表示にかかわらず確定せず、`resubmit`でも救えない。作り直すのは、相手局が期限内に承認できると確かめてから。承認待ちのカード1件ごとに、通常10 XYM（標準のテストネットではテスト用のXYM）を預けたままになる。
- **交信相手局**: IDを知らされたら、すぐに`approve <ID>`で承認する。`pending`は、少なくとも毎日、1日も欠かさず確かめる（期限は約47時間）。
- **交信相手局**: 内容が違うカードや覚えのないカードは承認せず、発行局に「承認しない」と伝える（承認しなくても費用はかからない）。作り直しを頼んだ後は、元のカードを承認せず、新しいIDのカードだけを承認する（元のカードは期限まで`pending`に残る）。

`approve`は、署名する前に承認対象を取得し、それが自局宛てのQSLカードそのもので、他の取引（自局の資金を動かすもの等）が埋め込まれていないことを、手元でハッシュを計算し直して確かめます。確かめられた場合だけ、発行局のアカウントとQSO内容を表示して確認を求めます（端末では、そこから起動したスクリプトの中でも、必ず確認を求めます。cronやCIのように標準入力が端末でない場合は、`--yes`で確認を省略できますが、検証そのものは省略されません。`--yes`を受け付けるのは`approve`・`claim`・`attest`だけで、`create`は受け付けません）。表示される`fromCallsign`は発行局の自己申告で、symqslは検証していません。

`create`は、自局の公開鍵宛てのカードと、符号化した記録がネットワークのメッセージの上限（1024バイト。`comment`は日本語で300文字程度）を超えるカードを拒否します。どちらも、XYMを預けた後にノードに拒否されるためです。また、送信の前に署名済みの内容（署名だけで、秘密鍵は含みません）を`symqsl-submission-<ID>.json`に保存します（`--submission-file`で変更可。既存のファイルは上書きしません）。このファイルは、サーバーが受け付けた後も削除しません。別のサーバーまたはブロックエクスプローラーでカードが承認済みと確認できるか、承認期限が過ぎるまで残してください（サーバーが承認済みと答えたカードについては、既定の名前のファイルがあるフォルダーで実行した`get`が、そのことを別のサーバーまたはブロックエクスプローラーで確かめた後なら削除してよい旨を表示します。悪意のあるサーバーは、承認済みと偽って答えることができるためです）。ハッシュロックを預けた後に送信が失敗した場合や、`get`でカードが見つからない場合は、`npm run client -- resubmit <ファイル>`で、新たなXYMを預けずに作成を完了できます（承認期限の1時間前まで）。

`create`は、サーバーから受け取った手数料乗数・ハッシュロック量・ハッシュロック期間を無条件には使いません。上限（既定: 手数料合計1 XYM、ハッシュロック10 XYM、期間5760ブロック）を超える場合や、期間が下限（既定1440ブロック＝約12時間）を下回る場合は、何も送信せずにエラーで終了します。信頼できるサーバーに限り、`--max-fee-xym`・`--max-hash-lock-xym`・`--max-hash-lock-duration-blocks`・`--min-hash-lock-duration-blocks`で変更できます。メインネットでは、上限を緩められるのは端末で実行した場合だけで（AIのシェルと見分けられれば、端末でも拒みます）、`create`は、確認の前に金額を表示します。

## ドキュメント

詳しい仕様・設計・利用方法は [`docs/`](docs/README.md) 配下のプロジェクト文書を参照してください。

| 文書 | 内容 |
|---|---|
| [プロジェクト管理文書](docs/project-management/project-charter.md) | プロジェクトの目的・スコープ・意思決定・課題 |
| [要求仕様書](docs/requirements/requirements.md)（[英語版](docs/requirements/requirements.en.md)） | 機能・非機能要件（第三者向け概要を兼ねる） |
| [アーキテクチャ設計書](docs/architecture/architecture.md) | システム構成・デプロイ方法・ネットワーク要件 |
| [外部設計書](docs/external-design/external-design.md)（[英語版](docs/external-design/external-design.en.md)） | API仕様（インタフェース仕様） |
| [内部設計書](docs/internal-design/internal-design.md) | ソフトウェア内部設計 |
| [技術者向けの文書](docs/technical-guide/technical-guide.md)（[英語版](docs/technical-guide/technical-guide.en.md)） | 導入・デプロイ・運用ガイド |
| [エンドユーザ向けの文書](docs/user-guide/user-guide.md)（[英語版](docs/user-guide/user-guide.en.md)） | 利用者向けの事前準備・操作説明 |
| [QSLカードの検証手順](docs/user-guide/verification-procedure.md)（[英語版](docs/user-guide/verification-procedure.en.md)） | アワードの運営者・QSLマネージャーが、カードの真正性を自分で確かめる手順 |

進行中のタスクは、プロジェクト文書とは別に[`todo/`](todo/TODO.md)で管理しています。版ごとの変更は[CHANGELOG.md](CHANGELOG.md)（英語）に記載しています。手元の版は`npm run client -- --version`で表示できます。

## 貢献について

**プルリクエスト（PR）は受け付けていません。** コードは[MITライセンス](LICENSE)のもとで、自由に参照・利用・フォーク・改変できます。不具合の報告・質問・提案は[Issue](https://github.com/LightSpeed-J/symqsl/issues)でお寄せください。リポジトリへの変更は、すべてメンテナーが行います。詳しくは[CONTRIBUTING.md](CONTRIBUTING.md)、参加する人に守っていただくことは[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)、脆弱性の報告方法（公開のIssueにはしないでください）は[SECURITY.md](SECURITY.md)を参照してください。

## セキュリティ上の注意（開発中のMVP）

秘密鍵はAPIサーバーに送信・保持されません（クライアント側署名、上記参照）。ただし現状は開発・検証用途のMVPであり、標準の接続先はテストネットです。メインネットは明示的に指定すれば使えますが、試験的な扱いです。テストネットでのエンドツーエンドの実証（[TODO-002](todo/TODO.md)）は済みましたが、メインネットでの実証（[TODO-050](todo/TODO.md)）が済むまでは、実際のXYMでの利用に頼らないでください。また、localhost以外へサーバーを公開する前に、`AUTH_MODE=required`とTLSを設定してください（技術者向けの文書参照）。

## ライセンス

[MIT License](LICENSE)。QSLカードを代替するOSSとして広く採用されることを優先し、商用・非商用を問わず組み込みやすい寛容型ライセンスを採用しています。依存パッケージ（`symbol-sdk`、`express`、`dotenv`ほか）はほぼ全てMIT・BSD・Apache-2.0等の寛容型ライセンスのみで構成されており、コピーレフト由来の制約はありません（2点のライセンスが未確認です。`symbol-crypto-wasm-node`は記載が無く〔そのためCLIの単独パッケージは、これの代わりに本プロジェクトが書いたパッケージを同梱します〕、`symbol-sdk`は上流にライセンスの文面がありません。[プロジェクト管理文書 リスクR5](docs/project-management/project-charter.md#6-リスク課題一覧)参照）。詳しい検討経緯は[プロジェクト管理文書](docs/project-management/project-charter.md#5-意思決定ログ)を参照してください。
