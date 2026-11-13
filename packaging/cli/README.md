# symqsl (CLI)

The command-line client of [symqsl](https://github.com/LightSpeed-J/symqsl): create, approve and look up QSL card
records for amateur radio contacts on the SYMBOL blockchain. A card is confirmed only when both stations have signed
it. Transactions are built and signed on your own machine; private keys are never sent to the symqsl server.

This package contains only the CLI and its runtime dependencies, bundled at the exact versions the project tests:
installing it fetches nothing else from the registry and runs no install scripts. It does not include the server or
any development tools.

**Before this package is published to npm** (it is not yet), install the `.tgz` you built in an empty directory and
run the CLI from that directory with `--no-install`, so npx can never fetch a different package of the same name:

```bash
mkdir symqsl-cli && cd symqsl-cli && npm init -y
npm install --ignore-scripts <path to symqsl-<version>.tgz>
npx --no-install symqsl            # show usage; use `npx --no-install symqsl <command>` below as well
```

**After publication**, always name the version you mean:

```bash
npx symqsl@<version>                     # show usage
npx symqsl@<version> get <aggregateTransactionHash> --server https://<symqsl server>
npx symqsl@<version> create --qsl-data qsl-data.json \
  --recipient-public-key <contacted station's public key> --server https://<symqsl server>
npx symqsl@<version> pending --public-key <your PUBLIC key> --server https://<symqsl server>
npx symqsl@<version> approve <aggregateTransactionHash> --server https://<symqsl server>
```

`create` and `approve` ask for the private key with a masked prompt. Do not type a key on the command line (for
example `SENDER_PRIVATE_KEY=... npx ...`): it would be saved in your shell history. If you must use an environment
variable, set it without echo, e.g. `read -rs SENDER_PRIVATE_KEY && export SENDER_PRIVATE_KEY`.

Every command signs for the SYMBOL testnet unless `--network mainnet` is given (mainnet is experimental and spends
real XYM). See the [project README](https://github.com/LightSpeed-J/symqsl#readme) for the full description, spending
limits and safety notes.

`npm audit` reports advisories for `bn.js` and `elliptic`, reached through `symbol-sdk`'s mnemonic/HD-wallet code. The
CLI never calls that code (it is banned in the project's lint rules), so the affected functions do not run; the project
tracks this as TODO-046 and re-checks it with every `symbol-sdk` update.

License: MIT.
