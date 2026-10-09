# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

symqsl is a REST API, written in TypeScript, that uses the SYMBOL blockchain (`symbol-sdk` v3) to create, approve, store, and reference QSL card records for amateur radio contacts (QSOs). It currently targets SYMBOL **testnet** only (`https://sym-test-01.opening-line.jp:3001` by default, see `.env.example`). Licensed MIT (see `LICENSE`) — chosen deliberately for maximum adoption as a candidate de facto standard, not for revenue; keep new dependencies permissively licensed (MIT/BSD/Apache-2.0-compatible) to stay consistent, per the decision log in `docs/project-management/project-charter.md`.

## Project documents

`docs/` holds the full formal documentation set (プロジェクト文書, see `docs/README.md` for the index): project management, requirements, architecture, external design (API spec), internal design, a technical/operator guide, and an end-user guide, each in its own subdirectory. Those documents are the source of truth for specs and design decisions — this file is a condensed, task-oriented summary of `docs/internal-design/internal-design.md` for quick reference while coding. When a change here would also affect behavior or design described in `docs/`, update the corresponding document there too rather than letting them drift apart.

`todo/` is separate from `docs/` — it's a lightweight, ongoing task list shared between the user and Claude Code (see `todo/README.md` for the rules: IDs, states, priorities). When a task gets decided on in conversation (by either party), add it to `todo/TODO.md` rather than letting it live only in chat history; when one gets finished/dropped, update its state and date there.

## Commands

```bash
npm run dev              # tsx watch dev server (src/index.ts)
npm run build             # tsc -> dist/
npm start                 # run built server (dist/index.js)
npm run typecheck         # tsc --noEmit (server, src/)
npm run typecheck:client  # tsc --noEmit -p client/tsconfig.json (CLI client, client/)
npm run client -- <args>  # run the CLI client (tsx client/cli.ts) — see `client/cli.ts` usage output
npm test                  # vitest run
npx vitest run src/qsl/message.test.ts   # run a single test file
npm run lint              # eslint . (type-aware; see docs/internal-design/internal-design.md §11)
npm run lint:fix          # eslint . --fix
npm run format            # prettier --write . (source code only, not docs/*.md)
npm run format:check      # prettier --check .
```

`.env` (copy from `.env.example`) configures `SYMBOL_NODE_URL`, `PORT`, `HASH_LOCK_AMOUNT_XYM`, `HASH_LOCK_DURATION_BLOCKS`.

`.github/workflows/ci.yml` runs `typecheck`, `typecheck:client`, `lint`, `format:check`, `test`, and `build` automatically on every push to `main` and every PR — this doesn't replace running them yourself before committing, but is the mechanical backstop `sustainability-critic` flagged as missing (TODO-017).

## Coding style

Code should follow the idiomatic style and effective feature use recommended for whatever language it's written in — this is checked two ways: mechanically by ESLint (`typescript-eslint`'s type-checked rule sets) + Prettier, and by `qa-critic`'s "Idiomatic style & effective language use" review angle for what a linter can't pattern-match (e.g. reaching for `any` where the type system already has the answer). Run `npm run lint` and `npm run format:check` before considering TypeScript changes done. See `docs/internal-design/internal-design.md` §11 for the full policy, including why `typescript` is pinned to `~6.0.3` rather than the newer native-compiler 7.x line (`typescript-eslint` doesn't support TS 7 yet).

## Architecture

The QSL lifecycle (create → approve → store → reference) maps directly onto SYMBOL's aggregate bonded transaction mechanism rather than being modeled as application-level state. Transaction building and signing happen client-side (in `client/`, run locally by the user); the `src/` server never receives a private key — it only relays already-signed payloads to the Symbol REST Gateway and orchestrates the sequencing:

- **Create**: the CLI client JSON-encodes the issuing station's QSO data into the message of an embedded `transfer_transaction`, wraps it in an `aggregate_bonded_transaction`, and signs it with the sender's private key — all locally. A bonded aggregate does not settle until all required cosignatures are collected, so at this point it only exists as a pending partial transaction on the node — announcing it also requires a **hash lock transaction** (a bond, default 10 XYM / 5760 blocks) to be confirmed first, or the node rejects the bonded transaction; the client builds and signs this too. The client then POSTs both signed payloads to `POST /qsl`. `qslService.validateQslSubmission` first checks the submission is internally consistent (`assertConsistentQslSubmission`: claimed hashes match the payloads, both signatures verify, the hash lock locks that aggregate, same signer, the lock's mosaic/amount/duration match `GET /network/params`, its fee covers its size at the network's current `minFeeMultiplier` — and, when the HTTP request was signature-verified, that signer is the request's `keyid`; the comparison values arrive as a `SubmissionContext`, injectable in tests via `createApp({ submissionContextProvider })`, as is the relay step via `relayQslCard`). Only then does the route take a `ConcurrencyLimiter` slot (process-wide `MAX_CONCURRENT_QSL_CREATIONS` and per-signer `MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`, 503 + `Retry-After` beyond either; a replay of an in-flight `hashLockTransactionHash` gets 409) and call `qslService.relayQslCard` for the remaining steps: announce + wait for the hash lock, then announce the aggregate as partial (risk R7 / TODO-015).
- **Approve**: the contacted station's CLI client first fetches `GET /qsl/:hash/pending` (the server reshapes the node's `/transactions/partial/:hash`; the client never talks to the node) and runs `verifyPendingQslCard`: it *rebuilds* the aggregate in the one allowed QSL shape from those fields plus its own public key as recipient, and proceeds only if the rebuild hashes to `:hash` and the issuer's signature verifies — so a hidden extra embedded transaction (e.g. moving the approver's funds) always fails, whatever the server/node claims (risk R9 / TODO-032). It then shows the decoded QSO and asks for confirmation (`--yes` skips only the question), builds and signs a detached cosignature over the hash locally, and POSTs it to `POST /qsl/:hash/approve`. Announcing that cosignature *is* the approval — once all cosignatures are in, the node auto-confirms the aggregate.
- **Store**: confirmation is enforced by SYMBOL consensus, not by this service.
- **Reference**: any client resolves a QSL card by the aggregate transaction hash; `qslService.getQslCard` reads `/transactionStatus`, and once confirmed, decodes the embedded transfer's message back into `QslCardData`.

