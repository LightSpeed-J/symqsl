# Requirements Specification — English translation

| Item | Value |
|---|---|
| Document type | Requirements specification (also serves as a functional overview for third parties) |
| Translated from | [`requirements.md`](requirements.md) version 0.15.0 (2026-12-26) |
| Target system | symqsl |

> This is a translation of the Japanese original [`requirements.md`](requirements.md), which is the source of truth. If the two disagree, the Japanese original wins. Links point to the English version of a document where one exists ([external design](../external-design/external-design.en.md)); other links point to Japanese documents.

## 1. System overview

symqsl is a service that uses the SYMBOL blockchain to let amateur radio stations "create", "approve", "store" and "reference" records of their contacts (QSOs), that is, QSL card information.

Because both stations in a contact each sign electronically, the record is stored on the blockchain in a form that cannot be tampered with. With the current QSL cards (FR-1 to FR-4), a record that only one station has created does not become final without the other station's approval (signature). With the log records to be added later (FR-6, not yet implemented), a record stays on the blockchain with one station's signature alone, but does not count as "confirmed" until the other station's acknowledgement is in.

## 2. Terms

| Term | Description |
|---|---|
| QSO | A radio contact itself |
| QSL card | A record proving that a QSO took place. Traditionally exchanged as paper cards |
| Callsign | The identifier that uniquely identifies a radio station |
| SYMBOL | The public blockchain this project uses |
| Aggregate bonded transaction | A SYMBOL transaction format that becomes final only once the signatures (cosignatures) of several parties are in. In this system it represents an "unapproved QSL card" |
| Cosignature (approval) | An additional signature on an aggregate bonded transaction. In this system it corresponds to "approving a QSL card" |
| Hash lock (bond) | A transaction that temporarily locks a fixed amount of XYM, required so that the network keeps an aggregate bonded transaction on chain while it awaits approval |
| Testnet | SYMBOL's test network, whose assets have no real value |
| Record, acknowledgement | In FR-6 (not yet implemented), a contact record each station writes with its own signature alone, and the transaction the other station writes to agree with it |
| Self-claim, attestation, attestor | In FR-7 (implemented), a station's claim of its callsign written to its own account, and an attestation of the correspondence between a callsign and a public key that a third party (the attestor) writes with the station's consent |
| Base callsign | The callsign without affixes such as `/P` or `DL/`. Used for directory claims and attestations and for log matching (the extraction rule is decision D3 of the design study) |
| Key-confirmed, callsign-confirmed | The two levels of confirmation in FR-6. The former means the holders of two keys agreed on the same contact (both callsigns, time, band and mode); the latter means, in addition, that the sender's key at the time the record was confirmed, and the other station's key at the time the acknowledgement was confirmed, were each attested for their callsign by an attestor the user trusts |

## 3. Functional requirements

### 3.1 Creating a QSL card (FR-1)

- The issuing station can create a QSL card by entering information such as its own callsign, the contacted station's callsign, the date and time of the contact, band, mode, and sent/received reports. For cases such as DXpeditions, where the DXCC entity or zone cannot be told from `band` alone or the exact frequency must be recorded, the frequency, DXCC entity, CQ zone and ITU zone can be entered as optional fields (see [external design §2](../external-design/external-design.en.md)).
- At creation, the issuing station signs with its own private key.
- A created QSL card is "awaiting approval" until the contacted station's approval (cosignature) is in.
- Creating a card incurs SYMBOL fees (the network fee, plus a hash lock that serves as a deposit while the card awaits approval).
- The contacted station must be a different account from the issuing station (a QSL card addressed to oneself cannot be created, because the system's premise that two parties' signatures are collected would not hold).
- The content of a QSL card must fit within the message length the network accepts (1024 bytes by default). If it is longer, creation is refused before the hash lock is deposited.
- If a QSL card could not be sent during creation because of a communication failure or similar, it must be possible to complete the creation by resending the same signed content, without wasting the deposited hash lock (up to 1 hour before the approval deadline).

### 3.2 Approving a QSL card (FR-2)

