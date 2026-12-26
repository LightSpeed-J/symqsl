# symqsl

[日本語版 README はこちら / Japanese README](README.ja.md)

A REST API service that uses the SYMBOL blockchain to create, approve, store, and reference QSL card records for amateur radio contacts (QSOs).

A QSL card's lifecycle (create → approve → store → reference) maps directly onto a SYMBOL aggregate bonded transaction: a transaction that settles only once it carries both the issuing station's signature and the contacted station's cosignature. See the [project documents](docs/README.md) for the full design.

> **Language note:** the formal project documents under `docs/` are written in Japanese and are the source of truth. English translations currently exist for this README, the [requirements specification](docs/requirements/requirements.en.md), the [API specification (external design)](docs/external-design/external-design.en.md), the [technical guide](docs/technical-guide/technical-guide.en.md), the [end-user guide](docs/user-guide/user-guide.en.md) and the [card verification procedure for award managers](docs/user-guide/verification-procedure.en.md); where a translation and the Japanese original disagree, the Japanese original wins.

**Before you start (current limitations and plans):** each card must be approved by the contacted station within about 47 hours of creation. Otherwise it expires and the issuer's bond, usually 10 XYM (test XYM on the default testnet), is forfeited. This limit comes from the SYMBOL network (bonded transactions live at most 48 hours), and symqsl cannot extend it. There is no reject, cancel or extend operation and no notification. The issuer must send the card ID to the contacted station themselves (`create` prints a request ready to send), and that station needs the symqsl CLI and a symqsl server on the same network (see "Asked to approve a card?" below; it can run one on its own computer). Planned, not yet implemented, no date: a log-matching workflow (FR-6) where each station records its own log and the other station confirms it by matching, with no bond and no deadline. It will be added beside the current card, and cards created now stay valid. symqsl confirmations do not earn LoTW/DXCC award credit.

## Setup

```bash
npm ci
cp .env.example .env
npm run dev
```

Once it is running, open http://localhost:3000/ in a browser for the read-only web page (look up QSL cards and list pending cards involving an address; it cannot create or approve). Disable it with `WEB_UI_ENABLED=false`.