### Layers

- `client/` — the CLI client (`cli.ts`), run locally by the user, never by the server:
  - `facade.ts` — a single shared `SymbolFacade('testnet')`. This SDK version (`symbol-sdk` v3, the catbuffer/facade-based rewrite) has no `RepositoryFactory`/HTTP client built in — the facade only builds and signs transactions.
  - `transactionBuilder.ts` — builds/signs the aggregate bonded QSL transaction, the hash lock transaction, and the approval cosignature, and verifies a pending card before approval (`verifyPendingQslCard`). Building and verifying share one `createQslAggregate`, so the shape the issuer builds and the shape the approver accepts can't drift apart — change the QSL aggregate shape only there. Imports `encodeQslMessage`/`QslCardData` from `src/qsl/`.
  - `adif.ts` — pure functions converting between `QslCardData` and ADIF (Amateur Data Interchange Format) records, for `create --adif-file` and `get --format adif`. Imports only `QslCardData` from `src/qsl/`. Two gotchas: ADIF's `<EOR>`/`<EOH>` control tags carry no `:LENGTH` (unlike data fields like `<CALL:6>`) — easy to miss and silently drop every record; and `LENGTH` is a **byte** count, not a JS string length — parsing/encoding by character count instead corrupts any non-ASCII value (e.g. a Japanese `COMMENT`) without necessarily raising an error.
  - `httpSignature.ts` — builds the RFC 9421-subset request-signature headers (`Content-Digest`/`Signature-Input`/`Signature`) for `POST /qsl` and `POST /qsl/:hash/approve`, using the same SYMBOL account key as transaction signing. Imports `src/http/signatureBase.ts` and `src/http/contentDigest.ts` — the same pure canonicalization the server uses to verify, so client and server never drift apart.
  - `apiClient.ts` — a thin `fetch` wrapper for symqsl's own HTTP API (`GET /network/params`, `POST /qsl`, `POST /qsl/:hash/approve`, `GET /qsl/:hash`, `GET /qsl/:hash/pending`, `POST /accounts`, `POST /accounts/:challengeId/confirm`). Throws `SymqslApiError` (carries the HTTP status). `submitQslCard`/`submitApproval` take a `KeyPair` and attach signed headers via `httpSignature.ts`.
  - `spendingLimits.ts` — validates `GET /network/params` (strict decimal parsing, no float math for XYM) and refuses to submit a `create` whose hash lock amount, duration (both a max and a min — too short a lock forfeits the bond before approval) or total fee is out of bounds (defaults 10 XYM / 1440–5760 blocks / 1 XYM; `--max-hash-lock-xym`, `--max-hash-lock-duration-blocks`, `--min-hash-lock-duration-blocks`, `--max-fee-xym`). The server's params are untrusted input here (risk R8 / TODO-016). `BuiltTransaction.fee` from `transactionBuilder.ts` feeds the fee check.
  - `keyInput.ts` — reads a private key from an environment variable, or an interactive masked prompt as a fallback. Never accepts one as a CLI argument (shell history / `ps` exposure).
  - `tsconfig.json` — type-checking only (`noEmit`), rooted at the repo root so it can also cover the four `src/` files it imports (`src/qsl/{message,types}.ts`, `src/http/{signatureBase,contentDigest}.ts`); entirely separate from the server's `tsconfig.json`/build output.
