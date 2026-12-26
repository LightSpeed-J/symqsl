# 技術者向けの文書

| 項目 | 内容 |
|---|---|
| 文書種別 | 技術者向けの文書（導入・運用ガイド） |
| バージョン | 0.32.4 |
| 最終更新日 | 2026-12-26 |
| 対象システム | symqsl |

本文書は、symqslを導入・デプロイ・運用する技術者向けの文書です。システム構成・外部仕様の理解を前提に、事前準備からデプロイ、日常の運用までを説明します。システム構成の詳細は[アーキテクチャ設計書](../architecture/architecture.md)、API仕様は[外部設計書](../external-design/external-design.md)を参照してください。

## 1. 事前準備

### 1.1 動作要件

- Node.js 22.13以降（サーバーのアカウントレジストリが使う`node:sqlite`を、フラグ無しで使えるため。`package.json`の`engines`。動作確認はv26系）
- または、Node.jsを直接用意せずDockerで実行する場合はDocker実行環境

### 1.2 SYMBOLテストネットアカウントの準備

QSLカードの作成・承認には、発行局・交信相手局それぞれのSYMBOL秘密鍵・公開鍵ペアが必要です。

- 未取得の場合は、Symbolのウォレット（Symbol Desktop Wallet 等）でテストネット用アカウントを作成してください。
- 発行局のアカウントには、ハッシュロック用のテストXYM（既定10 XYM＋手数料分）が必要です。テストXYMは[テストネットフォーセット](https://testnet.symbol.tools)から入手できます。
- QSLカードの作成・承認は、秘密鍵をこのAPIサーバーに送らずローカルで署名するため、同梱のCLIクライアント（`client/`。`npm run client -- ...`で実行、Node.jsが必要）を利用者の端末で実行できる必要があります。詳細は[README](../../README.ja.md#cliクライアントclient)参照。秘密鍵を入力する端末には、CLIクライアントの単独パッケージ（§2.4）を入れることを推奨します。CLIと、版を固定して同梱した実行時の依存だけが入り、開発用ツールは入りません。リポジトリを複製してCLIを使う場合は、`npm ci --ignore-scripts`でインストールすると、開発用ツールのインストールスクリプトを実行せずに済みます（Node.js 22と26で確認）。

## 2. デプロイ

### 2.1 ローカル起動（Node.js）

```bash
npm ci
cp .env.example .env
npm run build
npm start
```

開発中は `npm run dev`（ホットリロード）を使用してください。

既定では、サーバーは同じ端末からの接続だけを受け付けます（`HOST=127.0.0.1`。§2.3）。`npm test`は手元の`.env`を読みません（`AUTH_MODE=required`などの手元の設定でテストの結果が変わらないようにするため。TODO-056）。シェルで`export`した環境変数は、テストにも効きます。サーバーは起動時に、待ち受けのアドレスとポート、`AUTH_MODE`を表示します。

### 2.2 コンテナ起動（Docker）

```bash
docker build -t symqsl .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env \
  -e PUBLIC_AUTHORITY=localhost:3000 \
  symqsl
```

2026-09-13に、当時のコマンド（`-p 3000:3000`）でのビルド・起動を確認済み（Docker 29.7.2）。`-p 127.0.0.1:3000:3000`は、ホストの同じ端末からの接続だけを受け付ける（Dockerが公開したポートは、ホストのファイアウォールの規則を通らないことが多いため、他の端末から使わせる場合だけ`-p 3000:3000`とする）。イメージはコンテナの中で`HOST=0.0.0.0`を設定するため、`AUTH_MODE=required`も設定する（サーバー自体の既定は`observation`。TODO-093）。そのため、利用者が接続するホストとポートを`PUBLIC_AUTHORITY`に指定しないと起動しない（§2.3）。上の例は、ホストの同じ端末だけで使う場合で、CLIは`--server http://localhost:3000`で接続する（署名は接続先の名前に宛てて作られるため、`http://127.0.0.1:3000`では拒否される）。他の端末から使わせる場合は、利用者が接続する名前（例: `symqsl.example.org`）を指定する。署名なしで試すだけなら、`-e AUTH_MODE=observation`を明示して渡す（起動時に毎回警告が出る。§2.3の`AUTH_MODE`。ポートを`-p 127.0.0.1:…`でホストの同じ端末にだけ公開している間は、気にしなくてよい）。`.env`に`AUTH_MODE`を書くと、`--env-file`で渡したときにイメージの設定を上書きする（`.env.example`ではコメントにしてある）。**以前の`.env.example`から`.env`を作った場合は、その`AUTH_MODE=observation`の行を消すこと**（残すと、イメージは`observation`で動く）。空の`AUTH_MODE`（`-e AUTH_MODE=`等）は、`observation`とは見なさず、起動を拒む。ポートを他の端末に公開した後に署名付きのリクエストが`401`になる場合は、`PUBLIC_AUTHORITY`が利用者の接続する名前と合っていない。`from-host`や`observation`に変えて通すのではなく、`PUBLIC_AUTHORITY`を直すこと。2026-12-20に、`PUBLIC_AUTHORITY`が無いと起動しないこと、指定すると`required`で起動して未署名の`POST /qsl`を`401`で拒否すること、`-e AUTH_MODE=observation`では警告を出して起動することを、イメージをビルドして確かめた（Docker 29.10.2）。また、`--env-file`や`-e`で渡した`HOST`は、イメージの`HOST=0.0.0.0`を上書きする。`.env`に`HOST`を書くと（`127.0.0.1`を含む）、コンテナに外から届かなくなるため、`.env`では`HOST`を設定しないこと（`.env.example`ではコメントにしてある）。2026-11-22に、`HOST`の追加（TODO-061）後のイメージをビルドし、`-p 127.0.0.1:<ポート>:3000`の形で起動して、ホストから接続できることと、`-e HOST=127.0.0.1`を渡すとホストから接続できなくなることを確かめた（Docker 29.9.1）。

イメージは、依存のインストール（ビルド用・実行用の両ステージ）を`npm ci --ignore-scripts`で行い、実行用ステージは`root`ではなく、基礎イメージの一般ユーザー`node`（uid 1000）で動く（2026-11-15、公開前のセキュリティレビューの指摘。同日、実際のビルド・起動で確認済み。[アーキテクチャ設計書 4.2節](../architecture/architecture.md)）。そのため、アカウントレジストリのSQLiteファイルを置く`/app/data`に、ホストのディレクトリをバインドマウントする場合は、そのディレクトリをuid 1000が書き込めるようにしておくこと（名前付きボリュームは、イメージの`/app/data`の所有者〔`node`〕を引き継ぐ）。

基礎イメージ（`node:26-slim`）は、内容が入れ替わらないようダイジェストで固定している（TODO-073）。固定したままでは基礎イメージの脆弱性の修正が入らないため、Dependabotが週1回、新しいダイジェストの更新を提案する。運用者は、リポジトリの更新を取り込んだらイメージを作り直すこと。

コンテナ／クラウド環境固有の設計判断は[アーキテクチャ設計書 4章](../architecture/architecture.md#4-クラウドへのデプロイ)を参照してください。

### 2.3 設定項目

| 環境変数 | 説明 | 既定値 |
|---|---|---|
| `SYMBOL_NODE_URL` | 接続先のSymbol REST Gatewayノード。リダイレクトには従わないため、最終的なURL（`https://`を含む）を指定する（リダイレクトするURLでは、ノードへのすべての要求が失敗し、`502`になる）。メインネットで運用する場合は、メインネットのノードを指定する（ネットワークはノードの`/network/properties`の`network.identifier`から判別し、`GET /network/params`の`network`で利用者のCLIに伝える。CLIは利用者が`--network`で選んだネットワークと一致しなければ何も署名しない）。メインネットは実際の価値を持つXYMを使い、メインネットでの実証（TODO-050）が済むまでは試験的な扱いである | `https://sym-test-01.opening-line.jp:3001`（テストネット） |
| `PORT` | APIサーバーの待受ポート。1〜65535の整数でなければ起動時にエラーになる | `3000` |
| `HOST` | APIサーバーの待ち受けアドレス。既定では同じ端末からの接続だけを受け付ける（承認のために手元でサーバーを動かす局が、同じネットワークの他者に中継を使わせないため。TODO-061）。他の端末から使わせる場合は`0.0.0.0`（または特定のアドレス）を指定する。Dockerのイメージはコンテナの中で`0.0.0.0`を設定する（外から届くかどうかは`docker run -p`で決まる。§2.2）。`--env-file`で渡す`.env`に`HOST`を書くとイメージの設定を上書きするため、Dockerでは`.env`に書かない | `127.0.0.1`（Dockerのイメージでは`0.0.0.0`） |
| `PUBLIC_AUTHORITY` | 利用者がこのサーバーに接続するときのホストとポート（例: `symqsl.example.org`、`symqsl.example.org:8443`）。署名付きのリクエストは、この値に宛てて署名されていなければならない（別のsymqslサーバーへの流用を防ぐ。TODO-029）。未設定なら、リクエストの`Host`ヘッダーを使う。`Host`はリクエストを送る側が自由に決められるため、未設定では、捕まえた署名付きのリクエストを別のsymqslサーバーへ`Host`を偽って流用することは防げない（うっかりした流用だけを防ぐ）。**インターネットに公開するサーバーでは必ず設定する**（`AUTH_MODE=required`では必須で、未設定なら起動しない。`Host`と照合したい場合は、`from-host`と明示する。国際化ドメイン名はpunycodeで書く。スキームやパスを付けると起動しない）。`Host`を書き換えるリバースプロキシの配下でも設定すること（合わないと、`AUTH_MODE=required`ですべての署名付きのリクエストが`401`になる） | （未設定） |
| `HASH_LOCK_AMOUNT_XYM` | ハッシュロックでロックするXYM量。小数点以下6桁までの正の数でなければ起動時にエラーになる（TODO-035 (2)）。申請のハッシュロックとの比較には、浮動小数を使わず、10進の桁から厳密に換算したマイクロXYMを使う。`GET /network/params`はこの値をJSONの数値で返すため、倍精度の数値で正確に表せない値（有効桁が多すぎる値。例: `8999999999.999999`）も起動時にエラーになる（TODO-091） | `10` |
| `HASH_LOCK_DURATION_BLOCKS` | ハッシュロックの有効期間（ブロック数）。交信相手局の承認期限は、この期間より1時間短い（上限47時間）ため、短くすると承認期限も短くなる（[エンドユーザ向けの文書](../user-guide/user-guide.md)§6）。CLIクライアントは既定で1440〜5760ブロックの範囲外を拒否するため、範囲外の値を設定すると起動時に警告が出る。正の整数でなければ起動時にエラーになる | `5760` |
| `AUTH_MODE` | サーバー・クライアント間認証（[外部設計書 1.1節](../external-design/external-design.md#11-認証)）の段階。`observation`（検証結果をログ出力するのみで未署名リクエストも許可）または`required`（署名を必須化）。**インターネットに公開する前に`required`へ切り替えること**（§5参照）。`observation`のとき、他の端末から届きうることを示す設定（`HOST`が手元の端末だけのアドレス〔`127.0.0.0/8`・`::ffff:127.x.x.x`・`::1`・`localhost`〕でない〔Dockerのイメージの`0.0.0.0`を含む〕、`TRUST_PROXY`がある、`PUBLIC_AUTHORITY`が`from-host`か、手元の端末だけの名前でない）があれば、起動時に警告する（TODO-088）。空の値は起動を拒む（TODO-093） | `observation`（Dockerのイメージは`required`。§2.2、TODO-093） |
| `AUTH_REPLAY_WINDOW_SECONDS` | リクエスト署名の`created`タイムスタンプの許容クロックスキュー（秒）。ノンスキャッシュのTTLの基準にもなる。正の整数でなければ起動時にエラーになる | `60` |
| `NONCE_CACHE_MAX_ENTRIES` | リプレイ防止のために覚えておく`(keyid, nonce)`の組の最大数。組は少なくとも`AUTH_REPLAY_WINDOW_SECONDS`の2倍＋2秒（既定122秒）、時計が安定していれば長くてもその約3倍のあいだ保たれる。1つの接続元の単位（IPv4のアドレス、またはIPv6の/48）が持てる組は、この1%（少なくとも1）までとする。また、全体の5分の4が埋まった後の残りは、持っている組が64未満の単位だけが使える（上限まで署名付きのリクエストを送る正規の接続元は、/64またはIPv4のアドレスあたり40〜60組ほどしか持たない。ただし、数え方は単位（/48）ごとなので、多くの利用者が1つの/48を共有する大学・事業者などでは、攻撃で全体の5分の4が埋まっている間、その/48の正規の利用者も断られうる。また、`SIGNED_REQUESTS_PER_IP_PER_MINUTE`や`AUTH_REPLAY_WINDOW_SECONDS`を引き上げると、1つの接続元が正規に持つ数が64を超えうる）。これを超えた単位の新しい署名付きのリクエストは`429`で断り、全体が上限に達すると、すべての新しい署名付きのリクエストを`503`で断る（どちらも`AUTH_MODE=required`のとき。`Retry-After`は組を保つ最短の時間の秒数。組が期限切れになれば受け付ける）。どちらも、1分に1回まで、警告をログに出す。組は追い出さない（早く忘れると再送を許すため）。`observation`では、どちらの場合も、ほかの検証の失敗と同じく未認証として通す。残るリスク: 使い捨ての鍵は費用をかけずに作れるため、既定値では、およそ400個の/48、または2,000を超えるIPv4のアドレスを使い分ければ、全体を埋めて、ほかの利用者の署名付きのリクエスト（承認を含む）を断らせることができる。承認期限のあいだ続けられると、その間の承認待ちのカードは期限切れになり、ハッシュロックの保証金が失われる。値を小さくすると、1%の持ち分が正規の接続元の持つ数（40〜60組）を下回るため、10000以上にする。システムの時計が大きく戻ると、組の期限切れが遅れるため、その間に全体の上限に達しうる（その場合は時計を確かめる）。正の整数でなければ起動時にエラーになる | `100000` |
| `ACCOUNT_REGISTRY_DB_PATH` | アカウントレジストリのSQLiteファイルパス。親ディレクトリは自動作成される。Dockerで永続化する場合は`/app/data`をボリュームマウントすること（[アーキテクチャ設計書 4.2節](../architecture/architecture.md#42-コンテナ構成)参照） | `./data/accounts.sqlite` |
| `AUTH_CHALLENGE_EXPIRY_SECONDS` | `POST /accounts`が発行する登録チャレンジの有効期限（秒）。正の整数でなければ起動時にエラーになる | `300` |
| `RATE_LIMIT_FREE_PER_MINUTE` | `free`ティアの1分あたりリクエスト上限。署名付きのリクエスト（`POST /qsl`・`POST /qsl/:hash/approve`・`POST /callsigns/claims`・`POST /callsigns/attestations`・`POST /callsigns/revocations`で共有）は、署名検証済みなら公開鍵単位、未検証なら接続元IP単位。同じ値を、`GET /callsigns/:callsign`・`GET /callsigns/attestations`の接続元IP単位の上限（2つで共通の別の枠）にも使う（`POST /accounts`系は`ACCOUNTS_PER_IP_PER_MINUTE`）。正の整数でなければ起動時にエラーになる | `30` |
| `SIGNED_REQUESTS_PER_IP_PER_MINUTE` | 署名付きのリクエスト（`POST /qsl`・`POST /qsl/:hash/approve`・`POST /callsigns/claims`・`POST /callsigns/attestations`・`POST /callsigns/revocations`）の、接続元IP単位の1分あたりの上限。`RATE_LIMIT_FREE_PER_MINUTE`に加えて確かめる（新しい署名の鍵は費用をかけずに作れるため、公開鍵単位の上限だけでは1つの接続元を抑えられない）。署名の検証より先に消費するため、`AUTH_MODE=required`で`401`になるリクエストも消費する。超えると`429`。正の整数でなければ起動時にエラーになる | `10` |
| `QSL_CREATIONS_PER_MINUTE` | `POST /qsl`の、サーバー全体での1分あたりの受付数の上限。キャッシュした値だけでできる事前検証を通ったリクエストだけが消費する（1件あたり、Symbolノードへの読み取り3回と中継）。超えると`429`。正の整数でなければ起動時にエラーになる | `30` |
| `QSL_APPROVALS_PER_MINUTE` | `POST /qsl/:hash/approve`の、サーバー全体での1分あたりの受付数の上限。コサインの署名の検証を通ったリクエストだけが消費する（1件あたりアナウンス1回）。超えると`429`。正の整数でなければ起動時にエラーになる | `60` |
| `READS_PER_IP_PER_MINUTE` | `GET /network/params`・`GET /qsl/:hash`・`GET /qsl/:hash/pending`・`GET /transactions/:hash/status`・`GET /balances/:address`の、接続元IP単位の1分あたりの上限（5つで共通の枠。1回あたりSymbolノードへの問い合わせ1回程度。CLIの`claim`は1回あたり残高の読み取り1回と状態の問い合わせ最大8回、`create`は残高の読み取り1回を使う）。超えると`429`。正の整数でなければ起動時にエラーになる | `60` |
| `READS_PER_MINUTE` | 上記の5つの読み取りの、サーバー全体での1分あたりの上限（5つで共通の枠。接続元を多数使い分けても、Symbolノードへの負荷が一定以上にならないようにする）。接続元IP単位の上限の後に確かめ、`GET /network/params`以外では、ハッシュやアドレスの形式が正しい場合だけ消費する。半分は先着順、残りは要求の少ない接続元のための予約（下の注意を参照）。先着順の半分は、`READS_PER_IP_PER_MINUTE`に近い値にすると、少数の接続元で使い切れる。超えると`429`。正の整数でなければ起動時にエラーになる | `600` |
| `MAX_CONCURRENT_QSL_CREATIONS` | ハッシュロックの確定待ち（1件あたり通常60秒程度、Symbolノードの応答が遅い場合は最大で90秒程度。[内部設計書 §6.2](../internal-design/internal-design.md#62-qslカードの作成validateqslsubmissionrelayqslcard)）を同時に行える`POST /qsl`の数の、サーバー全体での上限。超過分には`503`を返す（[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)）。正の整数でなければ起動時にエラーになる | `10` |
| `MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER` | 上記のうち、同じ署名者が同時に使える数の上限。超過分には`503`を返す。正の整数でなければ起動時にエラーになる | `2` |
| `MAX_CONCURRENT_QSL_CREATIONS_PER_IP` | 上記のうち、同じ接続元IPが同時に使える数の上限（署名者を使い分けても、1つの接続元が全体の枠を占有できないようにする）。超過分には`503`を返す。正の整数でなければ起動時にエラーになる | `2` |
| `TRUST_PROXY` | リバースプロキシの配下で運用する場合の、Expressの`trust proxy`の設定（プロキシの段数、例: `1`、またはプロキシのアドレス）。直接公開する場合は設定しない。プロキシの配下で設定しないと、全利用者が接続元IP単位のレート制限・同時実行数の枠を共有する（署名付きのリクエスト全体、`POST /qsl`の同時実行数、`GET /network/params`・`GET /qsl/:hash`等の読み取り、`GET /qsl/pending`、`POST /accounts`等）。実際より多い段数を設定すると、利用者が`X-Forwarded-For`を偽って、これらすべての接続元IP単位の制限を回避できる。設定する場合は、アプリのポートにプロキシからだけ届くようにする（プロキシを経ずに届くと、同じように`X-Forwarded-For`を偽れる）。接続元のアドレスがIPアドレスでない場合（`X-Forwarded-For`の偽りの値が使われた場合等）、サーバーは`[rate-limit] client address "…" is not an IP address; check TRUST_PROXY`という警告を一度だけログに出す（`src/auth/clientKey.ts`） | （未設定） |
| `PENDING_LIST_PER_MINUTE` | `GET /qsl/pending`の、サーバー全体での1分あたりの呼び出し回数の上限（1回あたりSymbolノードに最大63回問い合わせるため）。`address`の形式が正しく、同時実行の枠を確保できた呼び出しだけが消費する。超えると`429`。正の整数でなければ起動時にエラーになる | `20` |
| `PENDING_LIST_PER_IP_PER_MINUTE` | `GET /qsl/pending`の、接続元IP単位の1分あたりの呼び出し回数の上限（全体の上限より先に確かめる）。`PENDING_LIST_PER_MINUTE`より十分小さくしないと、1つの接続元が全体の枠を使い切れる。超えると`429`。正の整数でなければ起動時にエラーになる | `5` |
| `CALLSIGN_LOOKUP_PER_MINUTE` | `GET /callsigns/:callsign`（コールサインの自己申告の一覧、TODO-049）の、サーバー全体での1分あたりの呼び出し回数の上限（1回あたりSymbolノードに最大11回問い合わせるため）。超えると`429`。正の整数でなければ起動時にエラーになる。`GET /callsigns/attestations`（1回で最大12回の問い合わせ、TODO-023）もこの枠を共有する | `60` |
| `CALLSIGN_CLAIMS_PER_MINUTE` | `POST /callsigns/claims`（コールサインの自己申告、TODO-049）の、サーバー全体での1分あたりの受付数の上限。形の検証を通った申告だけが消費する（1件あたり、Symbolノードへの問い合わせ2回とアナウンス1回）。超えると`429`。正の整数でなければ起動時にエラーになる。`POST /callsigns/attestations`・`POST /callsigns/revocations`（第三者による証明と取り消し、TODO-023）もこの枠を共有する | `30` |
| `CALLSIGN_CLAIMS_PER_IP_PER_MINUTE` | `POST /callsigns/claims`・`POST /callsigns/attestations`・`POST /callsigns/revocations`（3つで共通の枠）の、接続元IP単位の1分あたりの受付数の上限（全体の上限より先に確かめる）。有効な申告は使い捨ての鍵で費用をかけずに作れるため、`CALLSIGN_CLAIMS_PER_MINUTE`より十分小さくしないと、1つの接続元が全体の枠を使い切れる。超えると`429`。正の整数でなければ起動時にエラーになる | `3` |
| `ACCOUNTS_PER_IP_PER_MINUTE` | `POST /accounts`・`POST /accounts/:challengeId/confirm`（2つで共通の枠）の、接続元IP単位の1分あたりの上限（全体の上限より先に確かめる。登録は2回のリクエストで済む）。超えると`429`。正の整数でなければ起動時にエラーになる | `5` |
| `ACCOUNTS_PER_MINUTE` | 上記の2つの、サーバー全体での1分あたりの受付数の上限。形の検証（`publicKey`・`challengeId`・`signature`の形式）を通ったリクエストだけが消費する（`POST /accounts`は1件あたり、有効期限までSQLiteに残るチャレンジの行を1つ書く）。`ACCOUNTS_PER_IP_PER_MINUTE`の4倍以上にする（そうでなければ起動時に警告する）。超えると`429`。正の整数でなければ起動時にエラーになる | `30` |
| `ACCOUNT_REGISTRY_MAX_ACCOUNTS` | アカウントレジストリが持つアカウントの最大数（アカウントを削除するのは運用者だけ）。上限に達すると、`POST /accounts`と、新しいアカウントを作る確認を`503`で断る。残るリスク: 使い捨ての鍵で費用をかけずに登録できるため、`ACCOUNTS_PER_MINUTE`の範囲で登録を続けると、上限まで埋めて、ほかの利用者の登録を断らせることができる（いまのサーバーは、署名の検証にも上限にもアカウントの有無を使わないため、登録できないことの影響は小さい。アカウントで何かを許可・制限するようにするときは、このリスクを見直す）。数はプロセスごとに数える（起動時と、上限に達したとき）ため、複数のプロセスで同じファイルを使うと、合わせて上限を超えうる。正の整数でなければ起動時にエラーになる | `100000` |
| `WEB_UI_ENABLED` | `/`で閲覧用のWebページ（`web/`、TODO-031）を配信するか。`false`でAPIだけを提供する。`true`・`false`（大文字・小文字は区別しない）以外の値は起動時にエラーになる。localhost以外へ公開する場合は§5のTLSの注意を参照 | `true` |

表の「接続元IP単位」「接続元IPあたり」の制限は、接続元がIPv4ならそのアドレスを、IPv6ならアドレスの上位64ビット（/64のプレフィックス）を単位とする（IPv4射影アドレスは、`::ffff:a.b.c.d`・`0:0:0:0:0:ffff:1.2.3.4`・`::ffff:0102:0304`等の表記を問わず、そのIPv4のアドレスとして扱う。`src/auth/clientKey.ts`）。IPv6では1つの利用者に/64がまるごと割り当てられることが多く、アドレス単位では、アドレスを替えるだけで枠を増やせるためである。そのため、同じ/64の中の利用者（同じ組織・家庭のネットワーク等）は、1つの枠を共有する。

**サーバー全体の上限の公平な配分と、残るリスク（TODO-062）**: サーバー全体の1分あたりの上限（`READS_PER_MINUTE`・`QSL_CREATIONS_PER_MINUTE`・`QSL_APPROVALS_PER_MINUTE`・`PENDING_LIST_PER_MINUTE`・`CALLSIGN_LOOKUP_PER_MINUTE`・`CALLSIGN_CLAIMS_PER_MINUTE`・`ACCOUNTS_PER_MINUTE`）は、公平に配分する（2026-11-22、TODO-062）。各上限の半分（端数は先着順の側）は先着順で使われ、残りは予約として、その1分間の要求がまだ2回未満の「単位」（IPv4のアドレス、またはIPv6の/48。/48の中の/64はすべて同じ単位）だけが使える。そのため、少数の接続元が先着順の部分を使い切っても、それまで要求していなかった単位は、その上限について1分あたり2回までは通る。ただし、先着順の部分が使い切られている間は、1つの単位（同じIPv4アドレスを共有するCGNATの利用者や、同じ/48から/56や/64を配る事業者〔携帯回線等〕のIPv6の利用者は、まとめて1つの単位になる）は各上限について1分あたり2回までに限られる。`get`（承認待ちのカードでは読み取り4回）や、`pending`の直後の`approve`のように、同じ上限を3回以上使うコマンドは`429`になりうるため、1分ほど待ってやり直す。残るリスク: 予約まで使い切るには、予約の量の半分の数の、別々の単位（IPv4のアドレスかIPv6の/48）が要る。既定値では、`READS_PER_MINUTE`（600）で約150、`QSL_APPROVALS_PER_MINUTE`（60）と`CALLSIGN_LOOKUP_PER_MINUTE`（60）で15、`QSL_CREATIONS_PER_MINUTE`（30）と`CALLSIGN_CLAIMS_PER_MINUTE`（30）で8、`PENDING_LIST_PER_MINUTE`（20）で5、`ACCOUNTS_PER_MINUTE`（30）で8である（先着順の半分を使い切る数個の接続元を除く）。カウントは1分ごとに戻るため、同じ単位の組を毎分使い続けられる。Torの出口ノード（千程度）や安価なプロキシーの多数のアドレス、/32のような大きなIPv6のプレフィックスを持つ相手には、なお可用性を損なわれうる（`429`は、ハッシュロックをアナウンスする前に返るため、資金は失われない。このリスクは2026-11-22にユーザーが受け入れた）。この公平な配分は、`req.ip`が正しいこと（`TRUST_PROXY`が実際のプロキシーの段数と合い、アプリのポートにプロキシーを通らずに届かないこと）を前提とする。誤った設定では、`X-Forwarded-For`の偽装で配分が無効になるほか、他人のアドレスを名乗って、その人の予約の枠を使い切れる。上限を3以下にすると、予約は1以下になり、ほぼ先着順に戻る（起動時に警告を出す）。その場合も、承認する局は、別のサーバーや自分でローカルに起動したサーバーを使って承認できる（同じチェーンに届く）。

`SYMBOL_NODE_URL`で指定するノードが疎通しない場合は、他の公開テストネットノードに切り替えてください（[Symbol公式のノード一覧](https://testnet.symbol.tools)等から確認可能）。

### 2.4 CLIクライアントの単独パッケージのビルドと公開（TODO-047）

CLIクライアントは、サーバーとは別に、npmのパッケージ`symqsl`（`packaging/cli/package.json`）として配布できる。中身は`client/`と、それが使う`src/`の8ファイル（`src/qsl/{message,types}.ts`・`src/http/{signatureBase,contentDigest}.ts`・`src/directory/{callsign,attestation}.ts`・`src/log/{adifValues,message}.ts`）をJavaScriptにしたものと、実行時の依存一式である。開発用ツールは含まない。

```bash
npm ci
npm run build:cli     # dist-cli/package/ を作り、dist-cli/symqsl-<版>.tgz にまとめる
```

`build:cli`（`scripts/build-cli-package.mjs`）は、次のことを行い、どれかに違反すれば失敗する（番号は内容の区別で、実行の順序とは一致しない。6の照合、7の除去と8の置き換えは、4の後、5の前に行う）。

1. リポジトリの`package.json`と`packaging/cli/package.json`の`version`が同じであることを確かめる。版番号は、リポジトリ（サーバー・CLI・Webページ）とCLIの単独パッケージで1つである（TODO-069）。CLIの`--version`は、`client/`の1つ上の`package.json`（リポジトリを複製した場合はリポジトリの、インストールした場合はパッケージの）`version`を表示する。版ごとの変更は、リポジトリ直下の`CHANGELOG.md`に記録する。
2. `packaging/cli/package.json`で固定した`symbol-sdk`の版が、リポジトリで試験している版と同じであることを確かめる。
3. リポジトリの`package-lock.json`をCLIに必要な分だけに絞り込んで`npm-shrinkwrap.json`を作り、すべての版がリポジトリで試験した版と同じで、インストールスクリプトを持つパッケージが無いことを確かめる。
4. その依存一式をパッケージに同梱する（`bundleDependencies`）。利用者がインストールするとき、レジストリから他に何も取得しないため、後から公開された別の版や差し替えられた版が、秘密鍵を入力する端末に入ることはない。npmは依存先の`npm-shrinkwrap.json`に必ずしも従わないため、同梱で固定する。
5. パッケージに入るファイル（同梱した依存を除く）が、決められた一覧とちょうど一致することを確かめる。
6. 同梱物のライセンスを確かめる（TODO-068）。同梱する依存一式（パスと版）が、確認済みの一覧`packaging/cli/third-party/inventory.json`とちょうど一致すること、各パッケージの`package.json`のライセンスの記載が一覧の`declared`と同じであること、一覧の`license`が許可リスト（MIT・ISC・BSD-2-Clause・BSD-3-Clause・Apache-2.0・MPL-2.0・BlueOak-1.0.0）にあるか、無ければ例外の理由（`exception`）が書かれていることを確かめる。そのうえで、各パッケージのライセンスの文面を集めた`THIRD_PARTY_NOTICES.md`を作り、パッケージに入れる。配布物にライセンスのファイルが無いものは、`packaging/cli/third-party/licenses/`に置いた文面（出典つき）を使う。そのうちパッケージのREADMEから取った文面は、READMEにそのまま含まれていることを確かめる。依存を更新して同梱物が変わると、このビルドは失敗する。新しい版のライセンスを確かめてから一覧を手で直す。
7. CLIが読み込まないブラウザ用のビルド（`symbol-sdk`の`dist/`、`bitcore-lib`の`bitcore-lib.js`）を、同梱する複製から取り除く。`symbol-sdk`の`dist/`には、ソースマップによると103のパッケージ（そのうち51は同梱物に無いもの）と、ライセンスの無いwasmのクレートのブラウザ版が埋め込まれていて、そのまま同梱するとそれらも再配布することになるためである。取り除くパスと理由は一覧の`removed`に書き、`THIRD_PARTY_NOTICES.md`にも記載する（同梱する複製は、そのためnpmの配布物とは異なる）。取り除く前に、4の`npm ci`が、各パッケージのtarballを、3で照合した`integrity`と突き合わせる（取り除く前のnpmの配布物そのものを確かめる）。取り除きと8の置き換えの後、`npm ci`が残す控え（`node_modules/.package-lock.json`）を消す。控えより後の変更が10ミリ秒以内だと、npmはこの控えを信じ、依存の`package.json`の`files`を見ずに入れるファイルを選ぶため、同じコミットでも中身が変わりうる（TODO-102）。
8. ライセンスの記載も文面も無い`symbol-crypto-wasm-node`（リスクR5）は再配布せず、本プロジェクトが書いた代わりのパッケージ（`packaging/cli/stub/symbol-crypto-wasm-node/`、symqslのMITライセンス）を同じ名前と版（0.1.1）で同梱する（TODO-068の(6)、決定ログ2026-12-01・2026-12-13）。`symbol-sdk`はこれを静的に読み込むが、呼ぶのはWebAssembly版のEd25519を使うときだけで、CLIは`SYMBOL_SDK_NO_WASM`を設定してJavaScriptの実装を使うため呼ばない（TODO-080）。代わりのパッケージは、`symbol-sdk`が読み込む名前だけを持ち、関数はどれも呼ばれると例外を投げる（誤って使われても、別の実装で黙って署名することはない）。一覧ではこの項目に`replacedBy`（代わりのパッケージの場所と理由）を書き、`THIRD_PARTY_NOTICES.md`にも記載する。ビルドは、代わりのパッケージの名前と版が一覧と同じであることを確かめて置き換え、`LICENSE`を加え、`npm-shrinkwrap.json`の項目から、上流のtarballを指す`resolved`と`integrity`を消す。`client/wasmStub.test.ts`が、代わりのパッケージの名前が`symbol-sdk`の読み込む名前とちょうど一致すること、版がロックファイルの版と同じこと、`HashMode`の値が上流と同じこと、関数が例外を投げることを確かめる。リポジトリを複製して使うCLI（`npm run client --`）とテストは、上流のパッケージをそのまま使う。

CIは、作ったパッケージを空のプロジェクトに`--ignore-scripts`・`--offline`・空のキャッシュでインストールし（レジストリから何も取得しなくてもインストールできることの確認）、`symqsl`コマンドが起動し、使い方の案内がその版を明示した`npx symqsl@<版>`の形であることと、`symqsl --version`の表示が`packaging/cli/package.json`の版と一致することを確かめる。

**公開の手順**（メンテナーの作業。名前の確保〔手順1〕は2026-11-14に、利用者が使う最初の版0.1.0の公開は2026-12-20に実施済み）:

1. **名前の確保**（2026-11-14に実施済み。[TODO-052](../../todo/TODO.md)）: npmの名前`symqsl`を第三者が先に登録すると、`npx symqsl`を実行した利用者が偽物を実行し、秘密鍵を盗まれうる。リポジトリの公開（TODO-006）の前に、2段階認証を有効にしたメンテナーのnpmアカウントで、**コードも`bin`も含まない仮の版`0.0.0`**（`package.json`と、未公開である旨のREADMEだけ）を公開して名前を確保する。利用者が実際に使う版は、手元のPCからは公開しない（[TODO-052](../../todo/TODO.md)）。名前を確保したら、`npm access set mfa=publish symqsl`で、公開に2段階認証を必須にする。
2. **GitHub側の保護**: (a) リポジトリの環境`npm-release`を作り、承認者（required reviewers）を設定し、実行できるタグを`cli-v*`に限る。(b) タグのルールセットで、`cli-v*`のタグを作れる人を限り、タグの更新（付け替え）と削除も禁止する。(c) **承認者は、承認の前に**、タグの付いたコミットが`main`にあることと、そのコミットで`.github/workflows/release-cli.yml`・`scripts/build-cli-package.mjs`と、比較のスクリプト（`scripts/compare-cli-package.mjs`・`scripts/packageCompare.mjs`）が変更されていないこと、前の公開版のタグからの変更（`git diff cli-v<前の版> -- <この4つのファイル>`）がすべてレビュー済みであることを確かめる（これらの変更は、版を上げるコミットより前の、別のコミットにする）。`--release`の検査（`main`にあるか等）は誤りを防ぐためのもので、安全の境界ではない（タグを付けられる人は、そのコミットで検査そのものを消せるため）。
3. **npm側の信頼できる公開元**: npmjs.comで、このリポジトリの`.github/workflows/release-cli.yml`を信頼できる公開元（trusted publisher）として登録し、環境名に`npm-release`を指定する（環境名を指定しないと、`environment:`の行を消した別のブランチのワークフローでも公開できてしまう）。許す操作は段階的な公開（stage publish）だけとし、公開（publish）とdist-tagの管理（manageDistTags）は許さない（2026-12-19、ユーザー判断。[TODO-096](../../todo/TODO.md)）。あわせて、パッケージのPublishing accessを「Require two-factor authentication and disallow tokens」にする。
4. **以後はCIから段階的に公開**（リポジトリの公開〔TODO-006〕の後。非公開のリポジトリからは来歴証明付きで公開できない）: リポジトリの`package.json`（と`package-lock.json`）と`packaging/cli/package.json`の`version`を同じ版に上げ、`CHANGELOG.md`の`## [Unreleased]`の節を`## [<版>] - YYYY-MM-DD`（公開の日付）に改め、末尾のリンクの定義に`[<版>]: https://github.com/LightSpeed-J/symqsl/releases/tag/cli-v<版>`を加え（以前の版があれば`compare/cli-v<前の版>...cli-v<版>`でもよい）、その節に残る公開前の文言（「To be released as …」「not been tagged」等）を消すか書き改め、`[Unreleased]`のリンクを`compare/cli-v<版>...HEAD`に改め、空の`## [Unreleased]`の節を先頭に置き直して`main`にコミットし、`cli-v<版>`のタグを付けてプッシュする（`--release`は、`CHANGELOG.md`にその版の日付付きの節とタグへのリンクが無い場合、日付が先の日付の場合、公開前の文言が残っている場合に失敗する。TODO-069、`scripts/changelog.mjs`）。ワークフローは2つのジョブに分かれている。`build`ジョブは、公開用の認証情報を持たずに、依存を`--ignore-scripts`でインストールし、型検査とビルド、`--offline`・空のキャッシュでのインストールの確認（lintと試験は、`main`のCIで済んでいるため、ここでは実行しない。開発用ツールが動く機会を減らすため。`--release`: 作業ツリーが汚れている場合、タグと版が食い違う場合、`main`に無いコミットの場合、`CHANGELOG.md`にその版の記載が無い場合は失敗）を行い、tarballとそのSHA-512を渡す。`publish`ジョブは、`npm-release`の承認を経て、npmのインストールもリポジトリのスクリプトも実行せずに、tarballのSHA-512を確かめ、来歴証明（provenance）付きで段階的に公開する（`npm stage publish`）。この時点では、版はレジストリに置かれるが、利用者には見えずインストールもできない。こうして、開発用の依存が乗っ取られても、公開用の認証情報には触れられないようにしている（`build`ジョブから受け取るハッシュは、スクリプトの文字列に埋め込まず、環境変数で受け取り、16進数128桁であることを確かめてから使う）。ただし、来歴証明が保証するのは「このワークフローがこのコミットからビルドした」ことであり、ビルドに使った開発用ツール（TypeScript等）が改ざんされていないことまでは保証しない。ワークフローのアクションはコミットのSHAで固定している。長期間有効なnpmのトークンはどこにも置かない。
5. **npm上での承認**（TODO-096）: 段階的に公開された版は、メンテナーが2段階認証つきで承認するまで公開されない。そのため、GitHubのアカウントやワークフローが乗っ取られても、それだけではnpmに公開できない。ただし、ワークフローの実行の要約に出るハッシュは、その実行が置いたものであることを示すだけで、その実行が自分の始めたものであることは示さない。メンテナーは手元のPCで、まず、(f)のために、リポジトリの、タグのコミットの変更の無い作業ツリーで`npm ci --ignore-scripts`と`npm run build:cli -- --release`を実行しておく（開発用の道具を、npmにログインした状態で動かさないため、ログインの前に行う）。`npm login`の後、`mktemp -d`で作った空のディレクトリの中で、次をすべて確かめてから承認する。(a) 自分の実行の`npm stage publish`の段階が成功していること、`npm stage list symqsl`で、その版の段階的な公開がちょうど1つだけであること（自分の実行の段階的な公開が失敗した〔例: 版が既にある〕、2つ以上ある、または自分が始めていない版がある場合は、どれも承認せず、アカウントやワークフローが破られた兆候として調べる。先に誰かが同じ版を置くと、自分の実行は失敗し、一覧には相手の1つだけが残る）。(b) その公開を置いたワークフローの実行が、自分が`npm-release`で承認した実行であり、自分がプッシュしたタグとコミットのものであること（GitHubのActionsの画面で、実行・タグ・コミットのSHAを確かめる）。(c) `npm stage view <stage-id>`で、置いたのが信頼できる公開元であること、タグが`latest`であること、置かれた日時がその実行と合うこと。(d) `npm stage download <stage-id>`で取得したtarballのSHA-512（`shasum -a 512 <ファイル>`、Linuxでは`sha512sum`）が、その実行の要約（Summary）に出ている「Tarball SHA-512」と一致すること。(e) `npm stage view`に出る状態（`status`）が`staged`であること（`validating`は、npmの側の検証がまだ終わっていないことを示すと考えられる。数分待って見直し、それ以外の状態なら承認しない）。レジストリに記載される依存（`dependencies`・`optionalDependencies`・`peerDependencies`・`bundleDependencies`）・スクリプト（scripts）・`bin`は、`npm stage view`には（`--json`でも）出ない（2026-12-26、npm 11.21.3）ため、承認の直後に確かめる。もし出るようになっていれば、tarballの中の`package/package.json`と同じであることをここで確かめる。(f) 同じtarballが、手元で作り直したものと同じ中身であること: 空のディレクトリではなく、ログインの前に作り直した作業ツリーで、`npm run release:compare -- --identical <取得したtarballの絶対パス>`が`IDENTICAL`と表示し、終了コード0で終わること（圧縮の結果は環境で変わるため、圧縮を解いた中身を比べる。tarballは展開も実行もしない。TODO-102）。(d)は、ビルドのジョブが作ったものと同じことしか示さないが、(f)は、そのジョブの環境だけで行われた改ざんにも気付ける。ただし、両方が使う開発用の依存（TypeScript等）が改ざんされていれば、気付けない。違う場合は、Node.jsとnpmの版をワークフローの実行のログと合わせてやり直し、それでも違えば、理由が分かるまで承認しない。確かめたら`npm stage approve <stage-id>`で承認する。条件に合わない版は`npm stage reject <stage-id>`で取り除く（承認も取り除きも2段階認証を求められ、取り除いた版は戻せない）。承認の後、すぐに、次の3つを確かめる。(1) `npm view symqsl@<版> dist.attestations`で、来歴証明が付いていること。(2) `npm view symqsl@<版> dist.integrity`が、確かめたtarballのもの（`openssl dgst -sha512 -binary <ファイル> | openssl base64 -A`の結果の前に`sha512-`を付けたもの）と同じであること。(3) `npm view symqsl@<版> --json dependencies optionalDependencies peerDependencies bundleDependencies scripts bin`の結果が、そのtarballの中の`package/package.json`と同じであること（レジストリの記載とtarballの中身の食い違いに気付くため。無い項目は表示されないので、両方に無ければ同じとみなす）。来歴証明が無いか、どれかが違えば、その版を案内せず、すぐに下の「乗っ取りや悪意のあるコードが疑われるとき」に従う。承認は、手元のPCから公開することにはならない（公開されるのは、ワークフローが段階的に公開したtarballそのものである）。

   **失敗したとき**（TODO-097）: タグは付け替えも削除もできない（手順2(b)）ため、版の番号は、タグを付けた時点で使い切ったものと考える。(1) タグを付ける前に、`main`にコミットしてプッシュした後、手元で`npm run build:cli -- --release`を実行し、`CHANGELOG.md`と`main`の検査が通ることを確かめる（タグと版の照合は、GitHub Actionsの中でだけ行われる）。続けて`npm run release:compare`で、npmにある最新の版との差を見る（自分のコードの差の一覧が、`CHANGELOG.md`に書いた変更に合うこと。同梱した依存に差があれば一覧にして終了コード1で終わるので、意図した更新かを確かめる）。(2) タグを付けたコミットの誤り（`CHANGELOG.md`の誤り、ワークフローの誤り等）で失敗した場合は、そのタグは使わず、版を上げて（例: 0.1.1）手順4からやり直す。使わなかった版の`CHANGELOG.md`の節は消さず、その節の先頭に、タグは付けたが公開しなかったこと（例: 「Tagged as `cli-v0.1.0` but not published: the release failed. See 0.1.1.」）を書き、新しい版の節を別に設ける。(3) 一時的な失敗（ネットワークの障害等）なら、GitHubのActionsの画面で同じ実行を「Re-run failed jobs」でやり直せる（`build`ジョブが済んでいれば、その成果物〔7日間残る〕をそのまま使う。「Re-run all jobs」はtarballを作り直す。`npm-release`の承認はもう一度求められる）。`publish`ジョブが`npm stage publish`の段階で失敗した場合は、やり直す前に`npm stage list symqsl`を見る。その版が置かれていれば、手順5の(a)のとおり、どれも承認しない。`npm stage reject`で取り除き、(b)(c)で、置いたのが信頼できる公開元で、日時がその実行の`npm stage publish`の段階の間であるかを調べる。そう言えない場合は、アカウントやワークフローが破られた兆候として調べ終えるまで、やり直さない。そう言える場合（送れたのに応答が失われた等）だけ、取り除いた後にやり直す（(4)により同じ版の番号を使える）。(4) `npm stage reject`で取り除いた版の番号は、もう一度段階的に公開できるが、一度承認して公開した版の番号は二度と使えない。公開ジョブの`npm stage publish`は、Node.js 26に付くnpm（2026-12-17のv26.15.1ではnpm 11.21.3）にあることを確かめてある。
6. 利用者が使う版（`0.0.0`の仮の版を除く）を公開する前に、テストネットでの実地の実証（TODO-002）が済んでいることを確かめる（2026-11-15に完了）。

**公開する基準**（2026-12-25、ユーザー判断。[決定ログ](../project-management/project-charter.md#5-意思決定ログ)、[TODO-099](../../todo/TODO.md)）: npmで配るのはCLIだけなので、新しい版を公開するかは、公開中の版のCLIの利用者に影響するかで決める。

| 区分 | 条件 | 時期の目標（確認した日から） |
|---|---|---|
| **A. 必ず、すぐ公開する** | 公開中の版で、次のどれかが確認された。(1) Critical/Highの脆弱性（重大度は[セキュリティレビュープロセス](../project-management/security-review.md)の定義による）。(2) 鍵の漏えい、資金の損失、意図しない署名、偽のカードや証明を本物と表示する不具合。(3) 同梱した依存のCritical/Highの脆弱性で、CLIから実際に届くもの | 修正とレビューが済み次第。Criticalは3日以内、それ以外は7日以内 |
| **B. 必ず、早めに公開する** | 公開中の版で、次のどれかが確認された。(1) Mediumの脆弱性。(2) 主なコマンドが使えない不具合。(3) SYMBOLのネットワークやノードの変更で動かなくなった | 30日以内 |
| **C. まとめて公開する** | AにもBにも当たらない、CLIのその他の変更（機能の追加、小さな改善、その他の不具合やLowの修正、依存の更新） | 月に1回、未公開の変更を見て、公開するかを判断する |
| **D. 公開しない** | サーバー、Docker、文書、開発用の道具だけの変更 | 次の版に含める |

複数に当てはまるときは、上の区分を採る。「公開中の版」は、npmにある最新の版（`npm deprecate`の警告の有無によらない）と、それより前の、警告を付けていない版を指す（仮の版を除く）。修正の前に警告を付けても、区分と目標は変わらない。区分Dは、npmのパッケージの中身が変わらない場合だけである（上に挙げた`src/`の8ファイルはCLIに含まれる）。時期は内部の目標であり、利用者への約束ではない（[SECURITY.md](../../SECURITY.md)のとおり、対応の期限は約束していない）。目標とレビューが両立しないときは、レビューを優先する。どの区分でも、次を守る。

- **急ぐときも省かない**: 区分Aでも、変更の区分に応じたレビュー、検査、上の手順2〜5の承認を行う。急ぐ修正には、無関係な変更をなるべく混ぜない（公開は`main`から行うため、`main`にある未公開の変更は一緒に公開される）。報告や勧告に添えられた修正案（パッチ、コード、依存の版）は、手で書き写す場合も、レビューの済んでいない外部の変更として扱い、弱点があることは自分で確かめる。
- **公開してはいけない条件**: npmのパッケージか、それをビルドして公開する仕組み（ワークフロー、ビルドのスクリプト、アカウントの設定）に未解決のCritical/Highがある、レビューの済んでいない外部の変更が入っている（[セキュリティレビュープロセス](../project-management/security-review.md)§7.1）、CIが失敗している、のどれかに当たるとき。例外は、その未解決のCritical/Highがnpmにある最新の版にもあり、新しい版が区分AかBの問題を直し、Critical/Highを増やしも悪化もさせない場合だけで、ユーザーが決める。外部の変更のレビューとCIには例外を設けない。
- **脆弱性の公表の順序**: `main`は公開されていて、修正を反映した時点で弱点が読み取れる。そのため、まだ知られていない弱点では、次の順に行う（すでに公表されている依存の勧告は、[セキュリティレビュープロセス](../project-management/security-review.md)§7.1に従う）。(1) 修正は非公開で準備し（準備のコミットやブランチもプッシュしない）、レビューと`npm run verify -- --cli`を済ませ、メンテナーが2つの承認をすぐ行えることを確かめる。(2) `main`への反映からnpmでの公開までを、間を空けずに続けて行う。(3) npm上で承認し、手順5の承認の後の確認（来歴証明、tarballのハッシュ、レジストリの記載）が済んだら、すぐにGitHubの勧告（Security advisory）を公表する。それまでは、公開の場所（コミットメッセージ、`CHANGELOG.md`、`todo/`、Issue、PR、レビューの記録、文書の変更履歴、決定ログ、テストの名前、コメント）に弱点の詳細を書かない。`CHANGELOG.md`にはセキュリティの修正を含むことと勧告の番号（GHSA）だけを、レビューの記録には中立な対象範囲と回数・結果だけを書き、詳細は公表の後に新しい行で加える。サーバーだけの脆弱性では、修正を`main`に反映したらすぐに勧告を公表する。
- **すぐ直せないとき**: 修正の目標に間に合わない、`main`に反映した日のうちにnpmで公開できない、または弱点がすでに知られているか悪用されているときは、修正を待たずに、勧告で回避策を利用者に知らせ、危険な版に警告を付ける。知らせるのは、影響する版と、避けること・行うことだけとし、弱点の原因や悪用の方法は書かない。
- **危険な版への警告**: 区分Aの修正と区分Bの脆弱性の修正を公開したら、影響するすべての版に、メンテナーが`npm deprecate 'symqsl@<版または範囲>' "<警告の文>"`で警告を付ける。版は必ず指定し（省くと直した版にも付きうる）、`npm view symqsl@<版> deprecated`で、影響する版だけに付いたことを確かめる。文には直した版の番号を書き、`@latest`は書かない（修正の前に付けるときは、使わないこと、直した版はまだ無いこと、勧告を見ることを書き、修正を公開したら書き直す）。警告は主にインストールのときに出るもので、すでにその版を使っている人には届かないことがあるため、必ず勧告も公表する。最新の版が影響を受けないときは、新しい版は公開せず、警告と勧告だけを行う（脆弱性でない不具合なら、警告だけでよい）。
- **乗っ取りや悪意のあるコードが疑われるとき**: 公開した版、同梱した依存、ビルドの道具、GitHubかnpmのアカウントのどれかが疑われるときは、CLIから届くかによらず区分Aとする。ただし、新しい版の公開を先にしない。まず、その版を実行しないこと、その版に入力した鍵は漏れたものとして扱うこと（資金を新しいアカウントに移す）を利用者に知らせ、npmにその版の削除を依頼し、アカウントを取り戻し、信頼できる公開元と環境`npm-release`の設定を確かめる。知らせるのは勧告と`npm deprecate`の警告による。片方のアカウントが疑われるときは、もう片方を使う。両方が疑われるときは、GitHubとnpmのサポートへの連絡を先にする（版の削除もnpmのサポートに依頼する）。取り戻した後、知らせた内容が書き換えられていないかを確かめる。原因が分かってから、新しい版を公開する。
- **版の番号**: 互換性が変わる変更や機能の追加を含むなら0.x.0（例: 0.1.0の次は0.2.0）、それ以外は0.1.xのように末尾の番号を上げる。失敗した版をやり直すときは、上の「失敗したとき」に従い、末尾の番号を上げる。
- **決める人**: 区分は、メインエージェントが根拠を付けて提案する。公開するかは、毎回ユーザーが決める。そのとき、未解決の指摘をすべて、理由とともに示す（[セキュリティレビュープロセス](../project-management/security-review.md)§6）。同梱した依存のCritical/Highが「CLIから届かない」という判断は、`security-critic`が確かめる。月に1回の判断は、前回の公開か判断の遅いほうから1か月が過ぎていたら、メインエージェントが作業の始めに提案し、下の「同梱物の脆弱性について」の`npm audit`も行って、日付と、公開するかどうか（公開するならその版）だけを[TODO-100](../../todo/TODO.md)に記録する。公表していない弱点が見つかったときは、会話の中でだけユーザーに伝え、弱点があることも`todo/`には書かない。

**同梱した依存の署名について**: 同梱した依存は、`symqsl`のtarballの完全性と来歴証明でまとめて守られる。個々の依存パッケージのnpmレジストリの署名（`npm audit signatures`）は、利用者の端末では確かめられない。その代わり、ビルド時に、各依存の完全性ハッシュ（`integrity`）と取得元（`registry.npmjs.org`）がリポジトリの`package-lock.json`と一致することを確かめている。

**同梱物の脆弱性について**: リポジトリの`npm audit --omit=dev`はサーバーの依存だけを見る（`symbol-sdk`はリポジトリでは開発用の依存のため）。CLIの同梱物は、`npm run build:cli`の後に`dist-cli/package`で`npm audit --omit=dev`を実行して確かめる。2026-12-06時点で報告されるのは、追跡中の2つの勧告（`bn.js`・`elliptic`）による5件（[TODO-046](../../todo/TODO.md)）だけである。ただし`npm audit`は、パッケージの中に取り込まれたコード（ロックファイルに現れないもの）を見ない。それらは一覧の`embedded`に記録し、手で追う。ブラウザ用のビルドを除くと次の3つである（(b)は単独パッケージには入らない）。(a) `symbol-sdk`の`src/impl/external/tweetnacl-nacl-fast-symbol.js`（tweetnacl-jsの改変版。パブリックドメイン。CLIの鍵の導出・署名・検証はすべてこれで行う〔`client/ed25519Backend.ts`、TODO-080〕）。(b) `symbol-crypto-wasm-node`の`symbol_crypto_wasm_bg.wasm`（`symbol-sdk`が既定で使うEd25519の実装。Rustのクレートを含み、そのうち`curve25519-dalek` 3.2.0はRUSTSEC-2024-0344〔4.1.3で修正〕の範囲にある。上流に`Cargo.lock`が無く、取り込まれたクレートの全体は分からない。[TODO-080](../../todo/archive/2026-12.md)）。CLIの単独パッケージは、2026-12-13から、これを含む上流のパッケージを同梱せず、8の代わりのパッケージを同梱する。リポジトリを複製して使うCLIは、これを読み込むが、`SYMBOL_SDK_NO_WASM`を設定して(a)のJavaScriptの実装を使うため呼ばない。(c) `bitcore-mnemonic`の`lib/pbkdf2.js`（上流の表示は「BSD License」のみで条文が無い。CLIは呼ばない）。

利用者には、`npx symqsl@<版>`のように版を明示して実行するよう案内する（READMEと`packaging/cli/README.md`のとおり）。版を付けない`npx symqsl`や`@latest`は、レジストリにその名前で置かれた最新のものを実行するため案内しない。リポジトリの複製からビルドした`.tgz`を使う場合は、空のディレクトリで`npm install --ignore-scripts <.tgzのパス>`でインストールし、そのディレクトリで同じ版を明示し、`--no-install`を付けて`npx --no-install symqsl@<版>`で実行する（npxは、そのディレクトリにインストールされた同じ版を使い、版が合わなければ、レジストリから取得せずに失敗する）。

## 3. 動作確認

```bash
curl http://localhost:3000/health
# => {"status":"ok"}
curl http://localhost:3000/network/params
# => {"currencyMosaicId":"...","feeMultiplier":"...","hashLockAmountXym":10,"hashLockDurationBlocks":"5760",
#     "maxApprovalWindowHours":47,"blockGenerationTargetSeconds":30,"maxMessageSize":1024,"network":"testnet"}
```

ブラウザで`http://localhost:3000/`を開くと、閲覧用のWebページ（QSLカードの参照と、このアドレスが関わる承認待ちの一覧）が表示されます（`WEB_UI_ENABLED=false`の場合は表示されません）。Dockerイメージにも含まれます。

QSLカードの作成・承認は秘密鍵の署名を伴うため、`curl`やWebページではなく、同梱のCLIクライアントで行います（[README](../../README.ja.md#cliクライアントclient)参照）。APIの詳細仕様は[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)を参照してください。

## 4. 運用

### 4.1 ログ

現状、構造化ログ基盤は導入しておらず、エラーは標準エラー出力に出力される（`src/app.ts`のエラーハンドラ）。サーバーの側の失敗（5xx）は`console.error`でスタックトレースを含めて、拒否した要求（4xxと、混雑時の503）は、大量の不正な要求でログが膨らみにくいよう`console.warn`で1行だけ（メソッド・パス・状態コード・理由。SYMBOLのノードの4xxなら、ノードへの要求と応答の先頭も）を出す（TODO-073）。接続元は出さないため、調べるにはリバースプロキシのアクセスログを使う。コンテナ実行環境のログ収集機能（CloudWatch Logs、Cloud Logging等、環境依存）でそのまま収集できる。

### 4.2 監視

- `GET /health`を死活監視に利用できる。
- 本システムはSYMBOLノードへの疎通に依存するため、`SYMBOL_NODE_URL`で指定したノードの死活も合わせて監視することを推奨する。

### 4.3 典型的なエラーと対処

| 事象 | 原因 | 対処 |
|---|---|---|
| `POST /qsl`が60秒程度で`502`を返す（`"The hash lock was announced but not seen to confirm; once it confirms, resubmit ..."`） | ハッシュロックが60秒以内に確定しなかった、または確定を確認できなかった（残高不足、手数料不足、ノード遅延・障害等） | 送信元アカウントの残高と、`SYMBOL_NODE_URL`のノードの同期状況を確認する。ハッシュロックが後で確定した場合は、CLIの`resubmit <保存されたファイル>`で完了できる |
| `POST /qsl`が`502`を返す（`"The node reports the hash lock failed (...)"`） | ノードがハッシュロックを失敗と判定した（残高不足等） | 括弧内の失敗理由を確認する。一度も確定していなければ何もロックされていない。保存ファイルは、承認期限を過ぎるまで残しておく |
| ノードを使うすべての要求が`502`を返す（`"fetch failed"`等。サーバーのログに`unexpected redirect`） | `SYMBOL_NODE_URL`がリダイレクトする（`http://`から`https://`へ等）。サーバーはノードのリダイレクトに従わない | `SYMBOL_NODE_URL`を最終的なURLにする |
| `POST /qsl`が`502`を返す（`"... was refused (by the node or a proxy in front of it) ..."`） | ハッシュロックの確定後、ノードまたは前段のプロキシがアグリゲートを拒否した | プロキシの設定やノードの状態を確認する。別のsymqslサーバー（`--server`）への`resubmit`なら成功しうる |
| `POST /qsl`が`400`を返す（`"... does not match ..."`、`"... invalid signature for this network"`等） | 署名済みペイロードが、サーバー側の事前検証（[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)の15項目）を満たさない。CLIクライアントとサーバーが別のネットワーク（ジェネレーションハッシュシード）を前提にしている場合にも起こる | CLIクライアントとサーバーのバージョン、およびサーバーの`SYMBOL_NODE_URL`がテストネットのノードを指しているかを確認する |
| `POST /qsl`が`400`を返す（`"... addressed to its own issuer ..."`、`"... QSL message is N bytes ..."`、`"... signedAggregatePayload fee is below ..."`） | 自局宛てのカード、ネットワークの上限を超えるメッセージ、最低手数料に満たないアグリゲートを、ハッシュロックを預ける前に拒否した（[外部設計書 3.3節](../external-design/external-design.md#33-post-qsl--qslカードの作成)の13〜15項目目） | 相手局の公開鍵、`comment`等の長さを見直して作成し直す。同梱のCLIは、通常はこれらを送信前に拒否する |
| `POST /qsl`が`502`を返す（`"The hash lock confirmed, but announcing aggregate ... failed; resubmit ..."`） | ハッシュロックの確定後、アグリゲートのアナウンスが3回とも失敗した（ノードやプロキシの障害等） | 原因を取り除いてから、CLIの`resubmit <保存されたファイル>`で同じ内容を再送する。新たなハッシュロックは不要。承認期限の1時間前まで再送できる（TODO-036） |
| CLIが`"The server's Symbol node is on ..., but this command is for ..."`で終了する | サーバーの接続先ノードのネットワークと、利用者が選んだネットワーク（`--network`、既定はテストネット）が違う | 接続先のサーバーが正しいかを確認する。メインネットを使うつもりなら`--network mainnet`を付ける |
| `POST /qsl`が`400`を返す（`"... deadline ... ahead of network time (check the client clock)"`） | CLIクライアントを実行した端末の時計が、ノードのネットワーク時刻と大きくずれている | 端末の時計をNTP等で合わせてから、`create`をやり直す（何もアナウンスされていないため、費用はかからない） |
| `GET /qsl/pending`が`503`を返す | 一覧の処理が同時に4件（同じ接続元からは1件）を超えた | `Retry-After`の秒数（10秒）だけ待って再試行する |
| `POST /qsl`が`503`を返す | ハッシュロックの確定待ちをしているリクエストの数が、`MAX_CONCURRENT_QSL_CREATIONS`（全体）、`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`（署名者ごと）または`MAX_CONCURRENT_QSL_CREATIONS_PER_IP`（接続元ごと）に達している | `Retry-After`ヘッダーの秒数（30秒）だけ待って再試行する。正常な利用で頻発する場合は上限を引き上げる |
| 署名付きのリクエストが`503`（`"Server busy; retry later"`）を返し、ログに`[auth] the replay cache is full`と出る | リプレイ防止のために覚えておく組の数が`NONCE_CACHE_MAX_ENTRIES`に達した（`AUTH_MODE=required`のとき） | 組が期限切れになれば受け付ける（`Retry-After`の秒数以上待つ）。システムの時計が戻っていないか確かめる。多数の接続元から続く場合は、接続元を確かめ、必要なら上限を引き上げる |
| `POST /qsl`が`409`を返す（CLIでは`"This QSL card is already being submitted"`） | 同じ申請（`hashLockTransactionHash`が同じもの）が処理中のときに、再送した | 最初のリクエストの結果を待つ。その後、`GET /qsl/:hash`で状態を確認する |
| CLIの`create`が`"... above the ... limit"`または`"... below the ... minimum"`で終了する | サーバーが返した手数料乗数・ハッシュロック量・期間が、CLIの上限を超えている、または期間が下限を下回っている。サーバーの`HASH_LOCK_DURATION_BLOCKS`等の設定が既定の範囲外になっている場合と、サーバーの乗っ取りや偽サーバーへの接続の場合がある | 接続先（`--server`）が正しいかを確認する。正しく、かつネットワークの混雑等で手数料が上がっているだけの場合に限り、`--max-fee-xym`等で上限を変更する（メインネットでは、人が自分の端末で実行した場合だけ緩められ、AIのシェルと見分けられれば拒否される） |
| CLIの`create`が`"QSL card data would be refused by the contacted station's client: ..."`で終了する | QSLカードのデータが、承認できるQSLカードの制約（[外部設計書 2章](../external-design/external-design.md#2-データ定義-qslcarddata)。未知の項目、文字列でない項目、`comment`以外の非ASCII文字）を満たさない | メッセージに示された項目を直す（例: 数値を文字列にする、全角文字を半角にする、余分な項目を削除する） |
| CLIの`create`が`"QSL card data would be flagged as unacceptable to verifiers: qsoDateTimeUtc ..."`で終了する、またはADIFの読み込みが`"QSO_DATE must be YYYYMMDD"`・`"TIME_ON must be HHMM or HHMMSS"`で終了する | 交信日時が、存在するUTCの日時（`YYYY-MM-DDTHH:MM[:SS[.小数]]Z`）でない（例: 日本時間の`+09:00`付き、`T`の代わりに空白、2月30日）か、手元の時計より5分を超えて先（`is in the future`。日本時間をUTCに直さずに`Z`を付けた場合等）。`get`はこのようなカードを受け付けないものと警告するため、署名の前に止める。何も送信していない | コンピューターの時計を確かめる。日本時間から9時間を引いてUTCにし、`2026-09-12T10:00:00Z`の形で書く。ADIFでは`QSO_DATE`を8桁、`TIME_ON`を4桁か6桁にする |
| CLIの`approve`が`"Refusing to approve ..."`で終了する | 承認対象が、自局宛てのQSLカードそのものではない（他のトランザクションが埋め込まれている、宛先が別の局、取得した値が改ざんされている等）。または承認対象のメッセージが、厳密な復号の条件（[外部設計書 3.4節](../external-design/external-design.md#34-post-qslhashapprove--qslカードの承認)。不正なUTF-8、必須項目の欠落、未知の項目、`comment`以外の非ASCII文字、正規形でない等）を満たさない | 承認しない。意図せず受け取った承認依頼であれば、送り主を確認する。ハッシュの指定誤りがないかも確認する |
| `GET /qsl/:hash/pending`が`404`を返す（CLIの`approve`の失敗として表示される） | 指定したハッシュが承認待ちではない（未アナウンス、承認済み、期限切れ、ハッシュの誤り） | `GET /qsl/:hash`で状態を確認する |
| `GET /qsl/:hash/pending`が`409`を返す | 承認待ちのトランザクションがQSLカードの形ではない | 承認しない |
| `GET /qsl/:hash`が`409`を返す | 確定済みのトランザクションが、symqslのQSLカードの形ではない（1つのアカウントだけで確定させた等。[外部設計書 3.5節](../external-design/external-design.md#35-get-qslhash--qslカードの参照)） | QSLカードとして扱わない |
| `GET /qsl/:hash`が`404`を返す | 指定したハッシュのトランザクションが存在しない、まだアナウンスされていない、または承認されないまま期限を過ぎてから時間が経った（ノードが状態を保持しなくなる。実地では未確認、TODO-057） | ハッシュの指定誤りがないか確認する |
| `400`が返る（`"... must be a 64-character hex string"` 等） | ハッシュの形式が不正、または署名済みペイロード・コサインの形式が不正。symqsl自身の事前検証（`src/routes/validation.ts`）で検出したもの | リクエストの該当パラメータを確認する（通常はCLIクライアントが正しい形式で送信するため、直接APIを呼んでいる場合に発生しやすい） |
| `approve`実行時に`400`（`"cosignature.parentHash must match the :hash path parameter"`） | 承認対象のハッシュとコサインの対象が一致していない | CLIクライアントに渡す`aggregateTransactionHash`が正しいか確認する |
| `POST /qsl/:hash/approve`が`400`を返す（`"cosignature.signature does not verify ..."`、`"cosignature was not signed by the authenticated request signer"`） | コサインの署名が`parentHash`への署名として正しくない、またはコサインの署名者とリクエスト署名の`keyid`が違う（[外部設計書 3.4節](../external-design/external-design.md#34-post-qslhashapprove--qslカードの承認)） | 同梱のCLIでは通常起こらない。直接APIを呼んでいる場合は、コサインとリクエストに同じ鍵で署名しているかを確認する |
| `429`（`"Rate limit exceeded"`）が返る | 接続元IP単位・署名者単位・サーバー全体のいずれかのレート制限を超えた（[外部設計書 4章](../external-design/external-design.md#4-エラー応答)。§2.3の各上限）。署名付きのリクエストでは、接続元の単位（IPv4のアドレスまたはIPv6の/48）がリプレイ防止の組の持ち分（`NONCE_CACHE_MAX_ENTRIES`）を使い切った場合もある（ログに`[auth] … held its share of the replay cache`と出る） | 1分ほど待って再試行する（リプレイ防止の組の持ち分の場合は、`Retry-After`の秒数（既定122秒）以上待つ。空くまでに2〜6分ほどかかる。1つの単位から多数の署名付きのリクエストが来ている）。正常な利用で頻発する場合は、該当する上限を引き上げる。リバースプロキシの配下で全利用者に起こる場合は、`TRUST_PROXY`の設定を確認する。`POST /qsl`・`POST /qsl/:hash/approve`や、`approve`・`create`の最初の問い合わせ（`GET /qsl/:hash/pending`・`GET /network/params`）で続く場合は、サーバー全体の枠が使い切られている可能性がある（§2.3の残るリスク）。承認する局は、別のサーバーや自分で起動したサーバーで承認できる |
| CLIの`create`が`"... is not valid UTF-8 (Shift_JIS or another encoding?) ..."`で終了する | `--adif-file`または`--qsl-data`のファイルがUTF-8でない（ロギングソフトがShift_JISで出力したADIF等）。誤った文字のまま署名して恒久的な記録にしないため、拒否する | ロギングソフトの出力の設定、または`iconv -f SHIFT_JIS -t UTF-8`等でUTF-8に変換してから`create`をやり直す（何も送信されていないため、費用はかからない） |
| CLIの`get --format adif`が`"WARNING: ... left out: ADIF (.adi) fields can only hold printable ASCII ..."`を表示する | カードの項目（日本語のコメント、制御文字等）に、表示可能なASCII文字以外が含まれる。または、他のクライアントが作ったカードで、項目の値が文字列でない（数値・配列・オブジェクト）。ADIF（.adi）には書けないため、その項目を出力しない | 必要なら、`get`（`--format adif`無し）のJSONで全項目を確認する |
| CLIが`"The server did not say which Symbol network its node is on ..."`で止まる | サーバーの`GET /network/params`の応答に`network`が無い（古いサーバー、またはsymqslでないサーバー）。CLIは、ネットワークの分からないサーバーを使わない（TODO-064） | サーバーを更新する。または、別のサーバーを`--server`で指定する |
| CLIの`get`が`"WARNING: ... symqsl's approve would not have shown this card as it is ..."`を表示する、または`--format adif`で`"Not exported as ADIF: ..."`で止まる | カードのメッセージが、承認時の厳密な規則を満たさない（他のクライアントが作ったカード等）。または、サーバーの`data`がメッセージのバイト列と一致しない（TODO-064） | 証拠として扱う前に、[検証手順書](../user-guide/verification-procedure.md)§3.2の手順で、メッセージのバイト列を自分で確かめる |
| CLIの`register`が`"registration challenge: ... must be ... lowercase hex characters"`で終了する | サーバーが返したチャレンジの`challengeId`・`nonce`が、決められた形式（32桁・64桁の小文字の16進数）でない。古いまたは不正なサーバーの可能性がある | 何も署名していない。接続先（`--server`）が正しいかを確認する |
| アグリゲートボンデッドが期限切れで確定しない | 交信相手局が承認（コサイン）を行わないまま、アグリゲートの期限（`create`の出力の`approvalDeadlineUtc`。既定では作成から約47時間）を過ぎた | 期限が切れたカードは承認できず、ハッシュロックしたXYMは戻らない（サーバー側で救う方法は無い）。`create`が表示する依頼文（ID・承認期限・承認のコマンド）を交信相手局へ送り、期限内に`approve <ID>`で承認するよう依頼する（`pending`の一覧は取りこぼしがありうる）。期限を過ぎた場合は、相手局が期限内に承認できることを確かめてから`create`で作り直す。利用者の進め方は[エンドユーザ向けの文書](../user-guide/user-guide.md)§6の運用ルールを参照 |
| CLIの`claim`が`"The server reports that the node REFUSED the claim: <コード> ..."`で終了する | ノードが申告を拒否した（`Failure_Core_Insufficient_Balance`は、手数料に足りるXYMがアカウントに無い） | サーバーの報告であるため、迷ったら`lookup <コールサイン>`で確かめる。理由を取り除いて`claim`をやり直す。署名したアカウントのアドレス（`claim`が表示する）が意図したものかも確かめる |
| CLIの`claim`が`"WARNING: the claim is not confirmed after 2 minutes ..."`で終了する | 申告がまだ確定していない（ノードが混んでいる等） | しばらくして`lookup <コールサイン>`で確かめる |
| CLIの`create`・`claim`が`"The account holds ... but ... needs up to ...; nothing was sent"`で止まる | サーバーが報告したアカウントの残高が、費用（`create`はハッシュロックと手数料、`claim`は手数料）に足りない（TODO-058） | アカウントにXYMを入れてやり直す。署名したアカウントのアドレスが意図したものかも確かめる |
| CLIの`claim`が`"The server is busy, so the claim's progress cannot be checked now ..."`で終了する | 申告は送信済みだが、確定を確かめる`GET /transactions/:hash/status`が、読み取りの上限（`READS_PER_IP_PER_MINUTE`または`READS_PER_MINUTE`）に達した | しばらくして`lookup <コールサイン>`で確かめる。`claim`をやり直す必要はない |

## 5. セキュリティに関する重要な注意

localhost以外へ公開する場合は、リバースプロキシ等でTLS（HTTPS）を必須とし、HSTS（`Strict-Transport-Security`）ヘッダーを付けてください（symqsl自体はHTTPだけを話します）。閲覧用のWebページを平文のHTTPで配信すると、通信経路上の第三者がページを書き換え、偽の承認待ちの一覧や、秘密鍵の入力欄を差し込むことができます（本物のページは秘密鍵を求めません。[エンドユーザ向けの文書](../user-guide/user-guide.md)§2参照）。HTTPSにしたうえで`TRUST_PROXY`も設定してください（§2.3）。

秘密鍵はこのAPIサーバーに送信・保持されません。QSLカードの作成・承認はCLIクライアント（`client/`）が利用者のローカル環境で署名してから、署名済みのトランザクションのみをこのAPIサーバーに送信します。

サーバー・クライアント間の認証（RFC 9421サブセットに基づく自己署名リクエスト、[アーキテクチャ設計書 7.2節](../architecture/architecture.md#72-認証方式)参照）は実装済みだが、**既定の`AUTH_MODE=observation`では未署名リクエストも通してしまう**（検証結果をログ出力するのみ。Dockerのイメージは`required`を既定にしている。§2.2、TODO-093）。公開する前に`AUTH_MODE=required`とあわせて、利用者が接続するホストとポートを`PUBLIC_AUTHORITY`に設定すること（無いと起動しない。§2.3、TODO-029）。インターネットに公開する構成、または実資産を扱うメインネットでの運用の前に、必ず`AUTH_MODE=required`へ切り替えてください。テストネットでのエンドツーエンドの実証（[TODO](../../todo/TODO.md) TODO-002）は2026-11-15に`AUTH_MODE=required`で完了したが、メインネットでの実証（TODO-050）はまだ行っていない。`AUTH_MODE=required`に切り替えていない状態のAPIサーバーは、ネットワーク到達可能な相手が誰でも署名なしで呼び出せる**開発・検証用のMVP**として扱ってください。

## 6. 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1.0 | 2026-09-12 | 初版作成 |
| 0.2.0 | 2026-09-13 | クライアント側署名（`client/`CLI）への移行に伴い、§1.2・§3・§4.3・§5を更新 |
| 0.3.0 | 2026-09-13 | Dockerビルド・起動を実環境で検証済みに更新（§2.2、TODO-005） |
| 0.4.0 | 2026-09-17 | 認証方式（設計決定・未実装）に関する§5の記述を更新。設計自体は決定済みであることを明記し、アーキテクチャ設計書7.2節への参照を追加（従来の「別途の設計検討が完了するまで」という表現は設計未着手であるかのように読めたため） |
| 0.5.0 | 2026-09-22 | サーバー・クライアント間認証とアカウントレジストリの実装完了（TODO-028）を反映。§2.3に新しい環境変数（`AUTH_MODE`等）を追加、§5を実装済みの挙動（既定`observation`のリスクと`required`への切り替え）に更新 |
| 0.6.0 | 2026-10-08 | §2.3に`MAX_CONCURRENT_QSL_CREATIONS`・`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`を追加。§4.3に`POST /qsl`の`400`（事前検証）・`503`（同時実行数の上限）・`409`（処理中の重複）と、CLIの支出上限による終了を追加（TODO-015・TODO-016） |
| 0.7.0 | 2026-10-09 | §4.3に、CLIの`approve`が承認対象の検証で拒否する場合、`create`が承認できないデータを拒否する場合、`GET /qsl/:hash/pending`の`404`・`409`を追加（TODO-032） |
| 0.8.0 | 2026-10-09 | §4.3に、期限の検証による`400`（端末の時計のずれ）を追加（TODO-040） |
| 0.9.0 | 2026-10-09 | §2.3に`TRUST_PROXY`・`PENDING_LIST_PER_MINUTE`を追加。§4.3に`GET /qsl/pending`の`503`を追加し、アグリゲートの期限切れの説明を承認期限に合わせて修正（TODO-040） |
| 0.10.0 | 2026-10-10 | §2.3に`WEB_UI_ENABLED`を、§3に閲覧用のWebページの確認方法を追加（TODO-031） |
| 0.11.0 | 2026-10-10 | TODO-031のレビュー指摘を反映。§2.3の設定項目の並びを整理し、`WEB_UI_ENABLED`が`true`・`false`以外でエラーになることを追記。§4.3に`GET /qsl/:hash`の`409`を追加。§5に、localhost以外へ公開する場合のTLS・HSTSの必須化を追記 |
| 0.12.0 | 2026-10-25 | §1.2に、CLIクライアントだけを使う端末での`npm ci --ignore-scripts`を追記（依存パッケージの脆弱性対応のセキュリティレビューの指摘） |
| 0.13.0 | 2026-10-25 | §2.3の`SYMBOL_NODE_URL`にメインネットでの運用を追記。§4.3に、`POST /qsl`の新しい`400`（自局宛て・メッセージの長さ・アグリゲートの手数料）と`502`（再送の案内）、CLIのネットワークの不一致を追加 |
| 0.14.0 | 2026-10-25 | §4.3: 60秒のタイムアウトの行を、現在の`502`の応答に合わせて改め、ハッシュロックの失敗・アグリゲートの拒否の`502`の行を追加。事前検証の項目数を15に修正（qa-criticラウンド2の指摘） |
| 0.15.0 | 2026-11-13 | §2.4にCLIクライアントの単独パッケージのビルドと公開の手順を追加（TODO-047・TODO-031の(b)） |
| 0.16.0 | 2026-11-13 | §1.2で単独パッケージを推奨。§2.4に依存の固定と同梱・ファイル一覧の検証、名前の確保・2段階認証・CIからの来歴証明付きの公開の手順を追記（security-critic・qa-criticの指摘） |
| 0.16.1 | 2026-11-13 | §2.4: 名前の確保を仮の版0.0.0で行うこと、`npm-release`環境とタグのルールセット、信頼できる公開元への環境名の指定、ビルドと公開のジョブの分離、同梱した依存の署名についての説明を追記（security-criticラウンド2の指摘） |
| 0.16.2 | 2026-11-13 | §2.4: 承認者の確認事項、タグの更新・削除の禁止、`--release`の検査は安全の境界ではないこと、CIからの公開はリポジトリの公開後であること、`build`ジョブを型検査とビルドに絞ったこと、ハッシュの受け渡し方、来歴証明が保証する範囲を追記（security-criticラウンド3の指摘） |
| 0.16.3 | 2026-11-13 | §2.4に、`--offline`・空のキャッシュでのインストールの確認（CIと公開時のビルド）を追記（qa-criticラウンド3の指摘） |
| 0.17.0 | 2026-11-14 | §2.3に`CALLSIGN_LOOKUP_PER_MINUTE`・`CALLSIGN_CLAIMS_PER_MINUTE`・`CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`を追加し、§2.4の単独パッケージに含める`src/`のファイルに`src/directory/callsign.ts`を追加（TODO-049） |
| 0.18.0 | 2026-11-15 | 現在の状況に合わせて更新: §2.3（メインネットの扱いをTODO-050基準に、`HASH_LOCK_DURATION_BLOCKS`と承認期限の関係）、§2.4（npmの名前の確保は実施済み、TODO-002は完了）、§3（`GET /network/params`の応答例に現在の項目を追加）、§4.3（期限切れの行に運用ルールへの参照と`create`の依頼文、`claim`の確定待ちの2行を追加）、§5（TODO-002の完了とTODO-050）。§1.2の`npm ci --ignore-scripts`をNode.js 26でも確認 |
| 0.19.0 | 2026-11-15 | 公開前のレビュー（G4・G6）の指摘への対応を反映。§1.1にNode.jsの最低版（22.13）を、§2.2にイメージの`npm ci --ignore-scripts`と一般ユーザー`node`での実行、バインドマウントの書き込み権限を追記。§2.3に`SIGNED_REQUESTS_PER_IP_PER_MINUTE`・`QSL_CREATIONS_PER_MINUTE`・`QSL_APPROVALS_PER_MINUTE`・`READS_PER_IP_PER_MINUTE`・`MAX_CONCURRENT_QSL_CREATIONS_PER_IP`・`PENDING_LIST_PER_IP_PER_MINUTE`を追加し、`RATE_LIMIT_FREE_PER_MINUTE`・`PENDING_LIST_PER_MINUTE`・`TRUST_PROXY`の説明を更新。§4.3に、接続元ごとの同時実行数の上限、承認の`400`、`429`、`create`のUTF-8でないファイル、`get --format adif`の項目の省略、`register`のチャレンジの形式の行を追加 |
| 0.19.1 | 2026-11-15 | 公開前のレビュー（G4・G6）のラウンド2の指摘への対応を反映。§2.3に`READS_PER_MINUTE`を追加し、`SIGNED_REQUESTS_PER_IP_PER_MINUTE`は署名の検証より先に消費する（`401`でも消費する）ことを追記。表の下に、接続元IP単位の制限の単位（IPv4のアドレス、IPv6の/64）と、インターネットに公開するサーバーの運用者への注意（受付数の上限が先着順であることによる残るリスク、TODO-062）を追加。§4.3の`429`の行に同じリスクへの参照を、`get --format adif`の行に文字列でない項目を追記 |
| 0.19.2 | 2026-11-15 | 公開前のレビュー（G4・G6）のラウンド3の指摘への対応を反映。§2.3の運用者への注意（残るリスク、TODO-062）を、サーバー全体の1分あたりの上限のすべて（最も費用のかからない`READS_PER_MINUTE`、`PENDING_LIST_PER_MINUTE`、`CALLSIGN_LOOKUP_PER_MINUTE`、`CALLSIGN_CLAIMS_PER_MINUTE`）に広げ、IPv6の/56・/48を持つ者が接続元IP単位の枠を多数得られること、影響は可用性に限られることを追記。`TRUST_PROXY`に、アプリのポートにプロキシからだけ届くようにすることと、接続元のアドレスがIPアドレスでない場合の警告を追記。IPv4射影アドレスは表記を問わずIPv4として扱うことを追記。§4.3の`429`の行に、`approve`・`create`の最初の問い合わせを追記 |
| 0.19.3 | 2026-11-15 | §2.2: `Dockerfile`の変更（`--ignore-scripts`、一般ユーザー`node`）を実際のビルド・起動で確認したことを反映 |
| 0.19.4 | 2026-11-22 | §2.2: `docker run`の例を`-p 127.0.0.1:3000:3000`にし、`.env`の`HOST`がイメージの設定を上書きする注意を追記。§2.3: `HOST`（既定`127.0.0.1`、TODO-061）を追加し、`PORT`・`HASH_LOCK_AMOUNT_XYM`・`HASH_LOCK_DURATION_BLOCKS`の起動時の検証（TODO-035 (2)）を追記。テストが手元の`.env`を読まないこと（TODO-056）を§2.1に追記 |
| 0.19.5 | 2026-11-22 | §4: `claim`の拒否の理由の表示と、`create`・`claim`の残高の確認による停止の行を追加（TODO-058） |
| 0.20.0 | 2026-11-22 | §2.3: サーバー全体の上限の公平な配分（TODO-062）と、残るリスクを書き換え |
| 0.21.0 | 2026-11-22 | §2.3: 第三者による証明の送信・一覧（TODO-023）が、申告・検索の枠を共有することを追記 |
| 0.22.0 | 2026-11-22 | §2.3: `PUBLIC_AUTHORITY`を追加（TODO-029） |
| 0.22.1 | 2026-11-22 | §2.2: `HOST`の追加後のイメージを実際のビルド・起動で確かめたことを反映（TODO-061）。§2.3: TODO-062の残るリスクをユーザーが受け入れたことを追記。英語版（`technical-guide.en.md`）を作成（TODO-044） |
| 0.22.2 | 2026-11-23 | §4のトラブルシューティングに、`network`の無いサーバーの拒否と、`get`のメッセージの厳密な確認の警告を追加（TODO-064） |
| 0.22.3 | 2026-11-27 | §2.3: `CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`が証明の送信・取り消しにも効くこと、`RATE_LIMIT_FREE_PER_MINUTE`の値を`GET /callsigns/attestations`の接続元IP単位の上限にも使うことを追記（2026-11-27の公開前点検の指摘）。§2.1: 依存の導入を`npm ci`に改めた（READMEと揃え、ロックファイルの版のまま入れる）。§4.3: 交信日時の形の誤りで`create`が止まる場合の行を追加 |
| 0.22.4 | 2026-11-29 | §2.4: 版番号を1つにしたこと（TODO-069）に合わせ、`build:cli`の検査にリポジトリと単独パッケージの`version`の一致を追加し、CIのスモークテストでの`--version`の確認、CLIの`--version`と`CHANGELOG.md`、公開の手順での両方の`version`と`CHANGELOG.md`の更新を追記 |
| 0.23.0 | 2026-12-06 | §2.4: `build:cli`の検査に、同梱物の一覧との照合・ライセンスの許可リスト・`THIRD_PARTY_NOTICES.md`の作成（6）と、CLIが読み込まないブラウザ用のビルドの除去（7）を追加し、同梱物の脆弱性の確かめ方を追記（TODO-068） |
| 0.23.1 | 2026-12-06 | §2.4: CLIは`symbol-sdk`のEd25519をJavaScriptの実装で使い、wasmは読み込むだけで呼ばないことを追記（TODO-080） |
| 0.24.0 | 2026-12-06 | §2.4: 公開のときの`CHANGELOG.md`の改め方と、`--release`がその版の日付付きの節とタグへのリンク、日付が先の日付でないこと、公開前の文言が残っていないことを確かめることを追記（TODO-069） |
| 0.25.0 | 2026-12-07 | §2.3に`NONCE_CACHE_MAX_ENTRIES`（リプレイ防止の組の数の上限。接続元の単位ごとの持ち分を超えると`429`、全体の上限で`503`）を追加し、残るリスクを記載。§4.3に、署名付きのリクエストの`503`と、`429`のリプレイ防止の持ち分を追加 |
| 0.26.0 | 2026-12-07 | §2.3に`ACCOUNTS_PER_IP_PER_MINUTE`・`ACCOUNTS_PER_MINUTE`・`ACCOUNT_REGISTRY_MAX_ACCOUNTS`を追加し、`RATE_LIMIT_FREE_PER_MINUTE`を`POST /accounts`系から外す。公平な配分の一覧と残るリスクに加える |
| 0.26.1 | 2026-12-08 | §2.3の`AUTH_MODE`に、`observation`のまま他の端末から届きうる設定（`HOST`・`TRUST_PROXY`・`PUBLIC_AUTHORITY`）で起動すると警告することを、§2.2にDockerでは毎回警告が出ることを追記（TODO-088） |
| 0.26.2 | 2026-12-08 | §2.3のSYMBOL_NODE_URLに、リダイレクトに従わないことを、§4.3にリダイレクトによる502の行を追記（TODO-090） |
| 0.27.0 | 2026-12-13 | §2.4: symbol-crypto-wasm-node を再配布せず、本プロジェクトの代わりのパッケージを同梱する（8を追加、同梱物の脆弱性の(b)。TODO-068の(6)） |
| 0.28.0 | 2026-12-19 | §2.4: 信頼できる公開元に段階的な公開だけを許すこと、Publishing accessの設定、公開ジョブの段階的な公開、npm上での承認の手順（新しい手順5）を追記（TODO-096） |
| 0.29.0 | 2026-12-19 | §2.4の手順5: 失敗したときの扱い（版の使い切り、タグの前の手元での確認、やり直し、取り除いた版の番号）と、Node.js 26のnpmにstageがあることの確認を追記（TODO-097） |
| 0.29.1 | 2026-12-20 | §2.4: 0.1.0の公開（2026-12-20）に合わせ、公開の手順の注記、CIの確認（案内の版の明示）、利用者への案内（版を明示した`npx symqsl@<版>`、ビルドした.tgzの使い方）を改めた（TODO-052 (6)） |
| 0.30.0 | 2026-12-20 | §2.2: Dockerのイメージは`AUTH_MODE=required`を設定し、`PUBLIC_AUTHORITY`が無いと起動しないこと、例への`-e PUBLIC_AUTHORITY=localhost:3000`の追加、署名なしで試すときの`-e AUTH_MODE=observation`、`.env`の`AUTH_MODE`が上書きすることと実機での確認。§2.3・§5: イメージの既定を追記。以前の`.env`の`AUTH_MODE=observation`を消すこと、空の`AUTH_MODE`は起動を拒むこと、公開後の`401`は`PUBLIC_AUTHORITY`を直すことを追記（TODO-093） |
| 0.30.1 | 2026-12-20 | §2.3: `HASH_LOCK_AMOUNT_XYM`を厳密な整数（マイクロXYM）に換算すること、JSONの数値で正確に表せない値は起動時にエラーにすること（TODO-091） |
| 0.31.0 | 2026-12-25 | §2.4: npmに新しい版を公開する基準（4つの区分と時期の目標、共通の原則）を追加（TODO-099） |
| 0.32.0 | 2026-12-25 | §2.4: 公開版・手元で作り直したものとの比較（`release:compare`）を手順に加え、ビルドが`npm ci`の控えを消すことを追記（TODO-102） |
| 0.32.1 | 2026-12-26 | §4.3: メインネットでは、CLIの上限を端末でだけ緩められ、AIのシェルと見分けられれば拒否されることを追記（TODO-067） |
| 0.32.2 | 2026-12-26 | 基礎イメージのダイジェストでの固定、4xxのログを1行にしたこと、未来の交信日時の拒否を追記（TODO-073） |
| 0.32.3 | 2026-12-26 | §2.4の手順5: `npm stage view`には依存・スクリプト・`bin`が出ないため、これらの確認を承認の直後に移し、承認の前には状態が`staged`であることを確かめるとした（0.3.0の公開で確認）。承認の後に公開されたtarballのハッシュも確かめ、食い違えば乗っ取りが疑われるときの手順に従う。勧告の公表は、これらの確認の後とした |
| 0.32.4 | 2026-12-26 | §2.4: CLIの単独パッケージが使う`src/`のファイルが8つになったことを反映（TODO-048） |
