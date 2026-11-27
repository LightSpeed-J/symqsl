# Contributing to symqsl

Thanks for your interest in symqsl. This project's goal is to become a dominant, MIT-licensed open-source way to confirm amateur radio QSOs on-chain — see `docs/project-management/project-charter.md` for the full background. Contributions are welcome.

## Before you start

Most of this project's development so far has happened through Claude Code pair-programming sessions with the maintainer, which is why the decision-making is unusually well-documented (see `docs/project-management/project-charter.md`'s 意思決定ログ / decision log) — reading that, plus `docs/README.md`'s index of the seven formal project documents, is the fastest way to understand *why* things are built the way they are before changing them.

- **Small fixes** (typos, obvious bugs, doc corrections): open a PR directly.
- **Anything larger** (new features, API changes, architectural changes): please open an issue first to discuss the approach before writing code. This project maps its domain logic directly onto SYMBOL blockchain mechanics in a specific way (see `docs/architecture/architecture.md` and `docs/internal-design/internal-design.md`), so a design discussion up front avoids wasted work.
- Check `todo/TODO.md` first — it tracks known open work and in-progress decisions; your issue or idea might already be there.

## Development setup

You need Node.js 22.13 or later (`engines` in `package.json`; the server's account registry uses `node:sqlite`, available without a flag from 22.13). CI runs on Node.js 26.

```bash
npm ci
cp .env.example .env
npm run dev
```

This connects to SYMBOL **testnet** by default — see `README.md` for details, including how to use the CLI client (`client/`) to sign transactions locally (the server never handles private keys).

## Before opening a pull request

Run the same checks CI (`.github/workflows/ci.yml`) runs, and make sure they all pass. `npm test` does not read your local `.env`, but variables exported in your shell (e.g. `AUTH_MODE=required`) still apply, so run it without them.

```bash
npm run typecheck
npm run typecheck:client
npm run lint
npm run format:check
npm test
npm run build
npm run build:cli
```

(CI also installs the `build:cli` tarball into an empty project and checks the `symqsl` command starts.)

`npm run lint:fix` and `npm run format` can auto-fix most style issues. See `docs/internal-design/internal-design.md` §11 (コーディングスタイル方針) for the coding-style policy — code should read as idiomatic for the language it's written in, not just "pass the compiler."

If your change touches both code and one of `docs/requirements/`, `docs/architecture/`, or `docs/external-design/` (or a document another engineer/third party relies on), update that document in the same PR — `CLAUDE.md` and `docs/project-management/quality-assurance.md` describe why these are meant to stay in sync.

## Reporting bugs vs. security issues

Everyone taking part is asked to follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Regular bugs: open a GitHub issue. Suspected security vulnerabilities (especially anything touching private-key handling or the mutual-confirmation guarantee QSL cards are supposed to provide): see `SECURITY.md` instead — please don't file those as public issues.

## License

By contributing, you agree your contributions will be licensed under this project's [MIT License](LICENSE).
