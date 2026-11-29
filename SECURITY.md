# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for a suspected security vulnerability (e.g. private-key handling in `client/`, transaction validation in `src/routes/`, or anything that could let one party bypass the mutual-confirmation guarantee QSL cards are supposed to provide).

Instead, use GitHub's private vulnerability reporting feature for this repository: go to the **Security** tab → **Advisories** → **Report a vulnerability**. This reaches the maintainer privately, without exposing the report (or any proof-of-concept) publicly before a fix is available.

If that option isn't visible, it means private vulnerability reporting hasn't been enabled for this repository yet — please open a regular issue asking the maintainer to enable it, without including any vulnerability details in that issue.

## Supported versions

Only the latest code on `main` (and, once the standalone CLI package is published to npm, its latest version) receives security fixes. The project is at version 0.x (see [CHANGELOG.md](CHANGELOG.md)); there are no maintained older release lines. Please say which version (`npx --no-install symqsl --version` (standalone package) or `npm run client -- --version` (checkout)) or commit you found the problem in.

## Scope

This project targets the SYMBOL **testnet** by default; mainnet can be chosen explicitly but is experimental (see `docs/requirements/requirements.md` NFR-1). It is an early-stage MVP — see `README.md`'s "Security notice" section (in Japanese: `README.ja.md`'s "セキュリティ上の注意") and `docs/project-management/project-charter.md`'s risk register (`docs/project-management/project-charter.md#6-リスク課題一覧`) for already-known, tracked limitations. Reports about issues already listed there are still welcome, but check first to avoid duplicates.

## Response

There is no formal SLA at this stage (single-maintainer project). Reports will be acknowledged and triaged as soon as reasonably possible.
