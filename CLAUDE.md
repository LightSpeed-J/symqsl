# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

symqsl is a REST API, written in TypeScript, that uses the SYMBOL blockchain (`symbol-sdk` v3) to create, approve, store, and reference QSL card records for amateur radio contacts (QSOs). It currently targets SYMBOL **testnet** only (`https://sym-test-01.opening-line.jp:3001` by default, see `.env.example`). Licensed MIT (see `LICENSE`) — chosen deliberately for maximum adoption as a candidate de facto standard, not for revenue; keep new dependencies permissively licensed (MIT/BSD/Apache-2.0-compatible) to stay consistent, per the decision log in `docs/project-management/project-charter.md`.

## Project documents

`docs/` holds the full formal documentation set (プロジェクト文書, see `docs/README.md` for the index): project management, requirements, architecture, external design (API spec), internal design, a technical/operator guide, and an end-user guide, each in its own subdirectory. Those documents are the source of truth for specs and design decisions — this file is a condensed, task-oriented summary of `docs/internal-design/internal-design.md` for quick reference while coding. When a change here would also affect behavior or design described in `docs/`, update the corresponding document there too rather than letting them drift apart.

`todo/` is separate from `docs/` — it's a lightweight, ongoing task list shared between the user and Claude Code (see `todo/README.md` for the rules: IDs, states, priorities). When a task gets decided on in conversation (by either party), add it to `todo/TODO.md` rather than letting it live only in chat history; when one gets finished/dropped, update its state and date there.

## Commands

```bash
npm run dev         # tsx watch dev server (src/index.ts)
npm run build        # tsc -> dist/
npm start            # run built server (dist/index.js)
npm run typecheck    # tsc --noEmit
npm test             # vitest run
npx vitest run src/qsl/message.test.ts   # run a single test file
```

`.env` (copy from `.env.example`) configures `SYMBOL_NODE_URL`, `PORT`, `HASH_LOCK_AMOUNT_XYM`, `HASH_LOCK_DURATION_BLOCKS`.

## Architecture

The QSL lifecycle (create → approve → store → reference) maps directly onto SYMBOL's aggregate bonded transaction mechanism rather than being modeled as application-level state:

- **Create**: the issuing station's QSO data is JSON-encoded into the message of an embedded `transfer_transaction`, wrapped in an `aggregate_bonded_transaction`, and signed by the sender. A bonded aggregate does not settle until all required cosignatures are collected, so at this point it only exists as a pending partial transaction on the node — announcing it also requires a **hash lock transaction** (a bond, default 10 XYM / 5760 blocks) to be confirmed first, or the node rejects the bonded transaction. `qslService.createQslCard` does both steps: announce + wait for the hash lock, then announce the aggregate as partial.
- **Approve**: the contacted station cosigns the aggregate transaction's hash (a detached cosignature, no need to fetch the full transaction body). Announcing that cosignature *is* the approval — once all cosignatures are in, the node auto-confirms the aggregate.
- **Store**: confirmation is enforced by SYMBOL consensus, not by this service.
- **Reference**: any client resolves a QSL card by the aggregate transaction hash; `qslService.getQslCard` reads `/transactionStatus`, and once confirmed, decodes the embedded transfer's message back into `QslCardData`.

### Layers

- `src/symbol/` — all blockchain plumbing, kept out of domain code:
  - `facade.ts` — a single shared `SymbolFacade('testnet')`. This SDK version (`symbol-sdk` v3, the catbuffer/facade-based rewrite) has no `RepositoryFactory`/HTTP client built in — the facade only builds and signs transactions.
  - `restClient.ts` — a thin `fetch` wrapper for the Symbol REST Gateway (`/transactions`, `/transactions/partial`, `/transactions/cosignature`, `/transactionStatus/:hash`, `/transactions/confirmed/:hash`, `/network/properties`, `/network/fees/transaction`). Throws `SymbolRestError` (carries the HTTP status) so route handlers can map it straight to a response code.
  - `networkInfo.ts` — process-lifetime cache for the currency mosaic ID (rarely changes); the recommended fee multiplier is deliberately fetched fresh every call since it tracks network congestion.
  - `transactionBuilder.ts` — builds/signs the aggregate bonded QSL transaction, the hash lock transaction, and the approval cosignature.
