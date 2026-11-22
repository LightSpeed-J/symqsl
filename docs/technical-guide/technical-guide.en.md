# Technical Guide — English translation

| Item | Value |
|---|---|
| Document type | Document for engineers (installation and operation guide) |
| Translated from | [`technical-guide.md`](technical-guide.md) version 0.22.1 (2026-11-22) |
| Target system | symqsl |

> This is a translation of the Japanese original [`technical-guide.md`](technical-guide.md), which is the source of truth. If the two disagree, the Japanese original wins. Links point to the English version of a document where one exists (the [README](../../README.md), the [API spec](../external-design/external-design.en.md), the [user guide](../user-guide/user-guide.en.md)); other links point to Japanese documents. Commands, environment variables, options and messages are reproduced exactly as the software uses them.

This document is for engineers who install, deploy and operate symqsl. Assuming an understanding of the system's structure and external specification, it covers preparation, deployment and day-to-day operation. For the system's structure in detail see the [architecture document](../architecture/architecture.md) (Japanese); for the API see the [API spec](../external-design/external-design.en.md).

## 1. Preparation

### 1.1 Requirements

- Node.js 22.13 or later (so that `node:sqlite`, used by the server's account registry, works without a flag; `engines` in `package.json`; tested on v26)
- Or, to run with Docker instead of installing Node.js directly, a Docker runtime

### 1.2 Preparing SYMBOL testnet accounts

Creating and approving QSL cards needs a SYMBOL private/public key pair for each station: the issuing station and the contacted station.

- If you don't have one, create a testnet account with a Symbol wallet (Symbol Desktop Wallet, etc.).
- The issuing station's account needs test XYM for the hash lock (10 XYM by default, plus fees). Test XYM is available from the [testnet faucet](https://testnet.symbol.tools).
- Creating and approving QSL cards is signed locally, without sending the private key to this API server, so users need to be able to run the bundled CLI client (`client/`; run with `npm run client -- ...`, needs Node.js) on their own machine. See the [README](../../README.md) for details. On a machine where private keys are typed in, we recommend installing the standalone CLI package (§2.4): it contains only the CLI and its runtime dependencies at pinned versions, and no development tools. If you use the CLI from a clone of the repository, installing with `npm ci --ignore-scripts` avoids running the install scripts of the development tools (checked on Node.js 22 and 26).

## 2. Deployment

### 2.1 Running locally (Node.js)

```bash
npm install
cp .env.example .env
npm run build
npm start
```

During development, use `npm run dev` (hot reload).

By default the server accepts connections only from the same machine (`HOST=127.0.0.1`; §2.3). `npm test` does not read your local `.env` (so that local settings such as `AUTH_MODE=required` don't change test results; TODO-056). Environment variables you `export` in the shell do affect the tests. At startup the server prints the address and port it listens on, and the `AUTH_MODE`.

### 2.2 Running in a container (Docker)

```bash
docker build -t symqsl .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env \
  symqsl
```

Building and running were checked on 2026-09-13 with the command of that time (`-p 3000:3000`; Docker 29.7.2). `-p 127.0.0.1:3000:3000` accepts connections only from the host machine itself (ports Docker publishes often bypass the host's firewall rules, so use `-p 3000:3000` only when other machines should use the server). The image sets `HOST=0.0.0.0` inside the container, but a `HOST` passed with `--env-file` or `-e` overrides it. If `.env` sets `HOST` (even to `127.0.0.1`), the container can no longer be reached from outside, so don't set `HOST` in `.env` (it is commented out in `.env.example`). On 2026-11-22, the image after adding `HOST` (TODO-061) was built and run with a `-p 127.0.0.1:<port>:3000` mapping, confirming that it can be reached from the host, and that passing `-e HOST=127.0.0.1` makes it unreachable from the host (Docker 29.9.1).

The image installs dependencies (in both the build and runtime stages) with `npm ci --ignore-scripts`, and the runtime stage runs not as `root` but as the base image's ordinary user `node` (uid 1000) (2026-11-15, a finding of the pre-publication security review; checked the same day by actually building and running it; [architecture document §4.2](../architecture/architecture.md)). So if you bind-mount a host directory onto `/app/data`, where the account registry's SQLite file lives, make that directory writable by uid 1000 (a named volume inherits the owner of the image's `/app/data`, `node`).

For design decisions specific to containers and cloud environments, see [architecture document chapter 4](../architecture/architecture.md).

### 2.3 Settings

| Environment variable | Description | Default |
|---|---|---|
| `SYMBOL_NODE_URL` | The Symbol REST Gateway node to connect to. To run on mainnet, give a mainnet node (the network is determined from the node's `/network/properties` `network.identifier`, and passed to the user's CLI as `network` in `GET /network/params`; the CLI signs nothing unless it matches the network the user chose with `--network`). Mainnet uses XYM with real value, and is experimental until symqsl has been proven on mainnet (TODO-050) | `https://sym-test-01.opening-line.jp:3001` (testnet) |
| `PORT` | The port the API server listens on. Startup fails unless it is an integer from 1 to 65535 | `3000` |
| `HOST` | The address the API server listens on. By default it accepts connections only from the same machine (so that a station running a server locally to approve a card doesn't let others on the same network use it as a relay; TODO-061). To let other machines use it, set `0.0.0.0` (or a specific address). The Docker image sets `0.0.0.0` inside the container (whether it can be reached from outside is decided by `docker run -p`; §2.2). A `HOST` in an `.env` passed with `--env-file` overrides the image's setting, so with Docker don't put it in `.env` | `127.0.0.1` (`0.0.0.0` in the Docker image) |
| `PUBLIC_AUTHORITY` | The host and port users connect to this server with (e.g. `symqsl.example.org`, `symqsl.example.org:8443`). Signed requests must be signed for this value (so they can't be reused against another symqsl server; TODO-029). When unset, the request's `Host` header is used. The sender of a request can set `Host` freely, so when unset this does not stop a captured signed request from being reused against another symqsl server with a forged `Host` (it only stops accidental reuse). **Always set it on a server exposed to the internet** (it is required with `AUTH_MODE=required`, and the server won't start without it; to compare against `Host`, say so explicitly with `from-host`; write internationalized domain names in punycode; the server won't start if a scheme or path is included). Also set it behind a reverse proxy that rewrites `Host` (if it doesn't match, every signed request gets `401` with `AUTH_MODE=required`) | (unset) |
| `HASH_LOCK_AMOUNT_XYM` | The amount of XYM locked by the hash lock. Startup fails unless it is a positive number with at most 6 decimal places (TODO-035 (2)) | `10` |
| `HASH_LOCK_DURATION_BLOCKS` | The hash lock's duration (in blocks). The contacted station's approval deadline is 1 hour shorter than this (at most 47 hours), so shortening it also shortens the approval deadline ([user guide](../user-guide/user-guide.en.md) §6). The CLI client by default refuses values outside 1440–5760 blocks, so setting a value outside that range prints a warning at startup. Startup fails unless it is a positive integer | `5760` |
| `AUTH_MODE` | The stage of server–client authentication ([API spec §1.1](../external-design/external-design.en.md)). `observation` (only logs the verification result and also allows unsigned requests) or `required` (signatures are mandatory). **Switch to `required` before exposing the server to the internet** (see §5) | `observation` |
| `AUTH_REPLAY_WINDOW_SECONDS` | The allowed clock skew (seconds) for a request signature's `created` timestamp. Also the basis of the nonce cache's TTL. Startup fails unless it is a positive integer | `60` |
| `ACCOUNT_REGISTRY_DB_PATH` | The path of the account registry's SQLite file. Its parent directory is created automatically. To persist it with Docker, mount a volume on `/app/data` (see [architecture document §4.2](../architecture/architecture.md)) | `./data/accounts.sqlite` |
| `AUTH_CHALLENGE_EXPIRY_SECONDS` | How long (seconds) a registration challenge issued by `POST /accounts` is valid. Startup fails unless it is a positive integer | `300` |
| `RATE_LIMIT_FREE_PER_MINUTE` | The per-minute request limit of the `free` tier. For signed requests (shared by `POST /qsl`, `POST /qsl/:hash/approve`, `POST /callsigns/claims`, `POST /callsigns/attestations` and `POST /callsigns/revocations`) it applies per public key when the signature was verified, otherwise per source IP. The same value is used for the per-source-IP limits of the `POST /accounts` routes and of `GET /callsigns/:callsign` (each its own budget). Startup fails unless it is a positive integer | `30` |
| `SIGNED_REQUESTS_PER_IP_PER_MINUTE` | The per-source-IP per-minute limit for signed requests (`POST /qsl`, `POST /qsl/:hash/approve`, `POST /callsigns/claims`, `POST /callsigns/attestations`, `POST /callsigns/revocations`). Checked in addition to `RATE_LIMIT_FREE_PER_MINUTE` (new signing keys cost nothing to make, so a per-public-key limit alone can't hold back one source). It is spent before the signature is verified, so with `AUTH_MODE=required` a request that gets `401` also spends it. Beyond it, `429`. Startup fails unless it is a positive integer | `10` |
| `QSL_CREATIONS_PER_MINUTE` | The server-wide per-minute limit on `POST /qsl` submissions accepted. Spent only by requests that pass the pre-checks that need only cached values (each costs 3 reads from the Symbol node plus the relay). Beyond it, `429`. Startup fails unless it is a positive integer | `30` |
| `QSL_APPROVALS_PER_MINUTE` | The server-wide per-minute limit on `POST /qsl/:hash/approve` requests accepted. Spent only by requests whose cosignature signature verifies (each costs one announce). Beyond it, `429`. Startup fails unless it is a positive integer | `60` |
| `READS_PER_IP_PER_MINUTE` | The per-source-IP per-minute limit for `GET /network/params`, `GET /qsl/:hash`, `GET /qsl/:hash/pending`, `GET /transactions/:hash/status` and `GET /balances/:address` (one budget shared by the five; each call costs about one Symbol node query; the CLI's `claim` uses one balance read plus up to 8 status queries per run, `create` one balance read). Beyond it, `429`. Startup fails unless it is a positive integer | `60` |
| `READS_PER_MINUTE` | The server-wide per-minute limit for the five reads above (one budget shared by the five, so that the load on the Symbol node stays bounded even across many sources). Checked after the per-source-IP limit, and, except for `GET /network/params`, spent only when the hash or address is well-formed. Half is first-come, the rest a reserve for sources with few requests (see the note below). Setting the first-come half close to `READS_PER_IP_PER_MINUTE` lets a few sources use it up. Beyond it, `429`. Startup fails unless it is a positive integer | `600` |
| `MAX_CONCURRENT_QSL_CREATIONS` | The server-wide limit on `POST /qsl` requests that may wait for the hash lock to confirm at the same time (each normally about 60 seconds, up to about 90 when the Symbol node responds slowly; [internal design §6.2](../internal-design/internal-design.md)). Requests beyond it get `503` ([API spec §3.3](../external-design/external-design.en.md)). Startup fails unless it is a positive integer | `10` |
| `MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER` | Of the above, how many the same signer may use at once. Requests beyond it get `503`. Startup fails unless it is a positive integer | `2` |
| `MAX_CONCURRENT_QSL_CREATIONS_PER_IP` | Of the above, how many the same source IP may use at once (so one source can't occupy the whole budget by switching signers). Requests beyond it get `503`. Startup fails unless it is a positive integer | `2` |
| `TRUST_PROXY` | Express's `trust proxy` setting when running behind a reverse proxy (the number of proxy hops, e.g. `1`, or the proxy's address). Leave it unset when the server is exposed directly. Behind a proxy without it, all users share the per-source-IP rate limits and concurrency budgets (all signed requests, `POST /qsl` concurrency, reads such as `GET /network/params` and `GET /qsl/:hash`, `GET /qsl/pending`, `POST /accounts`, etc.). Setting more hops than there really are lets users forge `X-Forwarded-For` and bypass all these per-source-IP limits. When you set it, make the app's port reachable only from the proxy (if requests can reach it without passing the proxy, `X-Forwarded-For` can be forged the same way). When a source address is not an IP address (e.g. a forged `X-Forwarded-For` value was used), the server logs the warning `[rate-limit] client address "…" is not an IP address; check TRUST_PROXY` once (`src/auth/clientKey.ts`) | (unset) |
| `PENDING_LIST_PER_MINUTE` | The server-wide per-minute limit on `GET /qsl/pending` calls (each makes up to 63 Symbol node queries). Spent only by calls whose `address` is well-formed and that got a concurrency slot. Beyond it, `429`. Startup fails unless it is a positive integer | `20` |
| `PENDING_LIST_PER_IP_PER_MINUTE` | The per-source-IP per-minute limit on `GET /qsl/pending` calls (checked before the server-wide limit). Unless it is well below `PENDING_LIST_PER_MINUTE`, one source can use up the whole budget. Beyond it, `429`. Startup fails unless it is a positive integer | `5` |
| `CALLSIGN_LOOKUP_PER_MINUTE` | The server-wide per-minute limit on `GET /callsigns/:callsign` calls (the list of self-claims of a callsign, TODO-049; each makes up to 11 Symbol node queries). Beyond it, `429`. Startup fails unless it is a positive integer. `GET /callsigns/attestations` (up to 12 queries per call, TODO-023) shares this budget | `60` |
| `CALLSIGN_CLAIMS_PER_MINUTE` | The server-wide per-minute limit on `POST /callsigns/claims` submissions accepted (callsign self-claims, TODO-049). Spent only by claims that pass the shape check (each costs 2 Symbol node queries and one announce). Beyond it, `429`. Startup fails unless it is a positive integer. `POST /callsigns/attestations` and `POST /callsigns/revocations` (third-party attestations and revocations, TODO-023) share this budget | `30` |
| `CALLSIGN_CLAIMS_PER_IP_PER_MINUTE` | The per-source-IP per-minute limit on `POST /callsigns/claims` submissions accepted (checked before the server-wide limit). A valid claim costs nothing to make with a throwaway key, so unless this is well below `CALLSIGN_CLAIMS_PER_MINUTE`, one source can use up the whole budget. Beyond it, `429`. Startup fails unless it is a positive integer | `3` |
| `WEB_UI_ENABLED` | Whether to serve the read-only web page (`web/`, TODO-031) at `/`. `false` serves only the API. Startup fails for any value other than `true` or `false` (case-insensitive). When exposing beyond localhost, see the TLS note in §5 | `true` |

The "per source IP" limits in the table count per address for IPv4, and per the upper 64 bits of the address (the /64 prefix) for IPv6 (an IPv4-mapped address is treated as that IPv4 address however it is written, e.g. `::ffff:a.b.c.d`, `0:0:0:0:0:ffff:1.2.3.4`, `::ffff:0102:0304`; `src/auth/clientKey.ts`). With IPv6 a user is often given a whole /64, and per-address limits could be multiplied just by switching addresses. So users within the same /64 (the same organization's or household's network, etc.) share one budget.

**Fair sharing of the server-wide limits, and the remaining risk (TODO-062)**: the server-wide per-minute limits (`READS_PER_MINUTE`, `QSL_CREATIONS_PER_MINUTE`, `QSL_APPROVALS_PER_MINUTE`, `PENDING_LIST_PER_MINUTE`, `CALLSIGN_LOOKUP_PER_MINUTE`, `CALLSIGN_CLAIMS_PER_MINUTE`) are shared fairly (2026-11-22, TODO-062). Half of each limit (the odd one goes to the first-come side) is used first-come, and the rest is a reserve that only "units" with fewer than 2 requests so far in that minute can use (a unit is an IPv4 address or an IPv6 /48; every /64 within a /48 is the same unit). So even if a few sources use up the first-come part, a unit that had not been making requests still gets up to 2 requests per minute for that limit. While the first-come part is used up, however, one unit (users sharing one IPv4 address behind CGNAT, or IPv6 users of a provider that hands out /56s or /64s from the same /48, such as mobile networks, count together as one unit) is limited to 2 requests per minute per limit. A command that uses the same limit 3 or more times, such as `get` (4 reads for a card awaiting approval) or `approve` right after `pending`, may get `429`; wait about a minute and retry. Remaining risk: using up the reserve as well needs separate units (IPv4 addresses or IPv6 /48s) numbering half the reserve. With the defaults that is about 150 for `READS_PER_MINUTE` (600), 15 for `QSL_APPROVALS_PER_MINUTE` (60) and `CALLSIGN_LOOKUP_PER_MINUTE` (60), 8 for `QSL_CREATIONS_PER_MINUTE` (30) and `CALLSIGN_CLAIMS_PER_MINUTE` (30), and 5 for `PENDING_LIST_PER_MINUTE` (20) (besides the few sources that use up the first-come half). Counts reset every minute, so the same set of units can be used again every minute. An attacker with Tor exit nodes (about a thousand), many addresses from cheap proxies, or a large IPv6 prefix such as a /32 can still hurt availability (the `429` comes before any hash lock is announced, so no funds are lost; the user accepted this risk on 2026-11-22). This fair sharing assumes `req.ip` is right (`TRUST_PROXY` matches the real number of proxy hops, and the app's port can't be reached without passing the proxy). With a wrong setting, forging `X-Forwarded-For` defeats the sharing, and lets one claim other people's addresses and use up their reserve. Setting a limit to 3 or less leaves a reserve of 1 or less, which is almost first-come again (a warning is printed at startup). Even then, an approving station can approve through another server, or a server it runs locally itself (they reach the same chain).

If the node given in `SYMBOL_NODE_URL` can't be reached, switch to another public testnet node (they can be found on [Symbol's node list](https://testnet.symbol.tools) and elsewhere).

### 2.4 Building and publishing the standalone CLI package (TODO-047)

The CLI client can be distributed separately from the server, as the npm package `symqsl` (`packaging/cli/package.json`). It contains `client/` and the six `src/` files it uses (`src/qsl/{message,types}.ts`, `src/http/{signatureBase,contentDigest}.ts`, `src/directory/{callsign,attestation}.ts`) compiled to JavaScript, plus its full set of runtime dependencies. It contains no development tools.

```bash
npm ci
npm run build:cli     # builds dist-cli/package/ and packs it into dist-cli/symqsl-<version>.tgz
```

`build:cli` (`scripts/build-cli-package.mjs`) does the following, and fails if any check fails.

1. Checks that the `symbol-sdk` version pinned in `packaging/cli/package.json` is the version the repository tests.
2. Narrows the repository's `package-lock.json` down to what the CLI needs, writes it as `npm-shrinkwrap.json`, and checks that every version is the one the repository tested and that no package has install scripts.
3. Bundles that dependency set into the package (`bundleDependencies`). Installing it fetches nothing else from the registry, so a later-published or substituted version can never reach a machine where private keys are typed in. npm does not always follow a dependency's `npm-shrinkwrap.json`, so bundling is what pins them.
4. Checks that the files in the package (excluding the bundled dependencies) exactly match a fixed list.

CI installs the built package into an empty project with `--ignore-scripts`, `--offline` and an empty cache (checking that it installs without fetching anything from the registry), and checks that the `symqsl` command starts.

**Publishing steps** (maintainer's work. The version users will use is not published yet. Reserving the name, step 1, was done on 2026-11-14):

1. **Reserving the name** (done on 2026-11-14; [TODO-052](../../todo/TODO.md)): if a third party registers the npm name `symqsl` first, users running `npx symqsl` could run an impostor and have their private keys stolen. Before the repository goes public (TODO-006), publish from the maintainer's npm account, with two-factor authentication enabled, **a placeholder version `0.0.0` containing no code and no `bin`** (only `package.json` and a README saying it is unpublished) to reserve the name. The versions users actually use are never published from a local PC ([TODO-052](../../todo/TODO.md)). Once the name is reserved, require two-factor authentication for publishing with `npm access set mfa=publish symqsl`.
2. **Protection on GitHub**: (a) create the repository environment `npm-release`, set required reviewers, and limit the tags it can run for to `cli-v*`. (b) With a tag ruleset, limit who can create `cli-v*` tags, and forbid updating (moving) and deleting them. (c) **Before approving**, the reviewer checks that the tagged commit is on `main`, and that `.github/workflows/release-cli.yml` and `scripts/build-cli-package.mjs` were not changed in that commit. The `--release` checks (being on `main`, etc.) are there to prevent mistakes; they are not a security boundary (whoever can tag can remove the checks themselves in that commit).
3. **npm trusted publisher**: on npmjs.com, register this repository's `.github/workflows/release-cli.yml` as a trusted publisher, with the environment name `npm-release` (without an environment name, a workflow on another branch with the `environment:` line removed could publish too).
4. **From then on, publish from CI** (after the repository goes public, TODO-006; a private repository can't publish with provenance): raise `version` in `packaging/cli/package.json`, commit it to `main`, then create and push a `cli-v<version>` tag. The workflow has two jobs. The `build` job, holding no publishing credentials, installs dependencies with `--ignore-scripts`, type-checks and builds, checks installation with `--offline` and an empty cache (lint and tests are not run here, since `main`'s CI has already run them, to give development tools fewer chances to run; `--release` fails on a dirty working tree, a tag/version mismatch, or a commit not on `main`), and passes on the tarball and its SHA-512. The `publish` job, after the `npm-release` approval, without installing anything from npm or running any repository script, checks the tarball's SHA-512 and publishes it with provenance. This way, even if a development dependency is hijacked, it can't touch the publishing credentials (the hash from the `build` job is not embedded in a script string; it is received through an environment variable and checked to be 128 hex digits before use). Provenance, however, only guarantees that "this workflow built it from this commit"; it doesn't guarantee that the development tools used for the build (TypeScript, etc.) were not tampered with. The workflow's actions are pinned by commit SHA. No long-lived npm token is kept anywhere.
5. Before publishing a version for users (other than the `0.0.0` placeholder), check that the end-to-end run on the testnet (TODO-002) is done (completed on 2026-11-15).

**About the signatures of bundled dependencies**: the bundled dependencies are protected together by the integrity and provenance of the `symqsl` tarball. Each dependency's own npm registry signature (`npm audit signatures`) can't be checked on the user's machine. Instead, at build time, each dependency's integrity hash (`integrity`) and source (`registry.npmjs.org`) are checked against the repository's `package-lock.json`.

Until it is published, tell users to install the built `.tgz` with `npm install --ignore-scripts <path to .tgz>` and run it with `npx --no-install symqsl` (as the README says). Without `--no-install`, npm fetches the package of the same name from the registry.

## 3. Checking it works

```bash
curl http://localhost:3000/health
# => {"status":"ok"}
curl http://localhost:3000/network/params
# => {"currencyMosaicId":"...","feeMultiplier":"...","hashLockAmountXym":10,"hashLockDurationBlocks":"5760",
#     "maxApprovalWindowHours":47,"blockGenerationTargetSeconds":30,"maxMessageSize":1024,"network":"testnet"}
```

Opening `http://localhost:3000/` in a browser shows the read-only web page (looking up a QSL card, and the list of cards awaiting approval that involve an address). It is not shown when `WEB_UI_ENABLED=false`. The Docker image includes it too.

Creating and approving QSL cards involves signing with a private key, so it is done with the bundled CLI client, not with `curl` or the web page (see the [README](../../README.md)). For the API in detail, see [API spec §3.3](../external-design/external-design.en.md).

## 4. Operation

### 4.1 Logs

There is no structured logging yet; errors go to standard error through `console.error` (the error handler in `src/app.ts`). A container runtime's log collection (CloudWatch Logs, Cloud Logging, etc., depending on the environment) can collect them as they are.

### 4.2 Monitoring

- `GET /health` can be used for liveness monitoring.
- The system depends on reaching the SYMBOL node, so we recommend also monitoring the node given in `SYMBOL_NODE_URL`.

### 4.3 Typical errors and what to do

| What happens | Cause | What to do |
|---|---|---|
| `POST /qsl` returns `502` after about 60 seconds (`"The hash lock was announced but not seen to confirm; once it confirms, resubmit ..."`) | The hash lock did not confirm within 60 seconds, or its confirmation could not be seen (insufficient balance, insufficient fee, node delay or failure, etc.) | Check the sending account's balance and whether the `SYMBOL_NODE_URL` node is in sync. If the hash lock confirms later, the CLI's `resubmit <saved file>` can complete the card |
| `POST /qsl` returns `502` (`"The node reports the hash lock failed (...)"`) | The node judged the hash lock failed (insufficient balance, etc.) | Check the reason in parentheses. If it never confirmed, nothing is locked. Keep the saved file until the approval deadline has passed |
| `POST /qsl` returns `502` (`"... was refused (by the node or a proxy in front of it) ..."`) | After the hash lock confirmed, the node or a proxy in front of it refused the aggregate | Check the proxy's settings and the node's state. A `resubmit` to another symqsl server (`--server`) may succeed |
| `POST /qsl` returns `400` (`"... does not match ..."`, `"... invalid signature for this network"`, etc.) | The signed payload does not pass the server's pre-checks (the 15 items in [API spec §3.3](../external-design/external-design.en.md)). Also happens when the CLI client and the server assume different networks (generation hash seeds) | Check the versions of the CLI client and the server, and whether the server's `SYMBOL_NODE_URL` points to a testnet node |
| `POST /qsl` returns `400` (`"... addressed to its own issuer ..."`, `"... QSL message is N bytes ..."`, `"... signedAggregatePayload fee is below ..."`) | A card addressed to its own issuer, a message over the network's limit, or an aggregate below the minimum fee was refused before any hash lock was posted (items 13–15 in [API spec §3.3](../external-design/external-design.en.md)) | Review the contacted station's public key and the length of `comment` etc., and create it again. The bundled CLI normally refuses these before sending |
| `POST /qsl` returns `502` (`"The hash lock confirmed, but announcing aggregate ... failed; resubmit ..."`) | After the hash lock confirmed, all 3 attempts to announce the aggregate failed (node or proxy failure, etc.) | Remove the cause, then resend the same content with the CLI's `resubmit <saved file>`. No new hash lock is needed. It can be resent until 1 hour before the approval deadline (TODO-036) |
| The CLI exits with `"The server's Symbol node is on ..., but this command is for ..."` | The network of the server's node differs from the network the user chose (`--network`, testnet by default) | Check that you are connecting to the right server. If you mean to use mainnet, add `--network mainnet` |
| `POST /qsl` returns `400` (`"... deadline ... ahead of network time (check the client clock)"`) | The clock of the machine running the CLI client is far off the node's network time | Set the machine's clock (with NTP, etc.), then run `create` again (nothing was announced, so it costs nothing) |
| `GET /qsl/pending` returns `503` | More than 4 list requests at once (1 from the same source) | Wait for the `Retry-After` seconds (10) and retry |
| `POST /qsl` returns `503` | The number of requests waiting for a hash lock to confirm reached `MAX_CONCURRENT_QSL_CREATIONS` (server-wide), `MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER` (per signer) or `MAX_CONCURRENT_QSL_CREATIONS_PER_IP` (per source) | Wait for the `Retry-After` seconds (30) and retry. If it happens often in normal use, raise the limit |
| `POST /qsl` returns `409` (in the CLI, `"This QSL card is already being submitted"`) | The same submission (the same `hashLockTransactionHash`) was resent while it was still being processed | Wait for the first request's result, then check the state with `GET /qsl/:hash` |
| The CLI's `create` exits with `"... above the ... limit"` or `"... below the ... minimum"` | The fee multiplier, hash lock amount or duration the server returned is above the CLI's limit, or the duration is below its minimum. Either the server's `HASH_LOCK_DURATION_BLOCKS` etc. are set outside the default range, or the server was hijacked or you connected to a fake server | Check that the server you connect to (`--server`) is right. Only if it is, and fees are simply higher because the network is congested, change the limit with `--max-fee-xym` etc. |
| The CLI's `create` exits with `"QSL card data would be refused by the contacted station's client: ..."` | The QSL card data does not meet the constraints of an approvable QSL card ([API spec chapter 2](../external-design/external-design.en.md): unknown fields, fields that are not strings, non-ASCII characters outside `comment`) | Fix the field named in the message (e.g. make a number a string, make full-width characters half-width, remove extra fields) |
| The CLI's `approve` exits with `"Refusing to approve ..."` | What would be approved is not exactly a QSL card addressed to your station (another transaction is embedded, it is addressed to another station, the fetched values were tampered with, etc.), or its message does not meet the strict decoding conditions ([API spec §3.4](../external-design/external-design.en.md): invalid UTF-8, missing required fields, unknown fields, non-ASCII characters outside `comment`, not in canonical form, etc.) | Don't approve it. If you received the approval request unexpectedly, check who sent it. Also check the hash for typos |
| `GET /qsl/:hash/pending` returns `404` (shown as a failure of the CLI's `approve`) | The given hash is not awaiting approval (not announced, already approved, expired, or a wrong hash) | Check the state with `GET /qsl/:hash` |
| `GET /qsl/:hash/pending` returns `409` | The transaction awaiting approval does not have the shape of a QSL card | Don't approve it |
| `GET /qsl/:hash` returns `409` | The confirmed transaction does not have the shape of a symqsl QSL card (it was confirmed by one account alone, etc.; [API spec §3.5](../external-design/external-design.en.md)) | Don't treat it as a QSL card |
| `GET /qsl/:hash` returns `404` | No transaction with the given hash exists, it has not been announced yet, or it expired without approval some time ago (the node no longer keeps its state; not yet checked in the field, TODO-057) | Check the hash for typos |
| `400` is returned (`"... must be a 64-character hex string"` etc.) | The hash is malformed, or the signed payload or cosignature is malformed. Detected by symqsl's own pre-checks (`src/routes/validation.ts`) | Check the request's parameter (the CLI client normally sends correct forms, so this mostly happens when calling the API directly) |
| `400` on `approve` (`"cosignature.parentHash must match the :hash path parameter"`) | The hash being approved and the cosignature's target differ | Check that the `aggregateTransactionHash` given to the CLI client is right |
| `POST /qsl/:hash/approve` returns `400` (`"cosignature.signature does not verify ..."`, `"cosignature was not signed by the authenticated request signer"`) | The cosignature is not a valid signature over `parentHash`, or the cosignature's signer differs from the request signature's `keyid` ([API spec §3.4](../external-design/external-design.en.md)) | Doesn't normally happen with the bundled CLI. If calling the API directly, check that the cosignature and the request are signed with the same key |
| `429` (`"Rate limit exceeded"`) is returned | A per-source-IP, per-signer or server-wide rate limit was exceeded ([API spec chapter 4](../external-design/external-design.en.md); the limits in §2.3) | Wait about a minute and retry. If it happens often in normal use, raise the relevant limit. If it happens to all users behind a reverse proxy, check `TRUST_PROXY`. If it persists for `POST /qsl` or `POST /qsl/:hash/approve`, or for the first query of `approve` or `create` (`GET /qsl/:hash/pending`, `GET /network/params`), the server-wide budget may have been used up (the remaining risk in §2.3). An approving station can approve through another server or a server it runs itself |
| The CLI's `create` exits with `"... is not valid UTF-8 (Shift_JIS or another encoding?) ..."` | The `--adif-file` or `--qsl-data` file is not UTF-8 (e.g. ADIF a logging program wrote in Shift_JIS). It is refused so that wrong characters are not signed into a permanent record | Change the logging program's output setting, or convert it to UTF-8 with `iconv -f SHIFT_JIS -t UTF-8` or similar, then run `create` again (nothing was sent, so it costs nothing) |
| The CLI's `get --format adif` shows `"WARNING: ... left out: ADIF (.adi) fields can only hold printable ASCII ..."` | A field of the card (a Japanese comment, control characters, etc.) contains characters other than printable ASCII, or, on a card another client made, a field's value is not a string (a number, array or object). ADIF (.adi) can't hold it, so that field is left out | If needed, check all fields in the JSON of `get` (without `--format adif`) |
| The CLI's `register` exits with `"registration challenge: ... must be ... lowercase hex characters"` | The `challengeId` or `nonce` of the challenge the server returned is not in the defined form (32 or 64 lowercase hex characters). The server may be old or rogue | Nothing was signed. Check that the server you connect to (`--server`) is right |
| An aggregate bonded transaction expires without confirming | The contacted station did not approve (cosign) before the aggregate's deadline (`approvalDeadlineUtc` in `create`'s output; about 47 hours after creation by default) | An expired card can't be approved, and the XYM locked by the hash lock is not returned (the server has no way to rescue it). Send the contacted station the request `create` prints (ID, approval deadline, approval command), and ask them to approve with `approve <ID>` before the deadline (the `pending` list may miss cards). After the deadline, check that the station can approve in time before creating the card again with `create`. For how users should proceed, see the operating rules in [user guide](../user-guide/user-guide.en.md) §6 |
| The CLI's `claim` exits with `"The server reports that the node REFUSED the claim: <code> ..."` | The node refused the claim (`Failure_Core_Insufficient_Balance` means the account does not hold enough XYM for the fee) | This is the server's report, so if in doubt check with `lookup <callsign>`. Remove the cause and run `claim` again. Also check that the address of the signing account (`claim` shows it) is the one you meant |
| The CLI's `claim` exits with `"WARNING: the claim is not confirmed after 2 minutes ..."` | The claim is not confirmed yet (the node is busy, etc.) | Check later with `lookup <callsign>` |
| The CLI's `create` or `claim` stops with `"The account holds ... but ... needs up to ...; nothing was sent"` | The account balance the server reported does not cover the cost (the hash lock and fees for `create`, the fee for `claim`) (TODO-058) | Put XYM into the account and retry. Also check that the address of the signing account is the one you meant |
| The CLI's `claim` exits with `"The server is busy, so the claim's progress cannot be checked now ..."` | The claim was sent, but `GET /transactions/:hash/status`, used to check its confirmation, hit a read limit (`READS_PER_IP_PER_MINUTE` or `READS_PER_MINUTE`) | Check later with `lookup <callsign>`. There is no need to run `claim` again |

## 5. Important security notes

When exposing the server beyond localhost, require TLS (HTTPS) with a reverse proxy or similar, and add an HSTS (`Strict-Transport-Security`) header (symqsl itself speaks only HTTP). If the read-only web page is served over plain HTTP, a third party on the network path can rewrite the page and insert a fake list of cards awaiting approval, or a private key input field (the real page never asks for a private key; see [user guide](../user-guide/user-guide.en.md) §2). Once on HTTPS, also set `TRUST_PROXY` (§2.3).

Private keys are never sent to or held by this API server. The CLI client (`client/`) signs QSL card creations and approvals in the user's local environment, and only the signed transactions are sent to this API server.

Server–client authentication (self-signed requests based on a subset of RFC 9421; see [architecture document §7.2](../architecture/architecture.md)) is implemented, but **with the default `AUTH_MODE=observation`, unsigned requests are let through too** (the verification result is only logged). Before going public, set `AUTH_MODE=required` together with `PUBLIC_AUTHORITY`, the host and port users connect to (the server won't start without it; §2.3, TODO-029). Always switch to `AUTH_MODE=required` before an internet-facing deployment or running on mainnet, which handles real assets. The end-to-end run on the testnet ([TODO](../../todo/TODO.md) TODO-002) was completed on 2026-11-15 with `AUTH_MODE=required`, but the run on mainnet (TODO-050) has not been done yet. Treat an API server not switched to `AUTH_MODE=required` as a **development and testing MVP** that anyone who can reach it over the network can call without signing.

## 6. Translation history

| Date | Translated from | Notes |
|---|---|---|
| 2026-11-22 | `technical-guide.md` 0.22.1 | First English translation (TODO-044). The Japanese change history (§6 of the original) is not translated |
