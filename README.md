# symqsl

[日本語版 README はこちら / Japanese README](README.ja.md)

A REST API service that uses the SYMBOL blockchain to create, approve, store, and reference QSL card records for amateur radio contacts (QSOs).

A QSL card's lifecycle (create → approve → store → reference) maps directly onto a SYMBOL aggregate bonded transaction: a transaction that settles only once it carries both the issuing station's signature and the contacted station's cosignature. See the [project documents](docs/README.md) for the full design.

> **Language note:** the formal project documents under `docs/` are written in Japanese and are the source of truth. English translations currently exist for this README and for the [API specification (external design)](docs/external-design/external-design.en.md); where a translation and the Japanese original disagree, the Japanese original wins.

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

Once it is running, open http://localhost:3000/ in a browser for the read-only web page (look up QSL cards and list pending cards involving an address; it cannot create or approve). Disable it with `WEB_UI_ENABLED=false`.

The default configuration connects to the SYMBOL **testnet**. Test XYM can be obtained from the [testnet faucet](https://testnet.symbol.tools). Mainnet is available only when chosen explicitly (point `SYMBOL_NODE_URL` at a mainnet node on the server, and pass `--network mainnet` to every CLI command); it spends real XYM and stays experimental until the mainnet check ([TODO-050](todo/TODO.md)) is done. The full flow (callsign claim → `create --to-callsign` → `approve` → `get`) was checked end to end on testnet on 2026-11-15 ([TODO-002](todo/TODO.md)); one of the resulting cards: [A506CED4…73CC](https://testnet.symbol.fyi/transactions/A506CED4165ED3E9F6ED56EB2B2E66A6860E24EF0A58BDE35132B41DA75273CC). The CLI refuses to sign anything if the server's node is on a different network than the one you chose.

## Commands

- `npm run dev` — hot-reloading development server (`tsx watch`)
- `npm run build` — TypeScript build into `dist/`
- `npm start` — run the built server
- `npm run typecheck` — type-check the server (`src/`) only
- `npm run typecheck:client` — type-check the CLI client (`client/`) only
- `npm test` — run the unit tests with vitest (narrow to one file with `npm test -- <file>`)
- `npm run lint` / `npm run lint:fix` — code-quality checks with ESLint (including type-aware rules)
- `npm run format` / `npm run format:check` — formatting with Prettier (source code only, not documentation)

The typecheck, lint, format:check, test and build steps above run automatically via [GitHub Actions](.github/workflows/ci.yml) on every push to `main` and on every pull request.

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
# claim: it is shown and used only after you confirm (or with --accept-unverified), and nothing is
# chosen when several accounts claim the callsign
npm run client -- create --qsl-data qsl-data.json --to-callsign JA1ABC

# Issuing station: you can also create one from an ADIF file exported by your logging software
# (one record only)
npm run client -- create \
  --adif-file qso.adi --from-callsign JA1ZZZ --recipient-public-key <contacted station's public key>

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
# it does not earn LoTW or other award credit)
npm run client -- get <aggregateTransactionHash> --format adif

# Any station: publish your callsign on your own account so others can use --to-callsign
# (costs a small fee; it is a self-claim, which anyone can make for any callsign)
npm run client -- claim JA1ZZZ

# Anyone: list the accounts claiming a callsign (all unverified self-claims)
npm run client -- lookup JA1ABC

# Optional: register your public key in the account registry (only the free tier exists today, but
# you can register ahead of future higher tiers; unregistered keys get the free-tier rate limit)
npm run client -- register
```

**Standalone CLI package.** The CLI can also be installed on its own: the machine where you type private keys then gets only the CLI and its runtime dependencies, bundled at the exact versions this repository tests (installing it fetches nothing else from the registry and runs no install scripts), and none of the development tools. Until the package is published to npm, build it from a checkout with `npm run build:cli` (ideally on a different machine from the one holding your keys); it produces `dist-cli/symqsl-<version>.tgz`. On the key-holding machine, in an empty directory (`npm init -y`), install that file with `npm install --ignore-scripts <path to the .tgz>` and run it from that directory as `npx --no-install symqsl <command>` (the same commands as above, with `symqsl` in place of `npm run client --`). Always keep `--no-install` until the package is published: a bare `npx symqsl` would download whatever is published under that name on the npm registry, and the name is not registered by this project yet. After publication, use `npx symqsl@<version> <command>` with an explicit version.

If you use the CLI from a repository checkout, `npm ci --ignore-scripts` (instead of `npm install`) is enough and skips the install scripts of the development tools (checked on Node.js 22; not yet checked on Node.js 26, the version the project is tested with).

Commands that sign ask for the private key with a masked prompt (as in the examples above). They also read it from an environment variable if one is set (`SENDER_PRIVATE_KEY` for `create`/`resubmit`/`register`/`claim`, `COSIGNER_PRIVATE_KEY` for `approve`; `--key-env` selects a different name), but do not type the key on the command line, e.g. `SENDER_PRIVATE_KEY=... npm run client -- create`: it would stay in your shell history. To use a variable, set it without echo: `read -rs SENDER_PRIVATE_KEY && export SENDER_PRIVATE_KEY`. Never pass a private key as a command-line argument. The default server is `http://localhost:3000`; change it with `--server`. `--from-callsign` is needed only when the ADIF file has no `STATION_CALLSIGN` (your own callsign).

`create`, `approve` and `claim` sign not only the SYMBOL transactions but also the HTTP request itself, with the same key (an RFC 9421 subset). The signature is mandatory when the server runs with `AUTH_MODE=required`; with the default `AUTH_MODE=observation` it may be omitted.

A card can be approved until the `approvalDeadlineUtc` shown in `create`'s output (about 47 hours after creation with standard settings; shorter if the server's hash lock duration is shorter). The `pending` list is best-effort and may miss cards, so the reliable way is still to send the hash to the contacted station and have them run `approve <hash>`. A card not approved by its deadline expires, and the XYM locked by its hash lock is forfeited.

