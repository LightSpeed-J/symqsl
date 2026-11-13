# symqsl (CLI)

The command-line client of [symqsl](https://github.com/LightSpeed-J/symqsl): create, approve and look up QSL card
records for amateur radio contacts on the SYMBOL blockchain. A card is confirmed only when both stations have signed
it. Transactions are built and signed on your own machine; private keys are never sent to the symqsl server.

This package contains only the CLI and its one runtime dependency (`symbol-sdk`). It does not install the server or
any development tools.

```bash
npx symqsl                      # show usage
npx symqsl get <aggregateTransactionHash> --server https://<symqsl server>
SENDER_PRIVATE_KEY=<64 hex digits> npx symqsl create --qsl-data qsl-data.json \
  --recipient-public-key <contacted station's public key> --server https://<symqsl server>
npx symqsl pending --public-key <your PUBLIC key> --server https://<symqsl server>
COSIGNER_PRIVATE_KEY=<64 hex digits> npx symqsl approve <aggregateTransactionHash> --server https://<symqsl server>
```

Every command signs for the SYMBOL testnet unless `--network mainnet` is given (mainnet is experimental and spends
real XYM). Pass private keys through environment variables or the masked prompt, never as arguments. See the
[project README](https://github.com/LightSpeed-J/symqsl#readme) for the full description, spending limits and
safety notes.

License: MIT.