- `src/qsl/` — domain logic, no direct SDK/network imports beyond what `qslService.ts` needs:
  - `types.ts` — `QslCardData` (the QSO fields) and `QslCardView` (`awaiting_approval` / `approved` / `rejected_or_expired`).
  - `message.ts` — pure encode/decode between `QslCardData` and the raw transfer message bytes. A leading `0x00` byte marks "plain UTF-8 JSON," matching the network-wide convention explorers/wallets use to distinguish plaintext from `MessageEncoder`-encrypted messages (`0x01`).
  - `qslService.ts` — orchestrates the three use cases described above.
- `src/routes/qsl.ts`, `src/app.ts`, `src/index.ts` — Express wiring (`POST /qsl`, `POST /qsl/:hash/approve`, `GET /qsl/:hash`).

### symbol-sdk v3 gotchas worth knowing before touching `src/symbol/`

- Package is ESM-only (`"type": "module"` in its `package.json`), which is why this project is also `"type": "module"` with `tsconfig.json` set to `module`/`moduleResolution: "NodeNext"` — relative imports need explicit `.js` extensions even though the source is `.ts`.
- Two import roots: `symbol-sdk` (crypto primitives — `PrivateKey`, `PublicKey`, `Hash256`) vs. `symbol-sdk/symbol` (`SymbolFacade`, `models` namespace, `calculateTransactionFee`, etc.).
- Untyped transaction descriptors (`facade.transactionFactory.create({ type: 'transfer_transaction_v1', ... })`) accept plain strings/bigints and coerce internally; typed model setters (e.g. `transaction.fee = ...`) require the wrapped type (`new models.Amount(...)`), not a raw bigint.
- `facade.transactionFactory.static.attachSignature(transaction, signature)` returns the JSON string to PUT directly to the REST gateway (`{"payload": "..."}`) — no separate serialization step needed.
- `SymbolFacade.cosignTransactionHash(keyPair, hash, detached)` is a **static** method (not on the facade instance); `detached: true` cosignatures serialize via `.toJson()` into exactly the body `/transactions/cosignature` expects.
- The live testnet node's `/network/properties` echoes `currencyMosaicId` in a catapult-config style string with apostrophe digit-group separators, e.g. `"0x72C0'212E'67A0'8BCE"` — strip the `'` before `BigInt(...)`-parsing it (see `networkInfo.ts`).

## Known scaffold limitation

Routes accept raw private keys in the request body and sign server-side — acceptable only for local testnet development, called out in README.md. This needs to become client-side signing before any real (mainnet or fund-bearing) use.

## Quality assurance loop

Before considering a change complete when it touches both code and docs, or when it changes a document other engineers/third parties rely on (`docs/requirements/`, `docs/architecture/`, `docs/external-design/`), run the QA loop defined in `docs/project-management/quality-assurance.md`: invoke the `qa-critic` subagent (never as a `fork` — it must stay independent) with the scope reviewed, triage its findings by severity, fix Critical/High ones, and re-invoke it to check the fix. Stop and escalate to the user — do not keep looping or declare success on your own judgment — once any of that document's termination conditions (T2 round cap, T3 stall, T4 unresolved disagreement) is hit. Log the outcome in that document's QA記録 table.

## Competitiveness review

Separate from the QA loop, `docs/project-management/competitiveness-review.md` defines a one-shot (non-looping) process for judging symqsl against other QSL-confirmation options (LoTW, eQSL, Club Log, etc.) using the `product-critic` subagent (needs `WebSearch`/`WebFetch` — always invoke fresh, never as a `fork`). Run it at major milestones or before a public-release decision (it's release criterion G5 in `docs/project-management/project-charter.md`), not on every change. Triage its findings yourself: register 高 (high) priority gaps in `todo/`; record 中/低 (medium/low) ones in project docs per `competitiveness-review.md` section 6, where follow-up is optional. It never edits files or issues a pass/fail verdict.
