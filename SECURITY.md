# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for a suspected security vulnerability (e.g. private-key handling in `client/`, transaction validation in `src/routes/`, or anything that could let one party bypass the mutual-confirmation guarantee QSL cards are supposed to provide).

Instead, use GitHub's private vulnerability reporting feature for this repository: go to the **Security** tab → **Advisories** → **Report a vulnerability**. This reaches the maintainer privately, without exposing the report (or any proof-of-concept) publicly before a fix is available.

If that option isn't visible (you need to be signed in to GitHub), please open a regular issue asking the maintainer for a private way to report, without including any vulnerability details in that issue.

## Supported versions

Only the latest code on `main` (and the latest version of the standalone CLI package on npm) receives security fixes. The project is at version 0.x (see [CHANGELOG.md](CHANGELOG.md)); there are no maintained older release lines. Please say which version (the command you run symqsl with, followed by `--version`, e.g. `npx symqsl@<the version you run> --version` (standalone package) or `npm run client -- --version` (checkout)) or commit you found the problem in.

## Telling a genuine release apart

Every runnable version of the standalone CLI package on npm (from 0.1.0) is published by this repository's
release workflow from a `cli-v<version>` tag, with npm provenance. (The only versions without provenance are the
code-free placeholders `0.0.0` and `0.0.0-stage`, left from reserving the name; they contain no program.) Before the
first run of a version, and especially before typing a mainnet key into it, check it on npmjs.com. Type the addresses
yourself rather than following links on a package page, which anyone can copy word for word, this text included:

1. The package name is exactly `symqsl` (not a lookalike such as `symqs1` or `symqsl-cli`, and not a scoped name).
2. Open `https://www.npmjs.com/package/symqsl/v/<version>` (the page of that exact version; the package's main page
   shows the newest one). Its **Provenance** section must show a source commit in the repository
   `github.com/LightSpeed-J/symqsl` exactly (watch for lookalike owners) and the build file
   `.github/workflows/release-cli.yml`. A runnable version without a Provenance section, or built anywhere else, is not
   one of ours: do not run it, and please report it.
3. Open `https://github.com/LightSpeed-J/symqsl/tags`: the tag `cli-v<version>` must exist and point to the same commit
   as the Provenance section's source commit, and [CHANGELOG.md](CHANGELOG.md) must have a section for that version. Any
   security fix it mentions should match a published advisory (Security tab → Advisories). The advisory is published right
   after the version, so it may appear shortly later: wait for it before relying on that entry.
   If none has appeared after a day, do not run that version, and please report it.

Provenance shows where and how a version was built, not that the maintainer meant to publish it (nor that the build's
own development dependencies were uncompromised): the project has a single maintainer, and someone who took over that
maintainer's GitHub and npm accounts could publish a version with valid provenance (the npm account alone is enough for
a version without provenance, which step 2 tells apart). So run the exact version you checked
(`symqsl@x.y.z`; never a range such as `@^0.1.0` or a tag such as `@latest`, which resolve to whatever is newest). Only
the latest version receives security fixes (see below): when a release or advisory announces a fix, check the new
version in the same way and switch to it by name.

If the project goes quiet (no commits, releases or answers to reports for months), assume that security fixes have
stopped: stop using the CLI with mainnet keys, and be wary of a new version that appears after a long silence, even with
valid provenance. The maintainer-side risk is recorded as R12 in the risk register of the [project
charter](docs/project-management/project-charter.md#6-リスク課題一覧) (in Japanese).

## Scope

This project targets the SYMBOL **testnet** by default; mainnet can be chosen explicitly but is experimental (see `docs/requirements/requirements.md` NFR-1). It is an early-stage MVP — see `README.md`'s "Security notice" section (in Japanese: `README.ja.md`'s "セキュリティ上の注意") and `docs/project-management/project-charter.md`'s risk register (`docs/project-management/project-charter.md#6-リスク課題一覧`) for already-known, tracked limitations. Reports about issues already listed there are still welcome, but check first to avoid duplicates.

## Response

There is no formal SLA at this stage (single-maintainer project). Reports will be acknowledged and triaged as soon as reasonably possible.
