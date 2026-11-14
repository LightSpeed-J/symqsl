# External Design (Interface Specification) — English translation

| Item | Value |
|---|---|
| Document type | External design (also serves as the software interface specification) |
| Translated from | [`external-design.md`](external-design.md) version 0.12.0 (2026-11-14) |
| Target system | symqsl |

> This is a translation of the Japanese original [`external-design.md`](external-design.md), which is the source of truth. If the two disagree, the Japanese original wins. Links to other project documents point to Japanese documents. Field names, paths and environment variable names are reproduced exactly as in the API; error-message examples are illustrative.

## 1. General

- Base URL: `http://<host>:<PORT>` (default `PORT=3000`)
- Requests and responses are `application/json`. Request bodies must not be compressed (a JSON request body carrying a `Content-Encoding` other than `identity`, such as `gzip` or `deflate`, is refused with `415`). The body limit is 20 KB (beyond it, `413`).
- Authentication: self-signed requests based on a limited subset of RFC 9421 (see the [project charter decision log](../project-management/project-charter.md#5-意思決定ログ)). See §1.1.
- Date/time format: ISO 8601 (UTC, e.g. `2026-09-12T10:00:00Z`).
- Every response (both the API and the read-only browser page) carries a `Content-Security-Policy` header (a strict policy based on `default-src 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Division of signing responsibility**: this API server never receives private keys. Building and signing the SYMBOL transactions (hash lock, aggregate bonded, cosignature) is done by the bundled CLI client (`client/`) in the user's local environment. The API server only relays and orchestrates: it provides network parameters (fees, mosaic id, etc.), announces already-signed transactions to the SYMBOL REST Gateway, waits for the hash lock to confirm, and controls the order in which transactions are sent.

### 1.1 Authentication

Requests to `POST /qsl`, `POST /qsl/:hash/approve` and `POST /callsigns/claims` carry the headers below, signed by the client with its own SYMBOL account key (the same key used to sign QSL transactions; keys are not separated). The server's `AUTH_MODE` environment variable (default `observation`) selects the rollout phase (see [architecture §7.2](../architecture/architecture.md#72-認証方式)): with `observation` (the default) the verification result is only logged, and requests without the headers still pass. With `required`, missing or invalid headers are rejected with 401. `GET /qsl/:hash`, `GET /network/params`, `GET /callsigns/:callsign` and the other GET routes never require authentication, in any phase.

**Request headers**

| Header | Description |
|---|---|
| `Content-Digest` | Per RFC 9530. SHA-256 digest of the request body (`sha-256=:<base64>:` form) |
| `Signature-Input` | Per RFC 9421. Lists the covered components (`@method`, `@path`, `content-digest`) and carries `created` (signing time, UNIX seconds), `nonce` (unique value against replay), `keyid` (the signer's SYMBOL public key, 64 hex digits) and `alg="ed25519"` |
| `Signature` | Per RFC 9421. Ed25519 signature (base64) over the canonical string built from the components above |

**Request example**

```http
POST /qsl HTTP/1.1
Content-Digest: sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:
Signature-Input: sig1=("@method" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2...";keyid="a1b2... (64 hex digits)";alg="ed25519"
Signature: sig1=:<base64 signature>:
```

**Server-side verification**

1. `created` is within the allowed window (default ±60 seconds, `AUTH_REPLAY_WINDOW_SECONDS`).
2. The `Content-Digest` header value matches the SHA-256 of the body actually received.
3. The signature over the canonical string built from the covered components verifies against the public key given by `keyid`.
4. The `keyid` + `nonce` pair has not been used before (replay protection). The pair is recorded as used only after the signature has verified (after step 3). Recording it earlier would let a third party who can observe `(keyid, nonce)` on the wire burn that nonce first with a forged signature, making the legitimate request fail as an apparent replay (pointed out and fixed in a `security-critic` review).

If verification fails, the server returns `401` (see §4). The response never says why (bad signature, expired, duplicate nonce, etc.); the message is always the same.

**Scope of the subset**: for now the parser accepts only the fixed format above that symqsl's own CLI client produces, not the full RFC 9421 specification (Structured Field Values, RFC 8941). Replacing it with a general RFC 9421 library is future work ([TODO-025](../../todo/TODO.md)).

**Account registry endpoints**: optional account-registration endpoints for rate limiting and quotas are defined in §3.6 and §3.7.

## 2. Data definition: QslCardData

The QSL card record itself. It is the input the CLI client embeds in a transaction's message, and it is included in the `GET /qsl/:hash` response (it is not part of the `POST /qsl` request body; see §3.3).

| Field | Type | Required | Description |
|---|---|---|---|
| `fromCallsign` | string | yes | Callsign of the issuing (own) station |
| `toCallsign` | string | yes | Callsign of the contacted station |
| `qsoDateTimeUtc` | string (ISO 8601) | yes | Date/time of the QSO (UTC) |
| `band` | string | yes | Band (e.g. `"7MHz"`) |
| `mode` | string | yes | Mode (e.g. `"CW"`, `"SSB"`, `"FT8"`) |
| `rstSent` | string | yes | Report sent to the contacted station (e.g. `"599"`) |
| `rstReceived` | string | yes | Report received from the contacted station (e.g. `"599"`) |
| `gridLocator` | string | no | Maidenhead grid locator of the issuing station |
| `comment` | string | no | Free-form comment |
| `frequencyMhz` | string | no | Exact operating frequency (MHz, e.g. `"14.195"`). For cases needing more precision than `band` (DXpeditions etc.) |
| `dxccEntity` | string | no | DXCC entity of the issuing station (ADIF's `MY_DXCC` value as-is, not the contacted station's `DXCC`). Not derived from the callsign (ambiguous for special-event stations, deleted entities, disputed areas, etc.) |
| `cqZone` | string | no | CQ zone of the issuing station (ADIF's `MY_CQ_ZONE` value as-is, not the contacted station's `CQZ`) |
| `ituZone` | string | no | ITU zone of the issuing station (ADIF's `MY_ITU_ZONE` value as-is, not the contacted station's `ITUZ`) |

**Constraints for an approvable QSL card**: only a QSL card that meets all of the conditions below can pass the pre-approval check in §3.4. A card that does not is refused by every conforming client, and its hash lock is forfeited when it expires. For this reason, symqsl's bundled CLI client checks the same conditions in `create` before signing, and exits without sending anything if they are not met.

- It contains no fields other than those in the table above.
- Every field is a string (the string `"14.195"`, not the number `14.195`).
- Every field except `comment` uses printable ASCII only (0x20–0x7E); full-width `ＣＷ` or kanji are not allowed. `comment` may contain Japanese and other text.

## 3. Endpoints

| Method | Path | Summary |
|---|---|---|
| GET | `/health` | Health check |
| GET | `/network/params` | Network parameters a client needs to build transactions |
| POST | `/qsl` | Create a QSL card (announce signed transactions) |
| POST | `/qsl/:hash/approve` | Approve a QSL card (announce a signed cosignature) |
| GET | `/qsl/:hash` | Look up a QSL card |
| GET | `/qsl/:hash/pending` | Fetch what is needed to check a pending QSL card before approving it (§3.8) |
| GET | `/qsl/pending` | List pending QSL cards involving the given address (the CLI's `pending` shows only those addressed to you; §3.9) |
| POST | `/accounts` | Issue an account-registration challenge |
| POST | `/accounts/:challengeId/confirm` | Activate an account by signing the challenge |
| POST | `/callsigns/claims` | Claim a callsign (unverified; §3.10) |
| GET | `/callsigns/:callsign` | List the self-claims for a callsign (unverified; §3.11) |
| GET | `/` (and `/app.js`, `/display.js`, `/style.css`) | Read-only browser page (not part of the API; disabled with `WEB_UI_ENABLED=false`; TODO-031) |

### 3.1 GET /health

For liveness monitoring. Always returns `200 OK`.

```json
{ "status": "ok" }
```

### 3.2 GET /network/params — network parameters

Called by the CLI client before it builds and signs the hash lock and aggregate bonded transactions locally. Read-only; needs no authentication and no private key.

**Response (200 OK)**

| Field | Type | Description |
|---|---|---|
| `currencyMosaicId` | string (decimal) | The network's currency mosaic id |
| `feeMultiplier` | string (decimal) | The currently recommended fee multiplier |
| `hashLockAmountXym` | number | Hash lock amount (XYM) this server expects. The `HASH_LOCK_AMOUNT_XYM` setting |
| `hashLockDurationBlocks` | string (decimal) | Hash lock duration (blocks) this server expects. The `HASH_LOCK_DURATION_BLOCKS` setting |
| `maxApprovalWindowHours` | number | The longest approval window that may be set (hours): the node's `/network/properties` `plugins.aggregate.maxBondedTransactionLifetime` minus 1 hour |
| `blockGenerationTargetSeconds` | number | The network's target block time (seconds): the node's `/network/properties` `chain.blockGenerationTargetTime` |
| `maxMessageSize` | number | The maximum transfer message length (bytes): the node's `/network/properties` `plugins.transfer.maxMessageSize` (Symbol's default 1024 if absent) |
| `network` | `"testnet"` \| `"mainnet"` | The network the node belongs to: the node's `/network/properties` `network.identifier` (`public` is treated as `mainnet`, `public-test` as `testnet`) |

```json
{
  "currencyMosaicId": "8268645399043017678",
  "feeMultiplier": "100",
  "hashLockAmountXym": 10,
  "hashLockDurationBlocks": "5760",
  "maxApprovalWindowHours": 47,
  "blockGenerationTargetSeconds": 30,
  "maxMessageSize": 1024,
  "network": "testnet"
}
```

The CLI client does not trust this response unconditionally (to guard against a compromised server or a connection to a fake one; risk R8, TODO-016). In any of the following cases, `create` exits with an error without sending the transactions to the server.

- A field does not match the type/format in the table above (negative numbers, exponent notation, XYM amounts with 7 or more decimal places, etc.).
- `hashLockAmountXym` exceeds the upper limit (default 10 XYM, changeable with `--max-hash-lock-xym`).
- `hashLockDurationBlocks` exceeds the upper limit (default 5760 blocks, changeable with `--max-hash-lock-duration-blocks`), or is below the lower limit (default 1440 blocks ≈ 12 hours, changeable with `--min-hash-lock-duration-blocks`). The lower limit exists because a hash lock that is too short expires before the contacted station can approve, and the whole locked XYM is forfeited.
- The fee computed from `feeMultiplier` (hash lock plus aggregate) exceeds the upper limit (default 1 XYM, changeable with `--max-fee-xym`).
- `network` does not match the network the user chose (`--network` or the `SYMQSL_NETWORK` environment variable; default `testnet`). A server without `network` is older and is treated as `testnet`. Because mainnet uses XYM with real value, the network is never inferred from the server's response; only the user's explicit choice decides it. `approve`, `pending` and `resubmit` check this too.
- The encoded message of the QSL card data exceeds the smaller of `maxMessageSize` and 1024 (`maxMessageSize` is used only to tighten the limit). An over-limit message is rejected by the node after the hash lock confirms, and the locked XYM is forfeited (TODO-037).

These checks only prevent fees, the hash lock amount, or its duration from being set too high or too low. They cannot prevent a malicious server from never announcing the aggregate after the hash lock confirms. In that case the hash lock expires and the locked XYM is forfeited (at most the hash lock amount limit per `create`).

**Approval deadline**: how long the contacted station has to approve (the approval deadline) is set by the aggregate's deadline. The CLI client sets the aggregate's deadline to the shorter of `maxApprovalWindowHours` and "the hash lock duration (blocks × `blockGenerationTargetSeconds`) minus 1 hour", counted from creation. It does not trust these server-supplied values, however, and uses them only to shorten the deadline (it treats the upper limit as at most 47 hours and the block time as at most 30 seconds). With standard testnet settings (`maxBondedTransactionLifetime = 48h`, 30-second target block time), this gives 47 hours for the default 5760-block hash lock and 11 hours for the 1440-block minimum. If the resulting approval window would be under 2 hours, `create` refuses to create the card. A card not approved by its deadline expires, and the XYM locked by its hash lock is forfeited. The CLI client shows the approval deadline (`approvalDeadlineUtc`) in `create`'s output.

### 3.3 POST /qsl — create a QSL card

After the issuing station's CLI client builds and signs the hash lock and aggregate bonded transactions locally using the values from `GET /network/params`, it sends the signed payloads to this endpoint. The server announces the hash lock, waits for it to confirm, and then announces the aggregate bonded transaction, so a response takes from a few seconds to tens of seconds (default timeout 60 seconds).

The authentication headers of §1.1 are mandatory in the `AUTH_MODE=required` phase (optional in the default `observation` phase).

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `signedHashLockPayload` | object | yes | The hash lock transaction built and signed by the client (`{"payload": "<hex>"}` form) |
| `signedAggregatePayload` | object | yes | The QSL aggregate bonded transaction built and signed by the client (same form) |
| `aggregateTransactionHash` | string (hex) | yes | Transaction hash of `signedAggregatePayload` (computed by the client when building it) |
| `hashLockTransactionHash` | string (hex) | yes | Transaction hash of `signedHashLockPayload` (computed by the client when building it) |

The QSL card's contents ([QslCardData](#2-data-definition-qslcarddata)) are not in this request body: they are already embedded in the message of the transfer transaction inside `signedAggregatePayload`.

**Request example**

```json
{
  "signedHashLockPayload": { "payload": "<hex bytes of the signed transaction>" },
  "signedAggregatePayload": { "payload": "<hex bytes of the signed transaction>" },
  "aggregateTransactionHash": "8F3A...E1",
  "hashLockTransactionHash": "1B2C...9D"
}
```

**Server-side pre-validation**

Before announcing the hash lock, the server checks all 15 items below (risk R7, TODO-015, TODO-037). If any fails, it returns `400` without announcing any transaction. The minimum fee multiplier used by items 9 and 13 is fetched from the Symbol REST Gateway's `/network/fees/transaction` on every request, and the network time used by items 10–12 is fetched from `/node/time` on every request. The hash lock's status is also checked with `/transactionStatus` on every request, to tell whether this is a resubmission (see below). So even a request rejected with `400` causes three read queries to the node (improving their order is tracked in [TODO-035](../../todo/TODO.md)).

1. Each `payload` is structurally a valid hex-encoded Symbol transaction (the leading `size` field matches the actual length, etc.). For the aggregate, the Merkle root computed from its embedded transactions matches the signed `transactionsHash`, the reserved fields and padding are zero, and no cosignatures are attached yet (nothing follows the embedded transactions). The embedded transactions are not directly covered by the aggregate's hash and signature, so without this match, contents swapped in after signing could pass items 13–15.
2. `signedHashLockPayload` is a hash lock transaction and `signedAggregatePayload` is an aggregate bonded transaction.
3. `hashLockTransactionHash` and `aggregateTransactionHash` match the hashes computed from the respective payloads (case-insensitive).
4. Both payloads' signatures are valid under the connected network's generation hash seed.
5. The hash the hash lock locks against equals `aggregateTransactionHash`.
6. Both payloads have the same signer.
7. Only when the §1.1 request signature has been verified: the payloads' signer equals the request signature's `keyid`.
8. The hash lock locks the network currency mosaic, with the amount and duration given by `hashLockAmountXym` and `hashLockDurationBlocks` from §3.2 (the amount and duration are not compared when the hash lock has already confirmed, i.e. on resubmission: a confirmed lock cannot change, and the comparison must not block resubmission via a server with different settings).
9. The hash lock's fee is at least its size times the network's current minimum fee multiplier (`minFeeMultiplier` from the Symbol REST Gateway's `/network/fees/transaction`). This keeps out under-fee hash locks that would hold a confirmation-wait slot without ever confirming (not checked when the hash lock has already confirmed, i.e. on resubmission).
10. The hash lock's deadline is after the node's current network time (`GET /node/time`) and within the network's maximum lifetime for ordinary transactions (`chain.maxTransactionLifetime`). This item is not checked when the hash lock has already confirmed (a resubmission; see below).
11. The aggregate's deadline is at least 1 hour after the node's current network time and within the network's maximum lifetime for aggregate bonded transactions (`plugins.aggregate.maxBondedTransactionLifetime`).
12. The aggregate's deadline is at least 10 minutes before the hash lock's duration (the blocks written in the hash lock itself × target block time `chain.blockGenerationTargetTime`) runs out. The server's margin is deliberately smaller than the client's (1 hour, §3.2): if they were equal, a client clock running even slightly fast would always be rejected. Block-time variance is absorbed by the client's 1-hour margin.
13. The aggregate's fee is at least "its size plus one cosignature from the contacted station (104 bytes), which is attached later" multiplied by the network's current minimum fee multiplier. The node judges an aggregate's fee by its size including cosignatures (TODO-033). The CLI client also includes one cosignature when it computes the fee.
14. The aggregate has the shape of a QSL card (the shape a conforming client rebuilds in §3.4): the network byte of the aggregate itself and of the embedded transactions, and the network of the recipient addresses, match the node's network (`network` in §3.2); there are exactly two embedded transactions, both version-1 transfers that send no mosaics; the first (the QSL data) is signed by the aggregate's signer (the issuing station) and addressed to the address of the second one's signer (the contacted station); the second (the acknowledgement) carries no message, is signed by a contacted station different from the issuing station, and is addressed to the issuing station's address. A card addressed to the issuing station itself would confirm on the issuer's signature alone and never be a two-party QSL card (it gets `409` from the lookup in §3.5), so it is rejected.
15. The QSL data's message is at least 1 byte and at most the network limit (the node's `/network/properties` `plugins.transfer.maxMessageSize`; 1024 if absent).

Items 13–15 exist to prevent, before anything is announced, the case where the node rejects the aggregate after the hash lock has confirmed and the locked XYM is forfeited (TODO-037).

The network settings used by items 10–12 are fetched from the node's `/network/properties` and cached for 1 hour. If they cannot be fetched, `POST /qsl` fails rather than guessing them. Items 11 and 12 exist to prevent, before anything is announced, the case where the node rejects the aggregate after the hash lock has confirmed and the locked XYM is forfeited. Item 10 avoids wasting a slot and time waiting for a hash lock that will never confirm. A user whose device clock is far off also gets `400` from these checks.

After pre-validation passes, the server limits the number of `POST /qsl` requests waiting for their hash lock to confirm, by the two limits below. If either is reached, it returns `503` with a `Retry-After: 30` header instead of queueing.

- Server-wide limit (`MAX_CONCURRENT_QSL_CREATIONS`, default 10).
- Per-signer limit (the payloads' signer; `MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`, default 2). This prevents a single account from occupying every slot and locking other users out.

In addition, if a request with the same `hashLockTransactionHash` is re-sent while one is still being processed, the server returns `409` instead of waiting for confirmation twice.

**Relaying, and protecting the locked XYM**: if the response to the hash lock announce is a timeout, a `429`, a `5xx` or a dropped connection, the server assumes the hash lock may have reached the node and keeps waiting for it to confirm. While waiting, a `404`, timeout, `429`, `5xx` or dropped connection from the status query is also treated as "not confirmed yet" until the wait's deadline (60 seconds) (TODO-034, TODO-038). After the hash lock confirms, a transient failure of the aggregate announce (timeout, `429`, `5xx` or dropped connection) is retried, up to 3 attempts in all. Every failure after the hash lock announce was accepted (or may have reached the node, after a timeout, `429`, `5xx` or dropped connection) is returned as `502`, whatever the node answered (a `4xx` could make the client believe nothing was announced). If the node refuses the hash lock announce itself with any other `4xx`, nothing was locked and that response is passed through as is. If the node reports the hash lock failed while the server waits, the server checks its status once more and, if it has confirmed after all, goes on to announce the aggregate (in case a re-announce from another server coincided with the confirmation). The message says when resubmitting can complete the card (the hash lock's confirmation could not be seen, or the aggregate announce ended in transient failures) and when it is unlikely to (the node reports the hash lock failed, in which case nothing was locked if it never confirmed; or the node or a proxy in front of it refused the aggregate, in which case resubmitting through another server may still succeed). In every case the client keeps its saved file.

**Resubmission (TODO-036)**: if the aggregate could not be relayed after the hash lock confirmed, the client can send the same signed payloads to this endpoint again. The server checks with `/transactionStatus` that the hash lock has already confirmed, and if so accepts the request regardless of the hash lock's deadline (default 2 hours; item 10). In that case the server neither re-announces the hash lock nor waits for it, and goes straight to announcing the aggregate (re-announcing an expired hash lock could make the node record a failed status for a hash that actually confirmed). Item 11 is still checked on resubmission, so a resubmission is possible only until 1 hour before the approval deadline. The CLI client saves the signed payloads to a file before sending them (never overwriting an existing file) and deletes it only on success. On any failure, whatever the response, it keeps the file, and its `resubmit` command can resend it (also to a different server).

**Residual risk**: an attacker with five accounts with distinct signers can occupy all server-wide slots (at default settings) with two per account. Each account needs enough balance for the node to accept its hash lock (the hash lock amount plus fees). If the hash lock confirms, the fee is paid and the hash lock amount stays locked until the aggregate confirms. On the other hand, a hash lock that satisfies item 9 but does not confirm within 60 seconds (for example under network congestion) can hold a slot for up to 60 seconds without paying any fee. How often this can happen has not been measured on testnet.

**Response (202 Accepted)**

| Field | Type | Description |
|---|---|---|
| `aggregateTransactionHash` | string | Hash of the QSL card itself (the aggregate bonded transaction). The ID used from then on for approval and lookup |
| `hashLockTransactionHash` | string | Hash of the hash lock transaction (for reference) |

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "hashLockTransactionHash": "1B2C...9D"
}
```

### 3.4 POST /qsl/:hash/approve — approve a QSL card

The contacted station's CLI client builds and signs a detached cosignature over `hash` (`aggregateTransactionHash`) locally and sends it to this endpoint.

A cosignature means consent to **every** transaction embedded in the aggregate. **This endpoint relays the cosignature without checking what it approves, so checking the approval target is the approving client's responsibility. A client conforming to symqsl MUST perform the checks below before building a cosignature.** symqsl's bundled CLI client, before building the cosignature, fetches the approval target with §3.8's `GET /qsl/:hash/pending` and checks it locally (risk R9, TODO-032). From the fetched values and its own public key, the CLI client rebuilds the aggregate in the only shape a QSL card may have: two embedded transfers, the QSL data transfer from the issuing station to the approver, and a zero-value acknowledgement from the approver to the issuing station. Only if the rebuilt aggregate's hash equals `hash` and the issuing station's signature is valid does it show the QSO, ask the user to confirm, and cosign. If the hash does not match (another transaction is embedded, the card is not addressed to the approver, the fetched values were tampered with, etc.), it exits without signing or sending anything. This check trusts neither the symqsl server nor the Symbol node, because the hash is computed locally.

The exact shape of the rebuilt aggregate is as follows (the reference implementation is `createQslAggregate` in `client/transactionBuilder.ts`).

- Type: `aggregate_bonded_transaction_v3`. Network: testnet. Signer: §3.8's `signerPublicKey` (the issuing station). `maxFee`, `deadline` and `signature` are §3.8's values.
- Embedded transactions (exactly these two, in this order):
  1. `transfer_transaction_v1`. Signer: the issuing station. Recipient: the approver's own address. Message: exactly the bytes of §3.8's `message`. No mosaics.
  2. `transfer_transaction_v1`. Signer: the approver. Recipient: the issuing station's address. No mosaics, no message.
- `transactionsHash` is the Merkle root of the two transactions above.

Even after the hash check passes, the CLI client decodes the message strictly and refuses to approve in any of the following cases, so that what is shown never differs from what is actually signed.

- It is not valid UTF-8, or contains a BOM.
- A required QSL card field (§2) is missing, a field is not a string, or there is a field not in §2.
- A field other than `comment` contains characters outside printable ASCII (0x20–0x7E) (to keep out look-alike characters, zero-width characters, and control characters that reorder the display).
- Re-encoding the decoded content does not reproduce the original message bytes exactly (duplicate keys, extra whitespace, etc.). "Encoding" here means a leading `0x00` byte followed by the UTF-8 of ECMAScript `JSON.stringify` applied to the parsed value (value argument only). Keys stay in parse order, `/` is not escaped, non-ASCII characters are written literally rather than escaped, `"` and `\` become `\"` and `\\`, control characters use the lowercase-hex `\u00XX` form (or the short form, such as `\n`, where one exists), and unpaired surrogates use the lowercase-hex `\udXXX` form (the behaviour of `JSON.stringify` since ES2019). Only §2's field names reach this step, so ECMAScript's rule of ordering integer-like keys first does not apply. A conforming client implemented in another language must match these rules byte for byte (one that does not will refuse genuine cards).

When displaying, characters in the Unicode general categories Cc (control), Cf (format), Zl (line separator) and Zp (paragraph separator) are shown escaped (in practice only `comment` can contain them). The client also shows the issuing account (address and public key) and states that `fromCallsign` is the issuer's own claim, not something symqsl has verified ([TODO-023](../../todo/TODO.md)).

The authentication headers of §1.1 are mandatory in the `AUTH_MODE=required` phase (optional in the default `observation` phase).

**Path parameters**

| Parameter | Description |
|---|---|
| `hash` | Aggregate transaction hash to approve (64 hex digits) |

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `cosignature` | object | yes | Detached cosignature built and signed by the client, in `{version, signerPublicKey, signature, parentHash}` form. `parentHash` must equal the `hash` path parameter |

**Response (202 Accepted)**

```json
{ "aggregateTransactionHash": "8F3A...E1", "state": "cosignature_submitted" }
```

`cosignature_submitted` only means the cosignature was announced to the network; it does not guarantee confirmation (completed approval). Check confirmation with `GET /qsl/:hash`.

### 3.5 GET /qsl/:hash — look up a QSL card

**Path parameters**

| Parameter | Description |
|---|---|
| `hash` | Aggregate transaction hash to look up |

**Response (200 OK)**

| Field | Type | Description |
|---|---|---|
| `aggregateTransactionHash` | string | The transaction hash looked up |
| `state` | `"awaiting_approval"` \| `"approved"` \| `"rejected_or_expired"` | The card's state |
| `confirmedAtHeight` | string | Block height at confirmation (only when `state` is `approved`) |
| `data` | [QslCardData](#2-data-definition-qslcarddata) | The card's contents (only when `state` is `approved`) |
| `issuerPublicKey` | string | Public key of the account that signed (issued) the QSL card (64 hex digits, uppercase; only when `state` is `approved`) |
| `approverPublicKey` | string | Public key of the account that cosigned (approved) the QSL card (64 hex digits, uppercase; only when `state` is `approved`) |

**When `approved` is returned**: the transaction must be confirmed, and the confirmed transaction must have the same structure as the QSL card a conforming client rebuilds in §3.4. That is: (1) it is an aggregate bonded transaction; (2) it has exactly two embedded transactions, both transfer transactions that send no mosaics; (3) the one with a message (the QSL data) is signed by the aggregate's signer (the issuing account) and addressed to the address of the other one's signer (the approving account); and (4) the one without a message (the acknowledgement) is signed by an approving account different from the issuing account and addressed to the issuing account's address. The two are told apart by role, not position. Because the approving account is a signer of an embedded transaction in a confirmed aggregate, SYMBOL consensus guarantees that it cosigned. A confirmed transaction that does not meet these conditions gets `409`, so that a transaction confirmed by a single account is never reported as "approved" (security-review finding on TODO-031). `data` is decoded leniently: content that does not meet the approval-time constraints of §2 (printable ASCII and so on) is still returned as it is on-chain. However, if the message cannot be read as JSON, or does not have the QslCardData type (every required field a string; optional fields a string or omitted), it is treated as not a QSL card and gets `409`.

`data.fromCallsign` and `data.toCallsign` are the issuer's own claim; this API does not verify them. What the chain attests is that the two accounts `issuerPublicKey` and `approverPublicKey` signed `data`.

**Response example (awaiting approval)**

```json
{ "aggregateTransactionHash": "8F3A...E1", "state": "awaiting_approval" }
```

**Response example (approved)**

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "state": "approved",
  "confirmedAtHeight": "1234567",
  "issuerPublicKey": "3B6A...DA29",
  "approverPublicKey": "9A49...6B24",
  "data": {
    "fromCallsign": "JA1ZZZ",
    "toCallsign": "JA2YYY",
    "qsoDateTimeUtc": "2026-09-12T10:00:00Z",
    "band": "7MHz",
    "mode": "CW",
    "rstSent": "599",
    "rstReceived": "599"
  }
}
```

### 3.6 POST /accounts — issue an account-registration challenge

The first step for a user who needs a higher rate-limit/quota allowance than the default (`free` tier) to register their SYMBOL public key as an account. Issues a challenge for proof of possession.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `publicKey` | string (hex) | yes | Public key of the SYMBOL account to register (64 hex digits) |

**Response (201 Created)**

| Field | Type | Description |
|---|---|---|
| `challengeId` | string (hex) | Challenge ID used in §3.7 |
| `nonce` | string (hex) | The value to sign in §3.7 |
| `expiresAt` | string (ISO 8601) | When the challenge expires (5 minutes after issue) |

```json
// Request
{ "publicKey": "a1b2... (64 hex digits)" }
// Response 201
{
  "challengeId": "9f3c... (32 hex digits)",
  "nonce": "7d21... (64 hex digits)",
  "expiresAt": "2026-09-17T12:05:00Z"
}
```

If the same public key is already registered as an active account, the server returns `409` (see §4).

### 3.7 POST /accounts/:challengeId/confirm — activate an account

Submits a signature over the `nonce` issued in §3.6 to complete proof of possession and activate the account. What is signed is the UTF-8 bytes of the returned `nonce` string (the hex string itself), not the bytes obtained by decoding it.

**Path parameters**

| Parameter | Description |
|---|---|
| `challengeId` | The value from the §3.6 response |

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `signature` | string (hex) | yes | Ed25519 signature over `nonce` |

**Response (200 OK)**

| Field | Type | Description |
|---|---|---|
| `publicKey` | string (hex) | The registered public key |
| `tier` | string | The tier granted (always `"free"` right after registration) |
| `status` | `"active"` | The account's state |

```json
{ "publicKey": "a1b2... (64 hex digits)", "tier": "free", "status": "active" }
```

If the challenge does not exist or has already been used, the server returns `404`; if it has expired, `410`; if the signature does not match `nonce`, `400` (see §4). Re-confirming an already-activated public key with a correct signature returns the same response idempotently (re-confirming with a wrong signature is an invalid access to a used challenge and returns `404`).

**Unregistered public keys**: registration is optional. Unregistered public keys can call `POST /qsl` and the other endpoints under the default `free`-tier rate limit (see §1.1).

**Out of scope**: no self-service API is provided for revoking an account or rotating keys. Because no administrator authentication scheme has been designed, operators edit the SQLite file directly. Billing aggregation (per-period usage counts) will be added once billing requirements are settled ([TODO-027](../../todo/TODO.md)).

### 3.8 GET /qsl/:hash/pending — check information for a pending QSL card

Called by the contacted station's CLI client before it cosigns with `approve` (§3.4, risk R9, TODO-032). A pending transaction is already public in the Symbol node's partial-transaction pool, so no authentication is required (same as `GET /qsl/:hash`). So that clients need not deal with the Symbol node directly, the symqsl server extracts just the needed fields from the node's `GET /transactions/partial/{hash}` and returns them.

The server checks only that there are two embedded transactions, exactly one of which carries a message (otherwise `409`). Whether it is safe to approve is decided locally by the client as described in §3.4, so the client need not trust the values in this response.

**Path parameters**

| Parameter | Description |
|---|---|
| `hash` | Aggregate transaction hash to approve (64 hex digits) |

**Response (200 OK)**

| Field | Type | Description |
|---|---|---|
| `aggregateTransactionHash` | string (hex) | The transaction hash (uppercase) |
| `signerPublicKey` | string (hex) | Public key of the aggregate's signer, the issuing station (uppercase) |
| `signature` | string (hex) | The issuing station's signature on the aggregate (uppercase) |
| `maxFee` | string (decimal) | The aggregate's maximum fee (micro-XYM) |
| `deadline` | string (decimal) | The aggregate's deadline (network time) |
| `message` | string (hex) | Bytes of the message of the transfer carrying the QSL data (uppercase; as on-chain, including the leading `00`) |

```json
{
  "aggregateTransactionHash": "8F3A...E1",
  "signerPublicKey": "3B6A...27",
  "signature": "9C1D...0F",
  "maxFee": "48000",
  "deadline": "123456789000",
  "message": "007B2266726F6D43616C6C7369676E223A...7D"
}
```

**Errors**: `404` if it does not exist as a pending transaction; `409` if it is not shaped like a QSL card.

### 3.9 GET /qsl/pending — list pending QSL cards addressed to you

Called by the `pending` command of the contacted station's CLI client (TODO-040). Examines the pending transactions involving the given address in the Symbol node's partial-transaction pool, newest first, 20 per page and at most 3 pages (60 entries), and returns those shaped like a QSL card in the same form as §3.8. This often lets the contacted station find cards addressed to it without receiving the hash from the issuer by another channel.

This list is **best-effort**. The node's address filter also matches cards the address itself issued, and transactions third parties created addressed to it; these use up the 60 slots too. `truncated` is set to `true` when more entries may exist beyond the 60 examined, and when fetching an individual card failed (a timeout etc., so it cannot be ruled out that the card was addressed to you). The reliable method remains receiving the hash from the issuer and running `approve <hash>`.

No authentication is required (the partial-transaction pool is public anyway). Because one call queries the Symbol node up to 63 times (cards are fetched 5 at a time in parallel), load is bounded in three ways:

- A per-client-IP rate limit (`RATE_LIMIT_FREE_PER_MINUTE`, a budget separate from other endpoints). When running behind a reverse proxy, all users share a single budget unless `TRUST_PROXY` is set ([technical guide §2.3](../technical-guide/technical-guide.md#23-設定項目)).
- A server-wide limit on calls per minute (`PENDING_LIST_PER_MINUTE`, default 20), so that node load stays bounded even when callers use many source IPs. This budget is shared by all users and can currently be used up from a single source (requests with a malformed `address`, and requests turned away with `503` by the concurrency limit, also consume it). While it is exhausted, other users get `429`. Improvement is tracked in [TODO-043](../../todo/TODO.md).
- A limit on concurrent calls (4 server-wide, 1 per client IP). Beyond it, the server returns `503` with `Retry-After: 10`.

Entries not shaped like a QSL card, and entries that left the pool between listing and fetching, are skipped silently. Entries that failed to fetch for any other reason are skipped without failing the whole list, and `truncated` is set to `true`.

The client need not trust what is returned. For each card, the CLI client performs the same checks as §3.4's `approve` (rebuilt-hash comparison and strict message decoding) and shows as approvable only those that pass. Those that fail are reported as not approvable. Cards issued by the user's own account are not shown. When `truncated` is `true`, it warns that the list may be incomplete.

**Query parameters**

| Parameter | Description |
|---|---|
| `address` | Your own Symbol address (39 characters; case-insensitive, `-` separators are ignored) |

**Response (200 OK)**

```json
{ "cards": [ { "aggregateTransactionHash": "8F3A...E1", "signerPublicKey": "3B6A...27", "signature": "9C1D...0F", "maxFee": "48000", "deadline": "123456789000", "message": "007B...7D" } ], "truncated": false }
```

Each element of `cards` has the same fields as the §3.8 response. If there are none, `cards` is an empty array.

**Errors**: `400` if `address` is malformed, `429` if a rate limit is exceeded, `503` if the concurrent-call limit is reached.

### 3.10 POST /callsigns/claims — Claim a callsign (unverified)

Called by the CLI client's `claim` command (stage 1 of TODO-049; [design study](../architecture/design-study-log-matching-and-directory.md) §3.3, requirements FR-7). Receives, already signed, the transaction with which a station writes its own callsign on its own SYMBOL account (a self-claim), and announces it to the Symbol node. No hash lock is needed; the only cost is the fee.

**A self-claim is not verified.** Anyone can claim any callsign, so a self-claim does not show that the station operates that callsign. Third-party attestations (design study §3.4–3.5) come in a later stage.

Subject to the authentication in §1.1. Before announcing, the server checks all of the following and refuses anything else with `400` (so it cannot be used to relay arbitrary transactions):

1. It is a version-3 aggregate complete whose network byte is the connected network's, with a valid signature and no cosignatures.
2. It embeds exactly one version-1 account metadata transaction, signed by the aggregate signer and targeting the signer's own address.
3. The value strictly decodes as a self-claim (`0x00` followed by the UTF-8 JSON `{"type":"symqsl-callsign-v1","network":"<testnet|mainnet>","callsign":"<callsign>"}`, exactly in this form including key order and whitespace; `network` is the connected network and `callsign` is in canonical form — ASCII uppercase letters and digits only, with both, 3–16 characters).
4. The metadata key equals symbol-sdk v3's `metadataGenerateKey("symqsl/callsign/v1:" + callsign)` (algorithm in design study §3.3; e.g. `JA1ABC` → `803DE5775991287D`).
5. It is a new entry (the value size delta equals the value length).
6. The fee covers the network minimum for its size; the deadline is after the node's time and within `maxTransactionLifetime`.
7. If the request signature was verified, its signer is the aggregate signer.

Checks 1–5 and 7 use only network values read once after startup (the generation hash seed and the network), with no Symbol node request. Before that, the per-source-IP rate limit (`CALLSIGN_CLAIMS_PER_IP_PER_MINUTE`, default 3) is checked. A valid claim costs nothing to make with a throwaway key, so a per-signing-key limit alone would let one source use up the server-wide budget; the per-IP limit therefore has to stay well below the server-wide one (exhaustion from many sources is not prevented). Only a submission that passes checks 1–5 and 7 spends the server-wide limit on claims accepted per minute (`CALLSIGN_CLAIMS_PER_MINUTE`, default 30); after that, the server fetches the minimum fee multiplier and the node's time for check 6. This way a malformed claim can neither load the node nor use up the server-wide budget.

If the same account already holds a value under that key, the node refuses it (the CLI checks for its own claim via §3.11 before sending).

**Request body**

```json
{ "signedClaimPayload": { "payload": "<signed transaction, hex>" } }
```

**Response (202 Accepted)**

```json
{ "transactionHash": "8F3A...E1", "signerPublicKey": "3B6A...27", "callsign": "JA1ABC", "state": "announced" }
```

`announced` only means it was announced. Once confirmed, it appears in the list of §3.11.

**Errors**: `400` if the checks fail, `401` if authentication fails under `AUTH_MODE=required`, `429` if a rate limit (including the server-wide limit on claims) is exceeded.

### 3.11 GET /callsigns/:callsign — List the self-claims for a callsign

Called by the CLI client's `lookup` command and by `create --to-callsign` (stage 1 of TODO-049). Reads one page (100 entries) of the node's account metadata under the self-claim key of `:callsign` (canonical form; lowercase letters are accepted; `/` designators are not — the CLI reduces the callsign to its base first) and returns the entries that meet all of the following:

- Source and target are the same account (a self-claim).
- The value strictly decodes as a self-claim of §3.10 for this callsign and the connected network.
- The account's public key can be fetched from the node and derives the address.

The list is **best-effort** and its content is **unverified**. At most 10 entries are returned; `truncated` is `true` when all 100 entries were read, when there were more than 10, or when fetching a public key failed (for a reason other than the account being unknown). The CLI client re-derives each address from the public key and decodes the value itself. Every entry is only that station's own claim.

**The server chooses what the list contains.** The CLI checks each entry's form, but not whether the claim is actually on the chain. A malicious server can therefore leave claims out of the list, or make up claims that do not exist (for example, with the server operator's own public key). On mainnet, check the public key directly with the station before using it.

No authentication is required (account metadata is public anyway). One call costs up to 11 Symbol node requests, so there is a per-source-IP rate limit (`RATE_LIMIT_FREE_PER_MINUTE`, a budget separate from other endpoints) and a server-wide limit on calls per minute (`CALLSIGN_LOOKUP_PER_MINUTE`, default 60). The server-wide limit is spent only after the callsign's format has been checked.

**Response (200 OK)**

```json
{
  "callsign": "JA1ABC",
  "scopedMetadataKey": "803DE5775991287D",
  "claims": [ { "address": "98AD8BAA...(48 hex digits)", "publicKey": "D04AB232...(64 hex digits)", "value": "007B22...7D" } ],
  "truncated": false
}
```

`address` is the 24-byte address in hex, `value` the self-claim value in hex. With no matches, `claims` is an empty array.

**How the CLI uses it (`create --to-callsign`)**: only when there is exactly one claim and the list is not truncated does its public key become a candidate. It is shown as "unverified" and used only if the user agrees interactively or passes `--accept-unverified`. With two or more claims, or a truncated list, nothing is chosen automatically. The CLI records, per callsign, the public key the user accepted (trust on first use), and only after the card was sent successfully. When a callsign resolves to a different key from the one accepted before, the CLI does not use it, even with `--accept-unverified`; it asks the user to check with the station and pass the key with `--recipient-public-key` (a changed key is exactly what a malicious server would show). On mainnet, `--accept-unverified` only re-uses a key accepted before; a key used for the first time always needs an interactive yes (without a terminal the CLI refuses: first use is the moment nothing else protects the user, and a wrong key forfeits a hash lock of real XYM per card). When `--to-callsign` is combined with `--recipient-public-key` and that key is among the claims, it is recorded after a successful send (the way to accept a legitimately changed key again). The record is a separate file per network: by default `$XDG_CONFIG_HOME/symqsl/known-callsigns-<network>.json` (`~/.config/symqsl/` when unset), or, when `SYMQSL_KNOWN_CALLSIGNS_FILE` is set, its value with `.<network>` appended.

**Errors**: `400` if the callsign is malformed, `429` if a rate limit is exceeded.

## 4. Error responses

On error, every endpoint returns JSON in the following form.

```json
{ "error": "message describing the error" }
```

| HTTP status | Example conditions |
|---|---|
| 400 | Malformed request (a hash is not 64 hex digits, `signedHashLockPayload`/`signedAggregatePayload` is not of the form `{payload: string}`, `cosignature` is malformed, `cosignature.parentHash` does not match `:hash`, `POST /qsl`'s signed payloads fail §3.3's pre-validation (12 items), `GET /qsl/pending`'s `address` is malformed, a `POST /callsigns/claims` self-claim fails §3.10's checks, `GET /callsigns/:callsign`'s callsign is malformed, in `POST /accounts/:challengeId/confirm` the signature does not match `nonce`, etc.). Detected by symqsl's own validation |
| 4xx (from `SYMBOL REST`) | After passing symqsl's validation, the Symbol REST Gateway judged the signature or contents invalid (e.g. the signature does not match the data, the fee is insufficient) |
| 404 | The given transaction hash does not exist (for `GET /qsl/:hash/pending`: it does not exist as a pending transaction, including when already approved or expired). Or, in `POST /accounts/:challengeId/confirm`, the challenge does not exist or has already been used (§3.7) |
| 401 | In the `AUTH_MODE=required` phase, the §1.1 authentication headers are missing or invalid, or the request was judged a replay (expired or duplicate nonce). Does not occur in the default `observation` phase |
| 409 | In `POST /accounts`, the public key is already registered as an active account (§3.6). Or, in `POST /qsl`, a request with the same `hashLockTransactionHash` is being processed (§3.3). Or, in `GET /qsl/:hash/pending`, the pending transaction is not shaped like a QSL card (two embedded transactions, exactly one with a message) (§3.8). Or, in `GET /qsl/:hash`, the confirmed transaction is not shaped like a QSL card (§3.5) |
| 410 | In `POST /accounts/:challengeId/confirm`, the challenge has expired (§3.7) |
| 413 | The request body exceeds the limit (20 KB) |
| 415 | The JSON request body is compressed (it carries a `Content-Encoding` other than `identity`; see §1), or its charset is not UTF-8 |
| 429 | A rate limit was exceeded (`RATE_LIMIT_FREE_PER_MINUTE`, default 30 requests per 60 seconds; `GET /qsl/pending` has its own per-client-IP budget plus the server-wide `PENDING_LIST_PER_MINUTE`; `GET /callsigns/:callsign` has its own per-client-IP budget plus the server-wide `CALLSIGN_LOOKUP_PER_MINUTE`; `POST /callsigns/claims` has the per-client-IP `CALLSIGN_CLAIMS_PER_IP_PER_MINUTE` plus the server-wide `CALLSIGN_CLAIMS_PER_MINUTE`) |
| 502 | Failure to connect to the Symbol REST Gateway, a timeout, or another unexpected error. In `POST /qsl`, also returned when relaying fails after the hash lock announce. The message is one of the following and says whether resubmitting can help (§3.3): the hash lock's confirmation could not be seen (resubmit once it confirms); the aggregate announce ended in transient failures (resubmit); the node reports the hash lock failed (nothing was locked if it never confirmed); the node or a proxy in front of it refused the aggregate (resubmitting through this server is unlikely to help, another server may succeed) |
| 503 | In `GET /qsl/pending`, the concurrent-call limit (4 server-wide, 1 per client IP) is reached (`Retry-After: 10`, §3.9). Or, in `POST /qsl`, the number of requests waiting for their hash lock to confirm has reached the server-wide limit (`MAX_CONCURRENT_QSL_CREATIONS`, default 10) or the per-signer limit (`MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER`, default 2); a `Retry-After: 30` header is included (§3.3) |

## 5. Processing sequence

### 5.1 Create → approve → reference

All transactions are built and signed in each station's own CLI client (`client/`); private keys are never sent to the symqsl API.

```mermaid
sequenceDiagram
    participant SenderCli as Issuing station's CLI
    participant API as symqsl API
    participant Node as Symbol REST Gateway
    participant RecipientCli as Contacted station's CLI

    SenderCli->>API: GET /network/params
    API-->>SenderCli: 200 { currencyMosaicId, feeMultiplier, hashLockAmountXym, hashLockDurationBlocks, ... }
    Note over SenderCli: Build and sign the hash lock<br/>and aggregate bonded locally

    SenderCli->>API: POST /qsl (signedHashLockPayload, signedAggregatePayload, ...)
    API->>Node: PUT /transactions (hash lock)
    API->>Node: GET /transactionStatus/{hash} (until confirmed)
    API->>Node: PUT /transactions/partial (aggregate bonded)
    API-->>SenderCli: 202 { aggregateTransactionHash, hashLockTransactionHash }

    RecipientCli->>API: GET /qsl/{hash}/pending
    API->>Node: GET /transactions/partial/{hash}
    API-->>RecipientCli: 200 { signerPublicKey, signature, maxFee, deadline, message }
    Note over RecipientCli: Rebuild in the QSL card shape and compare hashes,<br/>show the QSO and get the user's confirmation,<br/>then build and sign the detached cosignature locally
    RecipientCli->>API: POST /qsl/{hash}/approve (cosignature)
    API->>Node: PUT /transactions/cosignature
    API-->>RecipientCli: 202 { state: cosignature_submitted }

    Note over Node: Confirms automatically once all cosignatures arrive

    SenderCli->>API: GET /qsl/{hash}
    API->>Node: GET /transactionStatus/{hash}
    API->>Node: GET /transactions/confirmed/{hash}
    API-->>SenderCli: 200 { state: approved, data }
```

## 6. Translation history

| Date | Translated from | Notes |
|---|---|---|
| 2026-10-09 | `external-design.md` 0.9.1 | First English translation (TODO-042). The Japanese change history (§6 of the original) is not translated |
| 2026-10-10 | `external-design.md` 0.9.2 | Followed 0.9.2 (sequence diagram `...`); preamble wording on what is reproduced verbatim corrected |
| 2026-10-10 | `external-design.md` 0.9.3 | Followed 0.9.3 (read-only browser page in the endpoint list) |
| 2026-10-10 | `external-design.md` 0.10.0 | Followed 0.10.0 (§3.5 shape check, `409` and the two public-key fields; §4 409; security headers in §1; `/` row moved to the end of the endpoint list) |
| 2026-10-10 | `external-design.md` 0.10.1 | Followed 0.10.1 (§3.5: `409` when the message is not readable QslCardData; endpoint-list summary of `GET /qsl/pending`) |
| 2026-10-25 | `external-design.md` 0.10.2 | Followed 0.10.2 (no compressed request bodies, `415`, including the non-UTF-8 charset case and the `identity` exception; 20 KB body limit, `413`) |
| 2026-10-25 | `external-design.md` 0.11.0 | Followed 0.11.0 (`maxMessageSize`/`network` in §3.2 with the client's network and message-length checks; pre-validation extended to 15 items; relay retries, `502` and resubmission; transient-error handling; §4 `502`) |
| 2026-10-25 | `external-design.md` 0.11.1 | Followed 0.11.1 (Merkle-root and related checks in item 1, one cosignature in item 13's fee, network/version checks in item 14, `429` as transient, every post-announce failure as `502`, the CLI always keeping its saved file on failure) |
| 2026-10-25 | `external-design.md` 0.11.2 | Followed 0.11.2 (no re-announce or wait for an already-confirmed lock on resubmission; relay failure messages) |
| 2026-10-25 | `external-design.md` 0.11.3 | Followed 0.11.3 (`429` on the hash lock announce, scope of the `502` wrapping, the four relay failure messages in §4) |
| 2026-10-25 | `external-design.md` 0.11.4 | Followed 0.11.4 (items 8 and 9 skipped for a confirmed lock, item 12 uses the lock's own duration, status re-check after a reported lock failure, `502` sentence restructured) |
| 2026-11-14 | `external-design.md` 0.12.0 | Followed 0.12.0 (§3.10 `POST /callsigns/claims` and §3.11 `GET /callsigns/:callsign` for the callsign directory's first stage, TODO-049; §1.1, the endpoint list in §3 and §4 updated to match) |
