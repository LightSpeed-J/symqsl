# Contributing to symqsl

Thanks for your interest in symqsl. This project's goal is to become a dominant, MIT-licensed open-source way to confirm amateur radio QSOs on-chain — see `docs/project-management/project-charter.md` for the full background.

## Pull requests are not accepted

This repository does not accept pull requests; the maintainer makes every change. What you can do:

- **Use it.** Read, run, fork and modify the code under the [MIT License](LICENSE).
- **Open an issue** for a bug report, a question or a suggestion (see below). A suggested fix is welcome as text or a diff inside the issue; the maintainer decides whether and how to apply it.
- **Report a security vulnerability privately**, as [SECURITY.md](SECURITY.md) describes — never as a public issue.

（日本語: プルリクエストは受け付けていません。コードはMITライセンスのもとで自由に参照・利用・フォーク・改変できます。不具合の報告・質問・提案はIssueで、脆弱性はSECURITY.mdの方法で非公開でお知らせください。リポジトリへの変更は、すべてメンテナーが行います。）

## Before opening an issue

Most of this project's development so far has happened through Claude Code pair-programming sessions with the maintainer, which is why the decision-making is unusually well-documented (see `docs/project-management/project-charter.md`'s 意思決定ログ / decision log) — reading that, plus `docs/README.md`'s index of the seven formal project documents, is the fastest way to understand *why* things are built the way they are before changing them.

- Check `todo/TODO.md` first — it tracks known open work and in-progress decisions; your issue or idea might already be there.
- For a bug, say which network (testnet/mainnet), how you got the CLI and its version (the command you run symqsl with, followed by `--version`, e.g. `npx symqsl@<the version you run> --version` for the standalone package, or `npm run client -- --version` in a checkout — then also the commit, `git rev-parse --short HEAD`) and the exact command and output — with private keys and anything else secret removed.
- For a feature idea, note that this project maps its domain logic directly onto SYMBOL blockchain mechanics in a specific way (see `docs/architecture/architecture.md` and `docs/internal-design/internal-design.md`); explaining the problem you want solved helps more than a finished design.

## Development setup (to run, study or fork the code)

You need Node.js 22.13 or later (`engines` in `package.json`; the server's account registry uses `node:sqlite`, available without a flag from 22.13). CI runs every check on Node.js 26, and the tests and the build on 22.13.0 too.

```bash
npm ci
cp .env.example .env
npm run dev
```

This connects to SYMBOL **testnet** by default — see `README.md` for details, including how to use the CLI client (`client/`) to sign transactions locally (the server never handles private keys).

## Checks

The maintainer runs the same checks CI (`.github/workflows/ci.yml`) runs before every change; run them in a fork too. `npm test` makes no network requests (a test that tries to reach anything but this machine fails; checks against the live testnet are `npm run test:live`, which CI runs weekly and which is not one of these checks). It does not read your local `.env`, but variables exported in your shell (e.g. `AUTH_MODE=required`) still apply, so run it without them.

```bash
npm run typecheck
npm run typecheck:client
npm run lint
npm run format:check
npm test
npm run check:versioning
npm run build
npm run build:cli
```

`npm run check:versioning` checks how documents and `todo/` record versions and history; CI also checks the changes since the previous commit (a changed document needs a new version, committed history rows are never rewritten). `npm run verify` runs these checks in turn except `build:cli` (add `-- --cli`), with the version check against `HEAD`, and prints only what fails. Run `npm run hooks:install` once per clone, on a checkout you trust, to run that check on what you commit (it copies the hook and the check scripts into `.git/`, so a branch you check out cannot change what runs; re-run it after the check scripts change or Node.js is upgraded), and raise a document's version with `npm run doc:bump -- <file> <patch|minor|major> "<summary>"`.

(CI also installs the `build:cli` tarball into an empty project and checks the `symqsl` command starts.)

`npm run lint:fix` and `npm run format` can auto-fix most style issues. See `docs/internal-design/internal-design.md` §11 (コーディングスタイル方針) for the coding-style policy — code should read as idiomatic for the language it's written in, not just "pass the compiler."

Code and the documents under `docs/` are kept in step: a change to one of `docs/requirements/`, `docs/architecture/` or `docs/external-design/` (or a document another engineer/third party relies on) goes in the same commit as the code — `CLAUDE.md` and `docs/project-management/quality-assurance.md` describe why.

## Reporting bugs vs. security issues

Everyone taking part is asked to follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Regular bugs: open a GitHub issue. Suspected security vulnerabilities (especially anything touching private-key handling or the mutual-confirmation guarantee QSL cards are supposed to provide): see `SECURITY.md` instead — please don't file those as public issues.

## License

The code is under the [MIT License](LICENSE). If you include a suggested fix (code or text) in an issue, you agree it may be used in this project under that license.
