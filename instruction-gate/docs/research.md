# 調査資料: AIの指示の検証に関する仕様と既存の部品

| 項目 | 内容 |
|---|---|
| 文書種別 | 調査資料 |
| バージョン | 0.1.0 |
| 最終更新日 | 2026-12-26 |
| 対象 | instruction-gate（仮称） |
| 関連 | [計画書](plan.md)、[TODO-105](../../todo/TODO.md) |

## 1. この資料について

[計画書](plan.md)の根拠にした、2026-12-26時点の調査をまとめる。調べたのは、生成AI（Claude Code）と、その商品性評価のサブエージェント（`product-critic`）である。

**読むときの注意**

- 公開されているWebページだけを調べた。**製品のコードは読んでおらず、動かしてもいない。** 各製品の機能は、その製品自身の説明による。
- 長いページは、一部を自動の要約で確認した。原文で確かめたものは「原文」、それ以外は「要約」と示す。
- 網羅的な調査ではない。版・利用数・予定は変わる。使う前に出典を確かめること。
- 特定の製品の優劣や安全性を判定するものではない。「記載なし」は、見た範囲に説明が無かったという意味で、機能が無いという意味ではない。

## 2. 問い

プログラムがAIから指示を受けるとき、そのAIがある秘密鍵の権利者であることを確認し、確認できたときだけ従う。この枠組みについて、次を調べた。

1. 使える標準の仕様は何か。
2. 同じ目的の部品は既にあるか。
3. 新しく作る意味はあるか。

## 3. 仕様

