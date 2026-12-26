# symqsl (CLI)

The command-line client of [symqsl](https://github.com/LightSpeed-J/symqsl): create, approve and look up QSL card
records for amateur radio contacts on the SYMBOL blockchain. A card is confirmed only when both stations have signed
it. Transactions are built and signed on your own machine; private keys are never sent to the symqsl server.

This package contains only the CLI and its runtime dependencies, bundled at the exact versions the project tests:
installing it fetches nothing else from the registry and runs no install scripts. It does not include the server or
any development tools.

**From npm**, always name the exact version you checked (see "Check a version" below), and run it in a folder
that is not inside another project:

```bash
npx symqsl@<version>                     # show usage
npx symqsl@<version> get <aggregateTransactionHash> --server https://<symqsl server>
npx symqsl@<version> create --qsl-data qsl-data.json \
  --recipient-public-key <contacted station's public key> --server https://<symqsl server>
npx symqsl@<version> pending --public-key <your PUBLIC key> --server https://<symqsl server>
npx symqsl@<version> approve <aggregateTransactionHash> --server https://<symqsl server>
npx symqsl@<version> claim <your callsign> --server https://<symqsl server>
npx symqsl@<version> lookup <callsign> --server https://<symqsl server>
```

Never run a bare `npx symqsl` or `npx symqsl@latest`: they run whatever is newest under the name. The CLI's own
hints name the version you are running (`npx symqsl@<version> …`).

**From a `.tgz` you built from a checkout of the repository** (`npm run build:cli`), install it in an empty directory
and run the CLI from that directory with the same exact version and `--no-install`, which uses that install and fails
instead of downloading from the registry if the version does not match:

```bash
mkdir symqsl-cli && cd symqsl-cli && npm init -y
npm install --ignore-scripts <path to symqsl-<version>.tgz>
npx --no-install symqsl@<version>        # show usage
```

**Check a version before you first run it.** This text can be copied word for word onto a lookalike package, so check
the facts, not the page's links. The package name is exactly `symqsl` (unscoped). Every runnable version is built by the
release workflow of the repository `github.com/LightSpeed-J/symqsl`: on
`https://www.npmjs.com/package/symqsl/v/<version>` (type the address), the **Provenance** section must show a source
commit in exactly that repository and the build file `.github/workflows/release-cli.yml`, and that repository's tag
`cli-v<version>` must point to that commit. Only the code-free placeholders `0.0.0` and `0.0.0-stage` have none.
Provenance does not prove that the project's single maintainer meant to publish a version, so run the exact version you
checked (never a range or `@latest`), and move to a new one only after checking it the same way. The full steps, and
what to do if the project goes quiet, are in SECURITY.md in that repository (section "Telling a genuine release apart").

Run `npx symqsl@<version>` with no command for the full list (including `resubmit`, `outbox`, `attest`, `attestors`,
`register` and `--to-callsign`). `--version` prints the version you have (say it when you report a problem); changes
between versions are listed in the project's
[CHANGELOG.md](https://github.com/LightSpeed-J/symqsl/blob/main/CHANGELOG.md).

Commands that sign (`create`, `resubmit`, `approve`, `claim`, `register`, `attest create|cosign|revoke`) ask for the
private key with a masked prompt. If the environment variable they read (`SENDER_PRIVATE_KEY`, or
`COSIGNER_PRIVATE_KEY` for `approve`) is set, they use that key without asking and say so, and every one of them shows
the address of the account that will sign: check it is the one you meant. On mainnet, `create` shows both accounts,
the server, the cost and the QSO and asks before sending the card; no option skips the question. Where standard input
is not a terminal (cron, CI, a pipe or a redirection such as `< /dev/null`), the card is shown and sent without a
question; a key from the environment then needs `--expect-account <address>`. So do not run a command line somebody
else wrote that redirects its input while a key is set. `resubmit` never asks: it sends the saved card as it is, so
check its `--server`. `create` and `claim` check the account can pay before sending anything. Do not type a key on the
command line (for example `SENDER_PRIVATE_KEY=... npx ...`): it would be saved in your shell history. If you must use
an environment variable, set it without echo, e.g. `read -rs SENDER_PRIVATE_KEY && export SENDER_PRIVATE_KEY`. Do not
start an AI assistant or other tool that runs commands from a shell where a key is set: commands it runs can sign with
the key without asking you (on mainnet the CLI refuses where it recognizes an assistant's shell without a terminal,
but don't rely on that: a tool that runs commands on a pseudo-terminal is not stopped from signing within the default
spending limits (and a tool the CLI does not recognize could also loosen those limits, and then much more can be
lost), which is accepted for now so that people can work together with AI assistants).

A card must be approved by the contacted station within about 47 hours, or it expires and the issuer's hash lock
bond (usually 10 XYM) is forfeited. After sending, `create` prints a request ready to forward to the contacted station
and when to check on the card; `get` shows the deadline while the card awaits approval. Sent cards are recorded
locally: `outbox` lists them with their state and next check time (`outbox --prune` drops settled ones and names
them; states are what the server reports, so check doubtful ones through another server or a block explorer), and
`create --ics <file>` writes the check times as calendar events.

`get` checks on your machine that both accounts signed an approved card. If it can't, or the message fails its strict
check, it prints a `WARNING` and exits with code 1: do not accept that card. That the card was confirmed, and when, is
the server's report. How to check a card fully, including directly with a node, is in the project's
[verification procedure](https://github.com/LightSpeed-J/symqsl/blob/main/docs/user-guide/verification-procedure.en.md)
(the CLI's messages refer to its sections, such as §3.2).

Every command signs for the SYMBOL testnet unless `--network mainnet` is given (mainnet is experimental and spends
real XYM). See the [project README](https://github.com/LightSpeed-J/symqsl#readme) for the full description, spending
limits and safety notes.

`npm audit` reports advisories for `bn.js` and `elliptic`, reached through `symbol-sdk`'s mnemonic/HD-wallet code. The
CLI never calls that code (it is banned in the project's lint rules), so the affected functions do not run; the project
tracks this as TODO-046 and re-checks it with every `symbol-sdk` update. The CLI signs and verifies with `symbol-sdk`'s
JavaScript Ed25519, never its WebAssembly build (`symbol-crypto-wasm-node`, which contains `curve25519-dalek` 3.2.0,
affected by RUSTSEC-2024-0344); this package does not even include that build (see below).

License: the MIT license in `LICENSE` covers symqsl's own code. The bundled dependencies are each under their own
license; `THIRD_PARTY_NOTICES.md` lists them with their license texts. To keep out code the CLI never loads, the
bundled copies of `symbol-sdk` and `bitcore-lib` leave out their browser builds, so they differ from the packages
published on npm. `symbol-crypto-wasm-node`, which `symbol-sdk` imports, declares no license, so it is not
redistributed: in its place this package bundles a stand-in written by the symqsl project (MIT), with the same name
and version, which the CLI never calls (every function in it throws). The project has asked the upstream authors to
state a license. Tools that read package metadata (for example `npm sbom`) list the stand-in as
`symbol-crypto-wasm-node@0.1.1` under MIT: that describes the stand-in, not the upstream package.