The default configuration connects to the SYMBOL **testnet**. Test XYM can be obtained from the [testnet faucet](https://testnet.symbol.tools). Mainnet is available only when chosen explicitly (point `SYMBOL_NODE_URL` at a mainnet node on the server, and pass `--network mainnet` to every CLI command, or set the environment variable `SYMQSL_NETWORK=mainnet`); it spends real XYM and stays experimental until the mainnet check ([TODO-050](todo/TODO.md)) is done. The full flow (callsign claim → `create --to-callsign` → `approve` → `get`) was checked end to end on testnet on 2026-11-15 ([TODO-002](todo/TODO.md)); one of the resulting cards: [A506CED4…73CC](https://testnet.symbol.fyi/transactions/A506CED4165ED3E9F6ED56EB2B2E66A6860E24EF0A58BDE35132B41DA75273CC). The CLI refuses to sign anything if the server's node is on a different network than the one you chose.

## Commands

- `npm run dev` — hot-reloading development server (`tsx watch`)
- `npm run build` — TypeScript build into `dist/`
- `npm start` — run the built server
- `npm run typecheck` — type-check the server (`src/`) only
- `npm run typecheck:client` — type-check the CLI client (`client/`) only
- `npm test` — run the unit tests with vitest (narrow to one file with `npm test -- <file>`); they never reach the network
- `npm run test:live` — check that the live SYMBOL testnet node still answers as the server expects (also run weekly by CI, never as a gate)
- `npm run lint` / `npm run lint:fix` — code-quality checks with ESLint (including type-aware rules)
- `npm run format` / `npm run format:check` — formatting with Prettier (source code only, not documentation)
- `npm run verify` — runs typecheck, lint, format:check, check:versioning, test and build in turn, printing only failures
- `npm run check:versioning` — checks how documents and `todo/` record versions and history (`npm run doc:bump` raises a document's version; `npm run hooks:install` installs a pre-commit hook that runs it)

The typecheck, lint, format:check, test, check:versioning and build steps above run automatically via [GitHub Actions](.github/workflows/ci.yml) on every push to `main` and on every pull request, together with the tests on the oldest supported Node.js, `npm audit` and a Docker build.

## Asked to approve a card?

If a station you worked asks you to approve a symqsl QSL card, this is how. Approving is free (the issuer paid the fees). It must be done before the deadline (UTC) given in the request.

You need: Node.js 22.13 or later (tested on v26), git (except on the `npx symqsl@<version>` route below), and the private key of the SYMBOL account whose public key you gave the issuer (or that claimed your callsign). The key is only used on your computer to sign; it is never sent anywhere.

**The only genuine repository is `https://github.com/LightSpeed-J/symqsl`.** Don't just follow the link in a request: type the address yourself or check it character by character. A lookalike copy could steal the key you type. Approving needs no XYM. The card is addressed to the public key you gave the issuer (or the account that claimed your callsign), so only that account can approve it: if it holds funds, consider moving them to another account before typing its key. In future, give issuers the public key of an account that holds little or nothing (only what fees such as a callsign claim need). Exchange account keys cannot be used.

**If the request's command starts with `npx symqsl@<version>`** (the issuer runs the standalone package and gives you their server with `--server`), you need only Node.js, no git and no server of your own. First check that exact version as [SECURITY.md](SECURITY.md) "Telling a genuine release apart" says (its Provenance must name this repository). Then, in a new empty folder that is not inside another project (e.g. made with `mktemp -d`), run the command from the request. It must have exactly this form and nothing else (no `;`, `|`, `&` or other options): `npx symqsl@<version> approve <card ID> --server <URL>`, with ` --network mainnet` at the end for a mainnet card. (An IPv6 server address may be in single quotes.) If it differs, don't run it; ask the issuer. Never run a bare `npx symqsl` or `@latest`. The notes below about `approve` itself (the key prompt, the checks, what to do if the details are wrong) apply too; those about your own server, `.env` and `npm run dev` don't.

**Otherwise** (the command starts with `npm run client --`), set up a checkout with its own server:

```bash
git clone https://github.com/LightSpeed-J/symqsl.git
cd symqsl
npm ci --ignore-scripts
cp .env.example .env
npm run dev    # starts a symqsl server on your computer (testnet, http://localhost:3000); leave it running until you have approved
```

In a second terminal, in the same folder, run the command from the request:

```bash
npm run client -- approve <card ID from the request>
```

- By default the local server accepts connections from this computer only (it holds no keys). Stop it with Ctrl-C once you have approved.
- If the command in the request has `--server`, it uses the issuer's server, and you can skip `npm run dev`.
- If the request is for mainnet (it has `--network mainnet`), your server must point at a mainnet node (`SYMBOL_NODE_URL` in `.env`; mainnet is experimental).
- `approve` first asks for your private key with a masked prompt (or, if `COSIGNER_PRIVATE_KEY` is set, uses it and says so). It then checks that the card is exactly a QSL card addressed to that key's account, shows the QSO and the issuer's account, and asks whether to approve. Nothing is signed or sent until you answer `y`.
- If the details are wrong, or you don't recognise the QSO, don't approve; tell the issuer (not approving costs you nothing). If you are sent a new card ID for the same QSO, approve only the new one.

## CLI client (`client/`)

Creating and approving a QSL card requires signing with a SYMBOL private key. The private key is never sent to the API server: the bundled CLI client builds and signs the transactions locally, then sends the signed result to the API server.

```bash
# Issuing station: create a QSL card (write the card's contents in qsl-data.json first. Every field
# is a string, and every field except comment uses printable ASCII only. Data that violates the
# constraints in external design §2 is refused before anything is sent.)
npm run client -- create \
  --qsl-data qsl-data.json --recipient-public-key <contacted station's public key>

# Issuing station: or address the card by the contacted station's callsign, if that station has
# claimed it (see claim below). The key it resolves to is only that station's own, UNVERIFIED
# claim: it is shown and used only after you confirm (or with --accept-unverified) unless an attestor
# you trust has attested it (see attest below; on mainnet its first use is asked about too), and nothing is chosen when several accounts claim it
npm run client -- create --qsl-data qsl-data.json --to-callsign QA1ABC

# Issuing station: you can also create one from an ADIF file exported by your logging software
# (one record only). The file (and a --qsl-data file) must be UTF-8: any other encoding is refused
# (convert e.g. Shift_JIS first)
npm run client -- create \
  --adif-file qso.adi --from-callsign QA1ZZZ --recipient-public-key <contacted station's public key>

# Issuing station: if create failed after the hash lock was locked, resend the saved submission
# (no new bond; the file name is shown in the error)
npm run client -- resubmit symqsl-submission-<id>.json

# Contacted station: list QSL cards waiting for your approval (needs only your public key, no
# private key)
npm run client -- pending --public-key <your PUBLIC key (not your private key)>

# Contacted station: approve by aggregateTransactionHash (the QSO is shown and you are asked to
# confirm)
npm run client -- approve <aggregateTransactionHash>

# Anyone: look up a QSL card's state
npm run client -- get <aggregateTransactionHash>

# Anyone: export an approved QSL card as ADIF (for importing into your own logging software;
# it does not earn LoTW or other award credit). ADIF (.adi) fields hold printable ASCII only, so a
# field such as a Japanese comment is left out, with a warning
npm run client -- get <aggregateTransactionHash> --format adif

# Any station: publish your callsign on your own account so others can use --to-callsign
# (costs a small fee; it is a self-claim, which anyone can make for any callsign)
npm run client -- claim QA1ZZZ

# Anyone: list the accounts claiming a callsign (all unverified self-claims)
npm run client -- lookup QA1ABC

# Callsign attestations (optional): an attestor (a club, ...) makes one for a station, the station
# checks and cosigns it. Claims attested by an attestor you chose to trust count as attested
npm run client -- attest create --station-public-key <station's public key> --callsign QA1ABC \
  --valid-until 2027-12-31T23:59:59Z --method license-document   # attestor
npm run client -- attest cosign symqsl-attestation-QA1ABC-XXXXXXXX.json      # station
npm run client -- attestors add <attestor's public key> --name "Example Club"  # any user (asks you to confirm)
npm run client -- attest check QA1ABC

# Optional: register your public key in the account registry (only the free tier exists today, but
# you can register ahead of future higher tiers; unregistered keys get the free-tier rate limit)
npm run client -- register
```

**Standalone CLI package.** The CLI can also be installed on its own: the machine where you type private keys then gets only the CLI and its runtime dependencies, bundled at the exact versions this repository tests (installing it fetches nothing else from the registry and runs no install scripts), and none of the development tools. It is published on npm as `symqsl` (from 0.1.0). Run it as `npx symqsl@<version> <command>` with an explicit version, in a folder that is not inside another project (the same commands as above, with `npx symqsl@<version>` in place of `npm run client --`); never run a bare `npx symqsl` or `npx symqsl@latest`, which run whatever is newest under that name. Check that the version is genuine before its first run (npm provenance naming this repository and its release workflow, at the commit of the `cli-v<version>` tag; see [SECURITY.md](SECURITY.md#telling-a-genuine-release-apart), which also says what to do if the project goes quiet). The npm page's README ([`packaging/cli/README.md`](packaging/cli/README.md)) lists the commands. You can also build the package yourself from a checkout with `npm run build:cli` (ideally on a different machine from the one holding your keys), which produces `dist-cli/symqsl-<version>.tgz`; install that file in an empty directory (`npm init -y`) with `npm install --ignore-scripts <path to the .tgz>` and run it from that directory with the same exact version and `--no-install` (`npx --no-install symqsl@<version> <command>`), which uses that install and fails instead of downloading from the registry if the version does not match.

If you use the CLI from a repository checkout, `npm ci --ignore-scripts` (instead of the plain `npm ci` above) is enough and skips the install scripts of the development tools (checked on Node.js 22 and 26).

Commands that sign ask for the private key with a masked prompt (as in the examples above). If an environment variable is set, they use that key without asking and say so (`SENDER_PRIVATE_KEY` for `create`/`resubmit`/`register`/`claim`/`attest create|cosign|revoke`, `COSIGNER_PRIVATE_KEY` for `approve`; `--key-env` selects a different name). `create`, `approve`, `claim`, `resubmit`, `register` and `attest create|cosign|revoke` also show the address of the account that will sign: check it is the one you meant (a variable left over from earlier work signs for a different account; on mainnet, `create` shows both accounts, the server, the cost and the QSO and asks before sending the card; where standard input is not a terminal (cron, CI, a pipe or a redirection), the card is shown and sent without a question, and a key from the environment needs `--expect-account <address>`; `resubmit` never asks, so check its `--server`). `create` and `claim` check the account can pay before sending anything. Also, do not type the key on the command line, e.g. `SENDER_PRIVATE_KEY=... npm run client -- create`: it would stay in your shell history. To use a variable, set it without echo: `read -rs SENDER_PRIVATE_KEY && export SENDER_PRIVATE_KEY`. Do not start an AI assistant or other tool that runs commands from a shell where a key is set: commands it runs can sign with the key without asking you (on mainnet the CLI refuses where it recognizes an assistant's shell without a terminal, but don't rely on that: a tool that runs commands on a pseudo-terminal is not stopped from signing within the default spending limits (and a tool the CLI does not recognize could also loosen those limits, and then much more can be lost), which is accepted for now so that people can work together with AI assistants). Never pass a private key as a command-line argument. The default server is `http://localhost:3000`; change it with `--server` (or the environment variable `SYMQSL_SERVER_URL`). `--from-callsign` is needed only when the ADIF file has no `STATION_CALLSIGN` (your own callsign).

`create`, `resubmit`, `approve`, `claim`, `attest cosign` and `attest revoke` sign not only the SYMBOL transactions (`resubmit` only re-sends ones already signed) but also the HTTP request itself, with the same key (an RFC 9421 subset). The signature is mandatory when the server runs with `AUTH_MODE=required`; with the default `AUTH_MODE=observation` it may be omitted.

Use an `https://` address for a server on another machine. Every command that talks to a server warns when `--server` (or `SYMQSL_SERVER_URL`) is plain `http://` to a host other than this computer (`localhost`, `127.x.x.x`, `[::1]`): anyone on the network path could read and change what the server answers, such as the pending cards, callsign claims and `get`'s verdict. Signed requests cannot be changed without failing their signature, and `approve` rebuilds the card itself before you sign. On mainnet, where the XYM you lock is real, such a server is refused rather than warned about. A server address that is not `http(s)://<host>` is refused on either network, and the CLI does not follow redirects from the server.

A card can be approved until the `approvalDeadlineUtc` shown in `create`'s output (about 47 hours after creation with standard settings; shorter if the server's hash lock duration is shorter). The `pending` list is best-effort and may miss cards, so the reliable way is still to send the hash to the contacted station and have them run `approve <hash>`. A card not approved by its deadline expires, and the XYM locked by its hash lock is forfeited (there is no cancel, extend or reject operation). The operating rules in short (in full: §6 of the [end-user guide](docs/user-guide/user-guide.en.md#6-the-approval-deadline-and-what-happens-after-it-operating-rules)):

- **Issuer**: send cards to stations that can approve with symqsl (they have the CLI and a symqsl server on the same network) and that you can contact, e.g. by email. Right after `create`, send them the request it prints (ID, deadline, QSO, approve command, and the server if others can reach it), and keep a note of the ID.
- **Issuer**: at the times `create` prints (about halfway to the deadline, and 3 hours before it), check with `get <ID>`. Sent cards are recorded locally: `outbox` lists them with their state, deadline and next check time (`outbox --prune` drops the approved and expired ones and names them; states are what the server reports, so check doubtful ones through another server), and `create --ics <file>` writes the check times as calendar events. `get` also shows the deadline while the card awaits approval; remind the station if it still does.
- **Issuer**: do not re-create a card for the same QSO before its deadline (if both get approved you have a duplicate and two bonds), unless the contacted station tells you it will not approve the original.
- **Issuer**: the deadline decides. A card past its deadline can never be confirmed, whatever `get` shows, and `resubmit` cannot rescue it. Re-create only after confirming the station can approve in time. Each card awaiting approval keeps its bond, usually 10 XYM (test XYM on the default testnet), locked.
- **Contacted station**: when given an ID, approve it right away with `approve <ID>`. Check `pending` at least once every day, without skipping a day (the window is about 47 hours).
- **Contacted station**: do not approve a card with wrong content or one you do not recognise; tell the issuer you will not approve it (not approving costs you nothing). Once you have asked for a re-created card, do not approve the original; approve only the new ID (the original stays in `pending` until its deadline).

Before signing anything, `approve` fetches the card being approved and recomputes its hash locally to confirm that it is exactly a QSL card addressed to your account, with no other transaction embedded (such as one moving your funds). Only then does it show the issuing account and the QSO and ask for confirmation (at a terminal it always asks, also in a script started from one; where standard input is not a terminal, as in cron or CI, `--yes` skips the question but never the verification; `--yes` is accepted only by `approve`, `claim` and `attest`; `create` never accepts it). The `fromCallsign` shown is the issuer's own claim; symqsl does not verify it.

`create` refuses a card addressed to your own key and a card whose encoded data exceeds the network's message limit (1024 bytes; roughly 300 Japanese characters of `comment`), since the node would reject either only after the bond is locked. Before sending, it saves the signed submission (signatures only, no keys) to `symqsl-submission-<id>.json` (change with `--submission-file`; it never overwrites an existing file). The file is not deleted when the server accepts the card: keep it until the card shows as approved through another server or a block explorer, or its approval deadline has passed (for a card the server reports approved, `get` run in the folder holding the file under its default name says it may be deleted once that is confirmed through another server or a block explorer, since a hostile server could falsely answer "approved"). If sending fails after the hash lock may have been locked, or `get` cannot find the card, run `npm run client -- resubmit <file>`: it completes the card without a new bond, until 1 hour before the approval deadline.

`create` does not blindly use the fee multiplier, hash lock amount, or hash lock duration it receives from the server. If they exceed the upper limits (defaults: 1 XYM total fees, 10 XYM hash lock, 5760-block duration) or the duration is below the lower limit (default 1440 blocks, about 12 hours), it exits with an error without sending anything. Only for a server you trust, you can change these with `--max-fee-xym`, `--max-hash-lock-xym`, `--max-hash-lock-duration-blocks` and `--min-hash-lock-duration-blocks`. On mainnet, loosening them works only at an interactive terminal, where `create` shows the amounts before it asks, and never in a shell recognized as an AI assistant's.

## Documentation

See the project documents under [`docs/`](docs/README.md) for the detailed specification, design, and usage. They are written in Japanese unless noted.

| Document | Contents |
|---|---|
| [Project charter](docs/project-management/project-charter.md) | Purpose, scope, decisions, risks and issues |
| [Requirements](docs/requirements/requirements.md) ([English](docs/requirements/requirements.en.md)) | Functional and non-functional requirements (also serves as an overview for third parties) |
| [Architecture](docs/architecture/architecture.md) | System structure, deployment, network requirements |
| [External design](docs/external-design/external-design.md) ([English](docs/external-design/external-design.en.md)) | API specification (interface specification) |
| [Internal design](docs/internal-design/internal-design.md) | Internal software design |
| [Technical guide](docs/technical-guide/technical-guide.md) ([English](docs/technical-guide/technical-guide.en.md)) | Installation, deployment, and operations guide |
| [User guide](docs/user-guide/user-guide.md) ([English](docs/user-guide/user-guide.en.md)) | Preparation and usage for end users |
| [Verifying a QSL card](docs/user-guide/verification-procedure.md) ([English](docs/user-guide/verification-procedure.en.md)) | How award managers and QSL managers can check a card is genuine themselves |

Ongoing tasks are tracked separately from the project documents, in [`todo/`](todo/TODO.md). Changes between versions are listed in [CHANGELOG.md](CHANGELOG.md); `npm run client -- --version` prints the version you have.

## Contributing

**Pull requests are not accepted.** You are welcome to read, use, fork and modify the code under the [MIT License](LICENSE). For bug reports, questions and suggestions, please open an [issue](https://github.com/LightSpeed-J/symqsl/issues); the maintainer makes every change to the repository. See [CONTRIBUTING.md](CONTRIBUTING.md) for details, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for how we treat each other, and [SECURITY.md](SECURITY.md) for how to report a vulnerability (not as a public issue).

## Security notice (MVP under development)

Private keys are never sent to or held by the API server (client-side signing, see above). However, this is currently an MVP for development and verification, and the testnet is the default. Mainnet can be chosen explicitly but is experimental: the end-to-end run on the testnet ([TODO-002](todo/TODO.md)) is done, but do not rely on mainnet for real XYM before the mainnet run ([TODO-050](todo/TODO.md)) is done, and set `AUTH_MODE=required` and TLS before exposing a server beyond localhost (see the technical guide).

## License

[MIT License](LICENSE). A permissive license was chosen so that symqsl can be widely adopted as an open-source replacement for QSL cards and embedded easily in both commercial and non-commercial software. Nearly all dependencies (`symbol-sdk`, `express`, `dotenv`, and others) use permissive licenses such as MIT, BSD or Apache-2.0, with no copyleft constraints (the licenses of two are still unconfirmed: `symbol-crypto-wasm-node` states none, so the standalone CLI package bundles a stand-in written by this project instead of it, and `symbol-sdk`'s upstream has no license text; see [project charter risk R5](docs/project-management/project-charter.md#6-リスク課題一覧)). See the [project charter's decision log](docs/project-management/project-charter.md#5-意思決定ログ) for the reasoning.