Before signing anything, `approve` fetches the card being approved and recomputes its hash locally to confirm that it is exactly a QSL card addressed to your account, with no other transaction embedded (such as one moving your funds). Only then does it show the issuing account and the QSO and ask for confirmation (`--yes` skips the question but never the verification; `--yes` is accepted by `approve` only). The `fromCallsign` shown is the issuer's own claim; symqsl does not verify it.

`create` refuses a card addressed to your own key and a card whose encoded data exceeds the network's message limit (1024 bytes; roughly 300 Japanese characters of `comment`), since the node would reject either only after the bond is locked. Before sending, it saves the signed submission (signatures only, no keys) to `symqsl-submission-<id>.json` (change with `--submission-file`) and deletes it only on success (it is kept on any failure, and never overwrites an existing file). If sending fails after the hash lock may have been locked, run `npm run client -- resubmit <file>`: it completes the card without a new bond, until 1 hour before the approval deadline.

`create` does not blindly use the fee multiplier, hash lock amount, or hash lock duration it receives from the server. If they exceed the upper limits (defaults: 1 XYM total fees, 10 XYM hash lock, 5760-block duration) or the duration is below the lower limit (default 1440 blocks, about 12 hours), it exits with an error without sending anything. Only for a server you trust, you can change these with `--max-fee-xym`, `--max-hash-lock-xym`, `--max-hash-lock-duration-blocks` and `--min-hash-lock-duration-blocks`.

## Documentation

See the project documents under [`docs/`](docs/README.md) for the detailed specification, design, and usage. They are written in Japanese unless noted.

| Document | Contents |
|---|---|
| [Project charter](docs/project-management/project-charter.md) | Purpose, scope, decisions, risks and issues |
| [Requirements](docs/requirements/requirements.md) | Functional and non-functional requirements (also serves as an overview for third parties) |
| [Architecture](docs/architecture/architecture.md) | System structure, deployment, network requirements |
| [External design](docs/external-design/external-design.md) ([English](docs/external-design/external-design.en.md)) | API specification (interface specification) |
| [Internal design](docs/internal-design/internal-design.md) | Internal software design |
| [Technical guide](docs/technical-guide/technical-guide.md) | Installation, deployment, and operations guide |
| [User guide](docs/user-guide/user-guide.md) | Preparation and usage for end users |

Ongoing tasks are tracked separately from the project documents, in [`todo/`](todo/TODO.md).

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute and [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## Security notice (MVP scaffold under development)

Private keys are never sent to or held by the API server (client-side signing, see above). However, this is currently an MVP for development and verification, and the testnet is the default. Mainnet can be chosen explicitly but is experimental: do not rely on it for real XYM before the end-to-end verification ([TODO-002](todo/TODO.md)) is done, and set `AUTH_MODE=required` and TLS before exposing a server beyond localhost (see the technical guide).

## License

[MIT License](LICENSE). A permissive license was chosen so that symqsl can be widely adopted as an open-source replacement for QSL cards and embedded easily in both commercial and non-commercial software. Nearly all dependencies (`symbol-sdk`, `express`, `dotenv`, and others) use permissive licenses such as MIT, BSD or Apache-2.0, with no copyleft constraints (one dependency's license is still unconfirmed; see [project charter risk R5](docs/project-management/project-charter.md#6-リスク課題一覧)). See the [project charter's decision log](docs/project-management/project-charter.md#5-意思決定ログ) for the reasoning.