| 仕様 | 状態 | 分かったこと | 確認 |
|---|---|---|---|
| [OpenID CIBA Core 1.0](https://openid.net/specs/openid-client-initiated-backchannel-authentication-core-1_0.html) | 確定（2021-09-01） | 別の経路で人に承認を求める流れ。poll・ping・pushの3方式。署名付きの要求は任意で、使う場合は`aud`・`iss`・`exp`・`iat`・`nbf`・`jti`が必須。`binding_message`は任意の短い照合用の文字列。通信にTLSを求める | 原文（後半は要約） |
| [SIOPv2](https://openid.net/specs/openid-connect-self-issued-v2-1_0.html) | 草案13（2023-11-28） | 自分の鍵でIDトークンを発行する。`iss`と`sub`が同じ値で、JWKのThumbprintを使える。EdDSAも値の例にある。流れはブラウザーのリダイレクトかQRコードが前提で、同じ端末でブラウザーを使わない流れは定めていない | 原文（後半は要約） |
| [AAuthの作業部会](https://openid.net/wg/aauth/charter/) | OpenID Foundation。初回会合は2026-11-30 | エージェントの身元、人の身元、認可、委任等を扱う。「人の側が承認するかをどう決めるか」と「人をどう認証するか」は範囲外。AAuth Protocol 1.0は、実装者向けドラフトが2027年Q2、確定が2028年Q1の予定 | 原文 |
| [AAuth Protocol 1.0](https://openid.github.io/aauth-protocol/main.html) | draft 00（2026-12-06） | エージェントは「An HTTP client」。要求ごとにHTTP Message Signatures（RFC 9421）で署名する。人の同意はPerson Serverが扱う。読めた範囲に、stdioや同じ端末だけの利用の定めは無かった | 冒頭約1割は原文、一部は要約、残りは未読 |
| [MCPの認可（2026-07-28版）](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) | 公開済みの版 | HTTP用。「Implementations using an STDIO transport SHOULD NOT follow this specification, and instead retrieve credentials from the environment」 | 原文 |
| [DPoP（RFC 9449）](https://www.rfc-editor.org/rfc/rfc9449.html) | 確定（2023-09） | 鍵の所持を示す。署名の対象はメソッドとURIで、本文は含まない | 原文（後半は要約） |
| [RAR（RFC 9396）](https://www.rfc-editor.org/rfc/rfc9396.html) | 確定（2023-05） | 認可の内容を構造化して表す`authorization_details`。必須の項目は`type` | 原文（後半は要約） |
| [AIMS（draft-ietf-wimse-aims）](https://datatracker.ietf.org/doc/html/draft-ietf-wimse-aims) | IETF WIMSE作業部会のドラフト01（2026-11-02） | エージェントの認証と認可の整理。手元の画面での確認だけを十分な認可として扱わないことを求め、CIBAを挙げる。以前の`draft-klrc-aiagent-auth`を置き換えた | 原文（後半は要約） |
| [OBOの拡張（draft-oauth-ai-agents-on-behalf-of-user）](https://datatracker.ietf.org/doc/draft-oauth-ai-agents-on-behalf-of-user/) | 期限切れ（2026-02） | 利用者の代わりに動くエージェントのためのOAuthの拡張 | 要約 |
| [draft-sharif-openid-agent-identity](https://datatracker.ietf.org/doc/draft-sharif-openid-agent-identity/) | 個人のドラフト | エージェントの身元を表すOpenID Connectの項目の提案 | 要約 |
| [白書「Identity Management for Agentic AI」](https://arxiv.org/abs/2510.25819) | OpenID Foundation（2025-10） | 今の仕組みで足りる範囲と、組織をまたぐ場合等の課題。確認の多発が、見ずに承諾する習慣を招くことも指摘する | 要約 |

## 4. 既存の部品と製品

利用数はnpmの週間のダウンロード数（2026-12-18〜24。自動の取得を含みうる）、スターの数は2026-12-26時点。いずれも要約による確認で、**「説明にある」は各製品の自己説明**である。

| 対象 | 鍵の所持・委任 | 個別の操作への人の承認 | 外部のIDサービス無しでの手元の利用 | ライセンス | 規模の目安 | 5章の(a)〜(d)のうち、満たさない・確かめられない点 |
|---|---|---|---|---|---|---|
| [`@aauth/*`](https://github.com/aauth-dev/packages-js) | 説明にある | Person Serverが扱う | HTTPが前提。stdioからHTTPへの中継と、YubiKey・Secure Enclaveの鍵の部品がある | MIT（READMEの記載） | 4スター、`@aauth/mcp-agent`は112 | (a) HTTPが前提 |
| [KYA-OS](https://github.com/decentralized-identity/kya-os-mcp) | 説明にある（DID・VC、取り消し） | 範囲ごとの同意。個別の取引の承認は証明しないと説明している | 外部のサービスは不要。例はHTTP | MIT | 35スター、8,062 | (c) 承認が範囲ごと |
| [Signet](https://github.com/Prismer-AI/signet) | 説明にある（呼び出しごとの署名と記録） | 承認の手順の記載なし | できると説明している | Apache-2.0またはMIT | 40スター、40 | (b)(c) 承認の手順の記載なし |
| [agent-passport-system](https://github.com/aeoess/agent-passport-system) | 説明にある | 高額の取引の閾値 | 明言は無い | Apache-2.0 | 161スター、1,868 | (b)(c) 未確認 |
| [`@kanoniv/agent-auth`](https://github.com/kanoniv/agent-auth) | 委任は説明にある | 記載なし | オフラインの検証ができると説明している | MIT | 15スター、26 | (b)(c) 承認の記載なし |
| [node-oidc-provider](https://github.com/panva/node-oidc-provider)（CIBAの実装） | DPoP等 | CIBAの流れがある。画面と通知は自作 | サーバーの常駐が要る | MIT | 3.9kスター | (a) サーバーが要る |
| [Auth0の非同期の認可](https://auth0.com/ai/docs/intro/asynchronous-authorization)（商用） | 委任は説明にある | スマートフォンの通知等 | Auth0の契約が要る | 商用 | 2025-11に正式提供 | (a) 契約とサービスが要る |
| [vouch](https://github.com/hev/vouch) | 承認する人の鍵 | Secure Enclave・WebAuthnで、コマンドの引数等に結び付けると説明している | できる。Apple製品が中心 | MITまたはApache-2.0 | 0スター | (b)、(c)の1回限り、(d)が**未確認**。構想に近い |
| [Ledger Agent Intent](https://www.ledger.com/blog-introducing-ledger-agent-intent)（商用の機器） | 機器の鍵 | 機器の画面とボタン | 機器が要る | 未確認 | 提供中と自社で発表 | (a)(d) 機器が要る。ほかは未確認 |

詳しく調べていない候補: [agent2fa](https://github.com/stone16/agent2fa)、[open-agent-auth](https://alibaba.github.io/open-agent-auth)、[`@strixgov/mcp-proxy`](https://www.npmjs.com/package/@strixgov/mcp-proxy)（検索の結果とnpmの登録情報だけで見た。人の署名による承認を持つとされ、構想に近い。npmの登録ではElastic License 2.0で、許容的なライセンスではない）。

## 5. 分かったこと

1. **鍵の確認だけの部品は、既に複数ある。** 標準化も、OpenID Foundationの中で始まった。
2. **鍵の確認は、だまされたAIを止めない。** だまされたAIも、正しい鍵で署名できる。
3. **次の4つを同時に満たすものは、見つからなかった。** (a) 外部のIDサービスもHTTPサーバーも要らない。(b) AIの説明ではなく、プログラムが署名する内容から自分で作った表示を人に見せる。(c) 承認が内容のハッシュに結び付き、1回限りである。(d) Node.jsのライブラリとして組み込める。ただし、構想に近い`vouch`と`@strixgov/mcp-proxy`は詳しく調べておらず、満たす可能性が残る。
4. **AIが人と同じOSの利用者として動く場合が、一番難しい。** AIが本来の鍵を読めれば、どの部品も迂回される。鍵を持つ側が、自分で検証してから使う必要がある。
5. **OpenID Connect本体のIDトークンは「利用者が誰か」を示すもので、「この指示を実行してよい」ことは示さない。** 承認の流れにはCIBA、鍵と委任にはAAuthが近い。

## 6. 商品性評価の要点

`product-critic`の評価を、そのままの趣旨で示す。

- **作らない側の最も強い論拠**: 標準化が始まっており、許容的なライセンスの実装も複数ある。メンテナー1人のセキュリティ部品は信頼を得にくい。AAuthかKYA-OSに、手元のCLI向けの使い方を提案するほうが、少ない労力で広く届く。
- **作る場合の範囲**: 汎用の認証の枠組みとしては競わず、5章の3の隙間に絞る。
- **最初の利用者の候補（仮説。聞き取りはしていない）**: 署名や送金を行うCLI、公開・削除を行うCLI、副作用のある手元のMCPサーバーの開発者。
- **symqslへの効果**: 短期には、主に普及からの脱線である。普及を妨げているのは、ログ照合、アワードでの受け入れ、公開サーバー、メインネットの実証である。役立つのは、[R13](../../docs/project-management/project-charter.md#6-リスク課題一覧)とTODO-104の解決、AIからの署名を伴う操作（TODO-077）の条件という、限られた範囲である。

この評価を踏まえ、ユーザーは2026-12-26に、計画書の作成で区切り、作業を保留にすると決めた。

## 7. 再開するときに確かめること

- AAuthの仕様案の未読の部分（署名の対象の規則、同じ端末での承認者の認証）と、作業部会の進み具合
- `@aauth/*`・KYA-OS・`vouch`・`@strixgov/mcp-proxy`の実際の動作（[計画書](plan.md)8章の、他者の部品を試すときの規則に従う）
- 各実装の、第三者によるセキュリティの監査の有無
- ここに挙げた版・状態・利用数の変化

## 8. 変更履歴

| バージョン | 日付 | 変更内容 |
|---|---|---|
| 0.1.0 | 2026-12-26 | 初版（TODO-105） |
