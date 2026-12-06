---
name: commit-push
description: symqsl's fixed procedure for committing (and, only when the user asked, pushing) a finished change - checks, review records, todo/, commit message, CI. Use when the user asks to commit or to commit and push in this repository.
---

# Commit (and push) a finished change in symqsl

Commit only when the user asked; push only when they asked for a push in this request (a commit request is not a push request). Commit straight to `main`. Run the checks below only on a trusted tree (`main` with your own changes): `npm run verify`, `check:versioning` and the other allow-listed `npm run` scripts run the checked-out tree's code without a prompt, so never run them while a contributor's branch or PR is checked out.

1. **Reviews first.** Classify the change (A–F) with `docs/project-management/quality-assurance.md` §7 and run the reviews that class requires (A: none; B/C/E: one round with the stated scope — a Critical/High still means fix and re-check to a termination condition — E also one `security-critic` round for `ci.yml`/hooks; D/F: the full loop, plus `security-critic` where §7 / security-review.md §7 say; anything on the release path, `.gitignore`/`.dockerignore` and unlisted files are F; `.claude/` agents, skills and settings are D; security-review.md §7's change items need the full security review in every class); each must have reached its termination condition. Record each with `npm run review:log -- <qa|security> "<scope>" <rounds> "<result>" "<Critical/High found→fixed>" "<remaining / escalation>" "<history summary>"`. Findings that would be deferred past publication or an npm release go to the user first.
2. **Documents.** Every versioned document whose content changed needs `npm run doc:bump -- <file> <patch|minor|major> "<summary>"` once in this commit (amend the summary of that uncommitted row if the change grows). A changed Japanese document with an `.en.md` counterpart needs the English file updated in the same commit ("Translated from" + a translation-history row), and vice versa; `README.md` and `README.ja.md` change together too. User-visible CLI changes go into `CHANGELOG.md`.
3. **todo/.** Use `npm run todo -- …` (add / start / hold / resume / note / done / drop; see `scripts/todo.mjs`), never hand-edit rows. A finished task: `npm run todo -- done <id> "<what was done>"`.
4. **Checks.** `npm run verify` (add `-- --cli` when packaging, `scripts/build-cli-package.mjs` or dependencies changed). Read only the FAIL blocks. All must pass.
5. **Stage explicitly** (`git add <paths>`, never `-A` at the root without looking at `git status --short`); nothing from `.env*` (other than `.env.example`), `data/`, `.claude/settings.local.json` or scratch files.
6. **Message.** English, imperative subject ≤ 72 chars ending with the TODO ID in parentheses when there is one; a body saying what changed and why, and that the reviews passed; last line:
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
   Pass it with `git commit -q -F - <<'EOF' … EOF`. The pre-commit hook runs the version check; if it fails, fix what it reports — never `--no-verify`. If it warns that its copy differs from HEAD, ask the user to run `! npm run hooks:install` on `main`.
7. **Push (only if asked).** `git push -q origin main`. GitHub may print "Bypassed rule violations … Required status check" — mention it once. Then wait for CI of the pushed commit:
   `id=$(gh run list -R LightSpeed-J/symqsl --workflow ci.yml --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId -q '.[0].databaseId')` — empty right after the push: wait a few seconds and repeat; never take the latest run of another commit. Then `gh run watch $id -R LightSpeed-J/symqsl --exit-status >/dev/null 2>&1; gh run view $id -R LightSpeed-J/symqsl --json headSha,conclusion`. On failure read only `gh run view $id -R LightSpeed-J/symqsl --log-failed | tail -40`.
8. **Memory.** Update the resume point memory (what was pushed / committed, what is next).
9. **Report** in Japanese, briefly: commits (hash + one line), CI result, anything the user must do or decide.
