# Changelog

All notable changes to symqsl are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The repository (server, CLI and web page) and the standalone CLI package (`packaging/cli/`) share one version number; the command you run it with, followed by `--version` (e.g. `npx symqsl@<the version you run> --version`, standalone package), or `npm run client -- --version` (checkout) prints it. While the version is 0.x, the HTTP API, the CLI's commands and options, and the files the CLI writes may change from one minor version to the next; every such change is listed here.

（日本語: このファイルは symqsl の変更履歴です。リポジトリ〔サーバー・CLI・Webページ〕とCLIの単独パッケージは、同じ版番号を使います。版が0.xの間は、HTTPのAPI、CLIのコマンドとオプション、CLIが書き出すファイルが、マイナーバージョンの間で変わることがあります。変わる場合は、ここに記載します。）

## [Unreleased]

### Security

- **CLI:** on mainnet, `create` at a terminal always shows both accounts, the server, the cost, the approval deadline and the QSO, and asks before it saves and sends the card; no option skips the question. Before, a card addressed with `--recipient-public-key` alone, with a key typed at the prompt, was sent without a question, so a pasted command line could choose the recipient unseen. This one question replaces the separate ones about the signing account and about loosened limits. **A script you start from a terminal now stops at it**; where standard input is not a terminal (cron, CI, a pipe or a redirection) `create` still sends the card without a question, after showing it. `resubmit` does not ask either. Testnet is unchanged.

## [0.3.0] - 2026-12-26

Some scripts need changes: **read the whole Security section before you update a script or an unattended job**; the changes that stop one are in bold. The API between the CLI and the server has not changed, so the CLI and the server can be updated separately from 0.2.0.

### Security