- The contacted station can cosign (approve) a QSL card awaiting approval with its own private key. The period during which a card can be approved runs from creation for as long as the SYMBOL network allows (derived from the network's settings; about 47 hours with standard testnet settings), and the deadline must be shown to the station that created the card.
- The contacted station must be able to list the QSL cards awaiting its approval (so that it can approve without receiving each card's hash from the issuing station). The list is best-effort, and when entries may be missing, the list must say so.
- Before approving, the approving client must show the contacted station the QSO content to be approved and ask for confirmation. Also, if what is to be approved contains a transaction other than a QSL card (for example, one that moves the contacted station's funds), the client must not approve it (a cosignature means agreeing to every transaction contained in the aggregate). This verification is the client's responsibility: the symqsl API server checks that the cosignature's signature is valid, but relays it without verifying what is being approved (the content of the aggregate). The bundled CLI client performs this verification.
- Once all required approvals are in, the QSL card becomes final and is stored on the blockchain.

### 3.3 Storing QSL cards (FR-3)

- Approved QSL cards are stored by the consensus of the SYMBOL blockchain in a form that cannot be tampered with.
- The system itself does not copy the content of QSL cards into a database of its own (the blockchain is the authoritative copy).

### 3.4 Referencing a QSL card (FR-4)

- Anyone can specify a QSL card's transaction hash and get its state (awaiting approval / approved / expired) and, if approved, its content.

### 3.5 ADIF import/export (FR-5)

- As input when creating a QSL card, the CLI client can accept an ADIF (Amateur Data Interchange Format) file in addition to hand-written JSON. The ADIF file must contain exactly one contact record (the current behavior when creating a QSL card; multiple records and confirmation by matching are covered in §3.6 [FR-6, not yet implemented]).
- The CLI client can output the lookup result of an approved QSL card in ADIF format. This is for importing into the station's own logging software. It does not earn credit in official award programs such as LoTW or eQSL (LoTW credit is given only once both stations have uploaded their logs to LoTW and they have been matched). Integration with award programs is a future task ([TODO-041](../../todo/TODO.md)).
- If the record does not contain ADIF's `STATION_CALLSIGN` (the station's own callsign), the user specifies it explicitly.

### 3.6 Recording logs and confirming by matching (FR-6, not yet implemented)

These requirements come from the decision of 2026-11-14 ([decision log of the project charter](../project-management/project-charter.md#5-意思決定ログ), [design study](../architecture/design-study-log-matching-and-directory.md) chapter 4, TODO-048). The detailed design is in [a separate document](../architecture/design-study-log-records.md) (in Japanese); its decisions E1 to E7 (2026-12-26) are reflected here. The current QSL cards (FR-1 to FR-4) remain, and this is added as a method alongside them.

- Each station can record several contact records (ADIF) on the blockchain with its own signature alone. No hash lock is needed, and there is no deadline for the other station's confirmation. The recording station pays the fee of its records, and the confirming station that of its acknowledgements. A late acknowledgement does not lower the level of confirmation; the times at which the record and the acknowledgement were confirmed on the chain are shown (whether to set a deadline is up to those who receive the confirmation, such as award managers; decision of 2026-12-26).
- The other station can match the records against its own log (ADIF) and acknowledge the matching records in one batch, or choose to confirm them one at a time. Records match when both callsigns (base callsigns, without affixes), the band and the mode are the same and the contact times differ by no more than the tolerance (15 minutes by default, changeable by the user, at most 60 minutes); submodes are compared only when both sides have one. The actual time difference is shown for each record. Each entry in the log has at most one valid acknowledgement, except when the same contact is redone (below).
- Only these records can be acknowledged in a batch: those whose sender's key is attested, by an attestor the user trusts, for that record's `fromCallsign`, both when the record was confirmed on the chain and now, and, when the user explicitly asks for it, those whose key matches the one recorded locally. Others are confirmed station by station, showing the address, when the user asks for it (to prevent acknowledging records that impersonate another station, however the record was found). A record whose key differs from the one recorded locally is never acknowledged.
- Matching uses base callsigns; anything whose base callsign cannot be extracted is never matched automatically.
- A record is identified by [the aggregate's hash, position]. Anyone can reference its state (unconfirmed / key-confirmed / callsign-confirmed / revoked / undeterminable), as determined by the client. A record with no acknowledgement remains "unconfirmed" indefinitely.
- Before acknowledging, and before showing a record as "confirmed", the client verifies the signed transactions locally.
- Confirmation is shown at two levels: "key-confirmed" (the holders of two keys agreed on the same contact) and "callsign-confirmed" (in addition, each key was attested, at the time, for its callsign by an attestor the user trusts). An acknowledgement agrees to both callsigns, the time, the band and the mode (submode); the signal reports and optional fields are shown as the sender's own statement. Only callsign-confirmed records are exported to ADIF as received.
- If a key is attested after a record or an acknowledgement was made, the past ones do not become callsign-confirmed automatically. The user can redo the record and the acknowledgement by asking for it.
- When recording, the comment and the grid locator are included only if the user asks for it.
- On mainnet, records, acknowledgements and revocations are signed only after a confirmation at a terminal.
- A mistaken acknowledgement can be revoked (the revocation is final). However, in the first stage, a revocation of an acknowledgement that the server or node hides cannot be detected (see the last item of FR-7).

### 3.7 Callsign-to-public-key directory (FR-7, implemented)

These requirements come from the decision of 2026-11-14 ([design study](../architecture/design-study-log-matching-and-directory.md) chapter 3, TODO-049, TODO-023). As the first stage, self-claims and looking up a public key from a callsign through self-claims (always "unverified") are implemented ([external design §3.10 and §3.11](../external-design/external-design.en.md)). On 2026-11-22, creating, cosigning and revoking third-party attestations, and judging them against the attestors the user trusts, were implemented ([external design §3.14 to §3.16](../external-design/external-design.en.md); showing them in the `log` commands will be done when FR-6 is implemented). Checking them in practice on testnet remains (TODO-023).

- Each station can claim its own callsign on its own SYMBOL account (self-claim). There is no central directory server. Claims and attestations are made for the base callsign.
- Third parties (award operators, clubs, etc.) can, with the station's consent (cosignature), attest the correspondence between a callsign and a public key with an expiry date, and can later revoke it. Which attestors to trust is chosen by whoever verifies.
- The issuing station can create cards and records by specifying the contacted station's callsign instead of its public key. A correspondence backed only by a self-claim, with no attestation, is shown as "unverified" and is not used without the user's explicit consent. If there is not exactly one candidate attested by an attestor the user trusts (when no candidate is attested, if there is not exactly one self-claim), nothing is chosen automatically.
- Before cosigning an attestation someone else has assembled, a station can check with its client that it contains only the attestation (it does not cosign anything that includes, for example, a transfer of funds).
- In the first stage, a revocation of an attestation or of an acknowledgement that the server or node hides cannot be detected (accepted as a residual risk; D2 in the decision log of 2026-11-14).

### 3.8 Operation from generative AI (FR-8, not yet implemented)

A requirement from the decision of 2026-11-25 ([design study](../architecture/design-study-mcp-server.md), TODO-066). Not yet implemented.

- The CLI client has a mode in which it runs as an MCP (Model Context Protocol) server, so that generative AI (an MCP host) can operate it ([external design, chapter 6](../external-design/external-design.en.md)).
- The first stage offers only read operations that need no private key: looking up and verifying a QSL card, listing and verifying the pending cards addressed to your station, the state of the cards you sent, looking up a callsign with the attestation judgment, ADIF export, and information on the server's network. A second stage will add drafting a card from a contact record. The user signs it with the CLI on their own machine.
- Operation from generative AI is limited to testnet.
- The client's own code makes every verification judgment (whether a card can be approved, strict decoding, the network match, the attestation judgment); generative AI only receives the results. The results keep apart what the client verified cryptographically, what the client checked only for consistency of the server's report, what the server reported and what the issuer wrote.
- Generative AI must not be able to choose the private key, the server or the network. The mode must not start if an environment variable that may hold a private key (judged by its name) is set, and only allowlisted environment variables may reach the MCP dependencies.
- The final decision to approve is made by the user at the confirmation prompt of the CLI's `approve` (an AI's decision is never taken as the user's consent). Drafting cards (the second stage) will be offered only after the CLI's `create` has a prompt that shows the content before signing (`create` at a terminal on mainnet now shows it before saving and sending the card, which is signed in memory before that, TODO-107; on testnet it has none).

## 4. Non-functional requirements

| No. | Category | Requirement |
|---|---|---|
| NFR-1 | Supported networks | SYMBOL **testnet** is the default. **Mainnet** can be used only when the user explicitly specifies it (experimental; not recommended before the mainnet trial [TODO-050], which follows the field trial on testnet [completed 2026-11-15]). If the network the user chose does not match the network of the node the server is connected to, the client must neither sign nor send anything |
| NFR-2 | Data integrity | Approved QSL cards cannot be tampered with, thanks to the blockchain's consensus |
| NFR-3 | Availability | The system's availability depends on the availability of the SYMBOL node it connects to. In the current phase it runs as a single node and a single process, and high availability is not a requirement |
| NFR-4 | Security | Private keys are never sent to or held by the API server. Both creating a QSL card (building and signing the hash lock and the aggregate bonded transaction) and approving one (building and signing the cosignature) are done in the user's local environment by the bundled CLI client (`client/`); the symqsl API server acts purely as a relay that receives signed transactions and announces them to the SYMBOL node (see R1 in the [project charter](../project-management/project-charter.md); resolved on 2026-09-13). The CLI client's MCP server mode (FR-8, not yet implemented) does not handle private keys either and has no path for giving one to generative AI (R11) |
| NFR-5 | Portability | The system does not depend on a specific cloud vendor and can be containerized |
| NFR-6 | Security (authentication) | Authentication between server and client issues no new shared secret (API key, etc.); requests are self-signed (a limited subset of RFC 9421) with the SYMBOL account key the user already has. The key for API authentication and the key for signing QSO transactions are not separated (operability takes priority). Implemented (TODO-028). By default the server runs with `AUTH_MODE=observation` (verification is only logged), so switch to `AUTH_MODE=required` before running it publicly (see the [decision log of the project charter](../project-management/project-charter.md#5-意思決定ログ) and [external design §1.1](../external-design/external-design.en.md#11-authentication)) |

## 5. Assumptions and constraints

- Each user (issuing station and contacted station) already has a SYMBOL private/public key pair.
- The issuing station holds the amount of XYM a hash lock needs (test XYM on testnet). (Stations that acknowledge under FR-6 [not yet implemented], and stations and attestors that make claims or attestations under FR-7, also need XYM for fees.)
- At present the system has no end-user GUI for creating or approving. Creating and approving use the bundled CLI client (`client/`, a command-line tool), which builds and signs transactions locally. In addition to the REST API, the symqsl API server serves a read-only web page (looking up a QSL card, and listing cards awaiting approval that involve a given address; served at `/` by default and can be disabled with `WEB_UI_ENABLED=false`; TODO-031). This page does not handle private keys, and the server does not receive them either.

## 6. Out of scope (current phase)

- Searching lists of QSL cards and statistics
- Production operation on mainnet
- Operations from generative AI (MCP) that sign (directly creating or approving). The second stage goes as far as drafting a card; direct execution will be decided separately (FR-8, decision of 2026-11-25)
- Screens for creating or approving that ask for a private key in the browser, and mobile apps (the read-only web page is provided as described in §5. Approving from the browser through integration with existing SYMBOL wallets will be designed later, per the decision of 2026-11-13 [[TODO-031](../../todo/TODO.md)])

(The "batch issuing of several contacts" previously listed here was removed from the out-of-scope list by the decision of 2026-11-13 [[decision log of the project charter](../project-management/project-charter.md#5-意思決定ログ)]. By the decision of 2026-11-14, it was defined as requirements for recording logs and confirming by matching [§3.6, FR-6] [[TODO-048](../../todo/TODO.md)].)

## 7. Translation history

| Date | Translated from | Notes |
|---|---|---|
| 2026-11-22 | `requirements.md` 0.13.1 | First English translation (TODO-044). The Japanese change history (§7 of the original) is not translated |
| 2026-11-25 | `requirements.md` 0.14.0 | Added operation from generative AI (FR-8, TODO-066), with the matching changes to NFR-4 and §6 |
| 2026-12-26 | `requirements.md` 0.14.1 | Followed 0.14.1 (FR-8: `create` at a terminal on mainnet now has the prompt that shows the content. TODO-107) |
| 2026-12-26 | `requirements.md` 0.15.0 | Followed 0.15.0 (FR-6: the confirming station pays the fee of its acknowledgements, there is no deadline, and the decisions E1 to E7 of the detailed design. TODO-048) |