- `src/http/` — pure, dependency-free canonicalization shared by *both* `client/` and the server: `signatureBase.ts` (builds the RFC 9421 signature-base string) and `contentDigest.ts` (RFC 9530 Content-Digest). This is the one place client-side signing and server-side verification are guaranteed to agree byte-for-byte — never reimplement this logic elsewhere.
- `src/auth/` — server-side request-signature verification, account registry, and rate limiting (see "Server-client authentication" below). Deliberately has no `symbol-sdk` dependency (Ed25519 verification uses `node:crypto`, `ed25519.ts`) to preserve the server's symbol-sdk-free footprint (below).
- `src/symbol/` — blockchain plumbing the *server* needs, kept out of domain code:
  - `restClient.ts` — a thin `fetch` wrapper for the Symbol REST Gateway (`/transactions`, `/transactions/partial`, `/transactions/cosignature`, `/transactionStatus/:hash`, `/transactions/confirmed/:hash`, `/transactions/partial/:hash`, `/network/properties`, `/network/fees/transaction`). Throws `SymbolRestError` (carries the HTTP status) so route handlers can map it straight to a response code.
  - `transactionPayload.ts` — symbol-sdk-free parsing of a signed transaction payload: hash (`node:crypto` SHA3-256) and signature verification (reuses `src/auth/ed25519.ts`) over the exact byte ranges `SymbolFacade.hashTransaction`/`verifyTransaction` use (an aggregate's hashed data stops after `transactionsHash` + v3's `payload_size`), plus the hash a hash lock locks. `transactionPayload.test.ts` cross-checks it against real symbol-sdk-built transactions — keep that test passing if you touch the offsets.
  - `networkInfo.ts` — process-lifetime cache for the currency mosaic ID and generation hash seed (rarely change); the recommended and minimum fee multipliers (the latter used only by `POST /qsl` validation) are deliberately fetched fresh every call since they track network congestion. Backs `GET /network/params`, which the CLI client calls before building a transaction.
- `src/qsl/` — domain logic, no direct SDK/network imports beyond what `qslService.ts` needs:
  - `types.ts` — `QslCardData` (the QSO fields) and `QslCardView` (`awaiting_approval` / `approved` / `rejected_or_expired`).
  - `message.ts` — pure encode/decode between `QslCardData` and the raw transfer message bytes. A leading `0x00` byte marks "plain UTF-8 JSON," matching the network-wide convention explorers/wallets use to distinguish plaintext from `MessageEncoder`-encrypted messages (`0x01`). `encodeQslMessage` is also imported by `client/transactionBuilder.ts`.
  - `qslService.ts` — orchestrates the use cases: `getNetworkParams`, `validateQslSubmission` + `relayQslCard` (relay-only: announce the pre-signed hash lock, wait for confirmation, announce the pre-signed aggregate), `approveQslCard` (relay-only: announce the pre-signed cosignature), `getQslCard`, `getPendingQslCard` (coarse shape check only — the binding check is the CLI's rebuild-and-hash).
- `src/routes/qsl.ts`, `src/routes/accounts.ts`, `src/app.ts`, `src/index.ts` — Express wiring (`GET /network/params`, `POST /qsl`, `POST /qsl/:hash/approve`, `GET /qsl/:hash`, `GET /qsl/:hash/pending`, `POST /accounts`, `POST /accounts/:challengeId/confirm`). `POST /qsl` and `POST /qsl/:hash/approve` run through the `src/auth/` request-signature middleware first; `GET` routes never do.

### symbol-sdk v3 gotchas worth knowing before touching `client/` or `src/symbol/`

- Package is ESM-only (`"type": "module"` in its `package.json`), which is why this project is also `"type": "module"` with `tsconfig.json` set to `module`/`moduleResolution: "NodeNext"` — relative imports need explicit `.js` extensions even though the source is `.ts`.
- Two import roots: `symbol-sdk` (crypto primitives — `PrivateKey`, `PublicKey`, `Hash256`) vs. `symbol-sdk/symbol` (`SymbolFacade`, `models` namespace, `calculateTransactionFee`, etc.).
- Untyped transaction descriptors (`facade.transactionFactory.create({ type: 'transfer_transaction_v1', ... })`) accept plain strings/bigints and coerce internally; typed model setters (e.g. `transaction.fee = ...`) require the wrapped type (`new models.Amount(...)`), not a raw bigint.
- `facade.transactionFactory.static.attachSignature(transaction, signature)` returns the JSON string to PUT directly to the REST gateway (`{"payload": "..."}`) — no separate serialization step needed.
- `SymbolFacade.cosignTransactionHash(keyPair, hash, detached)` is a **static** method (not on the facade instance); `detached: true` cosignatures serialize via `.toJson()` into exactly the body `/transactions/cosignature` expects.
- The live testnet node's `/network/properties` echoes `currencyMosaicId` in a catapult-config style string with apostrophe digit-group separators, e.g. `"0x72C0'212E'67A0'8BCE"` — strip the `'` before `BigInt(...)`-parsing it (see `networkInfo.ts`).

## Client-side signing

Private keys never reach the server: transaction building and signing happen in `client/`, run locally by the user (`npm run client -- create|approve|get|register ...`). The server only relays already-signed payloads to the Symbol REST Gateway. This resolved the project's former known scaffold limitation (raw private keys in the request body) — see `docs/project-management/project-charter.md` risk R1 and `todo/TODO.md` TODO-003. The client also signs the HTTP requests themselves (`POST /qsl`, `POST /qsl/:hash/approve`), not just the SYMBOL transactions inside them — see "Server-client authentication" below.

## Server-client authentication

`POST /qsl` and `POST /qsl/:hash/approve` requests are signed by the client with the same SYMBOL account key used for transaction signing (RFC 9421 limited subset — `Content-Digest`/`Signature-Input`/`Signature` headers, see `docs/external-design/external-design.md` §1.1 and `docs/internal-design/internal-design.md` §7). Server verification is `src/auth/requestVerifier.ts`'s 4-step check (clock-skew window → Content-Digest match → Ed25519 signature → nonce replay) — the nonce is only *recorded* as used after the signature verifies (it's merely peeked earlier to still fail fast on an actual replay), not before, so a forged signature can never burn a victim's nonce. The `AUTH_MODE` env var (`observation`, the default, or `required`) controls whether a failed/missing signature actually blocks the request or just gets logged — `observation` is what keeps `npm test`/local dev working without every caller needing to sign. Flip to `required` before exposing a deployment beyond localhost. An optional account registry (`src/auth/accountRegistry.ts`, SQLite via `node:sqlite`) backs `POST /accounts`/`POST /accounts/:challengeId/confirm` for future tiered rate limiting; only the `free` tier exists today. Ed25519 verification deliberately uses `node:crypto`, not `symbol-sdk`, to keep the server free of that dependency (see the Layers list above).