[GHSA-vwjv-q79c-365p](https://github.com/LightSpeed-J/symqsl/security/advisories/GHSA-vwjv-q79c-365p) (CLI 0.1.0 and 0.2.0). These make it harder for a command line somebody else wrote, for example one an AI assistant suggests, to act for you at your terminal without you noticing. **They do not protect a private key that is set in the environment:** where standard input is not a terminal, which is the usual case in an AI assistant's own shell, `approve`, `claim` and `attest` still sign with it when given `--yes`, and `create` signs without `--yes` (on mainnet, the CLI now refuses where it recognizes an assistant's shell without a terminal; see below). Do not start an AI assistant from a shell where a key is set. They also do not stop a program that writes symqsl's files directly or imitates a terminal.

- **CLI:** `attestors add` and `attestors remove` ask you to confirm and need an interactive terminal; no option skips the question. **Scripts that ran them without a terminal stop working.** `add` also warns when it removes or raises a cutoff height, and when the name is already used for another key.
- **CLI:** at a terminal, `approve`, `claim`, `attest cosign` and `attest revoke` always ask, even with `--yes`. **This includes a script you start from a terminal.** `--yes` works as before where standard input is not a terminal (cron, CI, a pipe).
- **CLI:** `attest create` now shows the attestation and asks before writing it. **Where standard input is not a terminal it needs `--yes`.**
- **CLI:** `create` asks before a `--recipient-public-key` given with `--to-callsign` replaces a different key you accepted for that callsign, **and refuses without a terminal**. Before, the key was replaced without a warning if any account claimed the callsign with it. On mainnet it also asks before recording a first key given this way; without a terminal it sends the card but does not record the key.
- **CLI:** on mainnet, `create --to-callsign` asks before the first use of a key attested by an attestor you trust, **and refuses without a terminal**.
- **CLI:** on mainnet, spending limits looser than the defaults (`--max-fee-xym` and the other limit options) are accepted only at an interactive terminal, and `create` then shows the amounts and asks. **Unattended mainnet runs that loosen a limit stop working**; the defaults and stricter limits work as before. Before, a command line together with a hostile server could get a fee close to the account's whole balance signed without a question.
- **CLI:** **on mainnet, commands that sign refuse to run in the shell of an AI assistant** (Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot CLI, OpenCode, or a tool that sets `AI_AGENT`) unless it is an interactive terminal. This only recognizes environment variables those tools set, so it is a safety net, not a guarantee. In such a shell the spending limits cannot be loosened on mainnet, with or without a terminal. **Otherwise an assistant that runs commands on a pseudo-terminal is not stopped, and `create` can then sign without a question, within the default limits (10 XYM locked and up to 1 XYM in fees per card); a tool the CLI does not recognize could also loosen those limits, and then much more can be lost.** This risk is accepted for now so that people can keep working together with AI assistants; a fundamental solution is still to be found.
- **CLI:** when an environment variable moves your list of trusted attestors or accepted callsign keys (`SYMQSL_TRUSTED_ATTESTORS_FILE`, `SYMQSL_KNOWN_CALLSIGNS_FILE`, `XDG_CONFIG_HOME`, `HOME`), the commands that use the list say which file they use.
- **CLI:** what was typed or pasted before a question appears no longer answers it, and **a command that must ask stops when standard error is redirected** (for example `2>log`), since the question could not be seen.

### Changed

- **CLI:** `create` refuses a QSO time more than 5 minutes ahead of your computer's clock before anything is signed, since verifiers would not accept the card. A common cause is local time written with a `Z` without converting it to UTC.
- **Server:** a refused request (4xx, or 503 when the server is busy) is logged as one line (method, path, status, reason) instead of a stack trace, so a flood of bad requests swells the log far less. Other failures (5xx) are logged in full as before.
- **Server:** its dependencies express (5.3.0) and dotenv (18.0.10) are updated. How `.env` is read has not changed.
- **Docker image:** the base image is pinned to a digest.

### Known limitations

The limitations listed under 0.2.0, and through it 0.1.0, still apply. New here: the protection against an AI assistant that signs on its own has gaps, described under Security above. At a terminal too, `create` with only `--recipient-public-key` signs without a final question, within the spending limits (on mainnet it asks first if the key comes from the environment): check the recipient key and the server before you type your key.

## [0.2.0] - 2026-12-25

Update the server together with the CLI: with a 0.1.0 server, `get` cannot check an approved card's signatures (see below). The server is not on npm: update its checkout or Docker image, or ask its operator to. A 0.1.0 CLI keeps working with a 0.2.0 server.

### Added

- **CLI:** every command that talks to a server warns when `--server` (or `SYMQSL_SERVER_URL`) is plain `http://` to a host other than this machine, since anyone on the network path could read and change the server's answers. Use `https://` for a server on another machine.
- **Server, CLI:** `GET /callsigns/attestations` takes an optional `toHeight`, and the CLI passes the cutoff height set with `attestors add --cutoff-height`. Someone holding an attestor's leaked key can no longer make that attestor's earlier attestations of a station uncheckable by sending it 100 or more transfers after the cutoff. Needs both the CLI and the server updated; with an older server the result is as before.

### Changed

- **CLI:** on mainnet, a plain `http://` server on another machine is refused. On every network, a server address that is not `http(s)://<host>` is refused, and the CLI no longer follows redirects from the server.
- **Server:** the hash lock amount a submission must lock is converted from `HASH_LOCK_AMOUNT_XYM`'s decimal digits exactly, not with floating point (which could be off by 1 micro-XYM for very large values with 6 decimal places), and a value that `GET /network/params` cannot send exactly as a JSON number now stops the server at startup.
- **Docker image:** it now sets `AUTH_MODE=required`, since it listens on every interface; it does not start without `PUBLIC_AUTHORITY` (e.g. `-e PUBLIC_AUTHORITY=localhost:3000` when only the host machine uses it). To try it without signatures, pass `-e AUTH_MODE=observation` explicitly. An `AUTH_MODE` line in an env file passed with `--env-file` still overrides it, so `.env.example` no longer sets one: if your `.env` was made from an earlier `.env.example`, remove its `AUTH_MODE=observation` line. The server's own default stays `observation`.
- **Server:** an empty `AUTH_MODE` (e.g. `-e AUTH_MODE=`) now stops the server at startup instead of meaning `observation`.

### Security

- **CLI, server** ([GHSA-7xww-524g-9c44](https://github.com/LightSpeed-J/symqsl/security/advisories/GHSA-7xww-524g-9c44))**:** with 0.1.0, a hostile symqsl server could make `get` show a card that neither station signed as approved, and as ATTESTED if you trust an attestor (0.1.0 listed this as a known limitation: `get` relied on the server's report). `get` now rebuilds the card from the server's answer, matches it to the ID you gave, and checks both accounts' signatures. That the card was confirmed, and when, is still the server's report. Details of the change:
  - `GET /qsl/:hash` returns `issuerSignature`, `approverSignature`, `maxFee` and `deadline` for an approved card. With a server before 0.2.0, which does not return them, a card cannot be checked: update the server.
  - For a card that fails the check, or whose message fails the strict check, `get` prints a warning, does not judge attestations, refuses `--format adif`, and now exits with code 1.
  - A card made by other software with its two transfers in the other order, or approved by a multisig account, also fails, since `get` cannot check it: check such a card with a node (verification procedure §3.2, `docs/user-guide/verification-procedure.en.md`).
  - A confirmation time that the signed deadline rules out is not used, an answer with an unknown card state is refused, and fields a card does not have are no longer shown.

### Known limitations

The limitations listed under 0.1.0 still apply, except that `get` now checks an approved card's signatures and public keys itself. That the card was confirmed, when, and the lists of attestations and revocations are still the server's report: award managers should follow the verification procedure (`docs/user-guide/verification-procedure.en.md`).

## [0.1.0] - 2026-12-20

The first public version of the repository, and the first functional release of the standalone CLI package on npm (0.0.0 only reserved the name).

### Added

- **QSL cards on SYMBOL.** A card is an aggregate bonded transaction: the issuing station signs the QSO data, and the card settles only once the contacted station cosigns it. The CLI builds and signs everything locally; the server never receives a private key and only checks and relays signed payloads.
- **CLI commands:** `create` (from JSON or a one-record ADIF file, to a public key or to a claimed callsign), `resubmit`, `approve`, `pending`, `get` (JSON or ADIF, with checks for award managers), `outbox`, `claim`, `lookup`, `attest` (third-party attestations of a callsign claim), `attestors`, `register` and `--version`.
- **Safety checks in the CLI:** `approve` rebuilds the pending card and refuses anything but a QSL card addressed to you; `create` refuses cards no approver would accept and payments above its spending limits, and saves the signed submission so a failed relay can be completed with `resubmit` without a new bond. Options are read strictly: an option the command does not have (a misspelling included), an option given twice, an option where a value should be, an argument starting with one hyphen or a typographic dash, or an extra argument (such as `false` after `--accept-unverified`) stops the command before it does anything.
- **Server:** the REST API in `docs/external-design/external-design.md` (signed requests per RFC 9421, rate limits shared fairly between sources, an optional account registry), and a read-only web page for looking up cards. The server warns at startup when it runs with `AUTH_MODE=observation` (unsigned, badly signed or replayed requests let through) and its settings suggest other machines may reach it: a non-loopback `HOST` (as in the Docker image), `TRUST_PROXY`, or a `PUBLIC_AUTHORITY` that is public or `from-host`.
- **Callsign directory (stage 1):** self-asserted callsign claims on the station's own account, and attestations by third parties the user chooses to trust.
- **Distribution:** a Dockerfile for the server, and the standalone CLI package `symqsl` on npm, with its dependencies bundled at the tested versions (`npm run build:cli`). Each version is staged on npm by the release workflow with provenance and published only after the maintainer approves it there with two-factor authentication. The CLI's hints name the exact version it runs (`npx symqsl@<version> …`, never a bare `npx symqsl`), and when the issuer runs the standalone package and its server can be named, the request `create` prints has the contacted station run that same version from npm, with no checkout or server of their own.
- **Third-party notices:** the standalone CLI package includes `THIRD_PARTY_NOTICES.md` with the license of each bundled dependency, and its build refuses a dependency tree or license that has not been reviewed. `symbol-crypto-wasm-node`, which declares no license, is not redistributed: the package bundles a stand-in written by the project (MIT, same name and version), whose functions throw if called; the CLI never calls them. The bundled copies of `symbol-sdk` and `bitcore-lib` leave out their browser builds, which the CLI never loads.
- **Documents:** requirements, architecture, API specification, internal design, technical guide, user guide and a verification procedure for award managers, in Japanese (the source of truth) with English translations of the user-facing ones.

### Security

- **Telling a genuine release apart:** `SECURITY.md` says how to check a published CLI version before its first run (the exact package name, and npm provenance naming this repository and its release workflow, at the commit of the version's `cli-v<version>` tag), that provenance does not prove the single maintainer meant to publish it, to run the exact version checked, and what to do if the project goes quiet; the READMEs and the npm package page say the same in short.
- The CLI derives keys, signs and verifies with `symbol-sdk`'s JavaScript Ed25519 implementation, not its default WebAssembly build: that build (`symbol-crypto-wasm-node` 0.1.1) contains `curve25519-dalek` 3.2.0, which is affected by RUSTSEC-2024-0344 and has not been republished upstream. Keys and signatures are unchanged (checked against the RFC 8032 vectors, `node:crypto` and the WebAssembly build). Because the JavaScript verify alone accepts signatures made against small-order public keys, which the WebAssembly build and the Symbol node refuse, every signature the CLI checks (pending cards, attestations) now also has its public key and S checked first.

### Known limitations

- Testnet is the default. Mainnet works only when chosen explicitly, spends real XYM and is experimental until the mainnet check (TODO-050) is done.
- A card must be approved within about 47 hours, or it expires and the issuer's bond (usually 10 XYM) is forfeited. There is no reject, cancel, extend or notification.
- Callsign claims are self-asserted; nothing is shown as verified unless you trust an attestor.
- `get` relies on the server's report that a card is approved (and of its public keys) until it verifies the confirmed transaction's signatures itself (TODO-072), and says so for a server that is not on your own machine; award managers should follow the verification procedure in `docs/user-guide/`.
- The approval request of an issuer running the standalone package names the issuer's exact version (`npx symqsl@<version>`). A `.tgz` built from a checkout carries the version number of the last release (or of one not yet published), so with such a build the contacted station may get a version that is not on npm, or not the code the issuer runs: issuers should run a published version.
- symqsl confirmations do not count for LoTW/DXCC awards.
- Not implemented yet: the log-matching workflow without a bond or deadline (FR-6, TODO-048), and the MCP server mode for AI assistants (TODO-066).

See `todo/TODO.md` for all open work and `docs/project-management/project-charter.md` for the tracked risks.

[Unreleased]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.3.0...HEAD
[0.3.0]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.2.0...cli-v0.3.0
[0.2.0]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.1.0...cli-v0.2.0
[0.1.0]: https://github.com/LightSpeed-J/symqsl/releases/tag/cli-v0.1.0