## Quality assurance loop

Before considering a change complete when it touches both code and docs, or when it changes a document other engineers/third parties rely on (`docs/requirements/`, `docs/architecture/`, `docs/external-design/`), run the QA loop defined in `docs/project-management/quality-assurance.md`: invoke the `qa-critic` subagent (never as a `fork` — it must stay independent) with the scope reviewed, triage its findings by severity, fix Critical/High ones, and re-invoke it to check the fix. Stop and escalate to the user — do not keep looping or declare success on your own judgment — once any of that document's termination conditions (T2 round cap, T3 stall, T4 unresolved disagreement) is hit. Log the outcome in that document's QA記録 table.

## Competitiveness review

Separate from the QA loop, `docs/project-management/competitiveness-review.md` defines a one-shot (non-looping) process for judging symqsl against other QSL-confirmation options (LoTW, eQSL, Club Log, etc.) using the `product-critic` subagent (needs `WebSearch`/`WebFetch` — always invoke fresh, never as a `fork`). Run it at major milestones or before a public-release decision (it's release criterion G5 in `docs/project-management/project-charter.md`), not on every change. Triage its findings yourself: register 高 (high) priority gaps in `todo/`; record 中/低 (medium/low) ones in project docs per `competitiveness-review.md` section 6, where follow-up is optional. It never edits files or issues a pass/fail verdict.

## Security review

`docs/project-management/security-review.md` defines an adversarial-mindset loop (same T1–T4 termination structure as the QA loop) using the `security-critic` subagent — never as a `fork`. Where `qa-critic` assumes good faith, `security-critic` assumes an attacker: private-key handling in `client/`, input validation in `src/routes/`, hash-lock funds, and dependency supply chain. Run it whenever code touching key handling, signing, or network-facing validation changes, whenever a dependency is added/updated, and before a public-release decision (release criterion G6). Triage and fix Critical/High findings the same way as the QA loop; log the outcome in that document's 実施記録 table.

## Sustainability review

`docs/project-management/sustainability-review.md` defines a one-shot process (like the competitiveness review) using the `sustainability-critic` subagent (needs `WebSearch`/`WebFetch` for dependency-license lookups — always invoke fresh, never as a `fork`). It audits whether the project can survive without its current single maintainer: CI automation, `CONTRIBUTING.md`/`SECURITY.md`/issue-PR templates, dependency license health, and release management. Run it at major milestones, whenever `package.json`'s dependencies change substantively, and before a public-release decision (release criterion G7). Triage its findings the same way as competitiveness gaps (高 priority → `todo/`); it never edits files or issues a pass/fail verdict — implementing the actual artifacts (e.g. writing `CONTRIBUTING.md`, wiring up CI) is the main agent's job once triaged.
