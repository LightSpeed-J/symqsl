# Verifying a QSL Card (for award managers and QSL managers) — English translation

| Item | Value |
|---|---|
| Document type | Document for end users (verification procedure) |
| Translated from | [`verification-procedure.md`](verification-procedure.md) version 0.4.2 (2026-12-26) |
| Target system | symqsl |

> This is a translation of the Japanese original [`verification-procedure.md`](verification-procedure.md), which is the source of truth. If the two disagree, the Japanese original wins. Links point to the English version of a document where one exists; other links point to Japanese documents. Commands, options and displayed values are reproduced exactly as the tool uses them.

This document is for people who **receive and check** symqsl QSL cards, such as award managers and QSL managers. It explains how to check for yourself that a card is genuine. For how stations create and approve cards, see the [user guide](user-guide.en.md).

## 1. What a symqsl QSL card shows, and what it doesn't

A symqsl QSL card is one transaction on the SYMBOL blockchain. The card's ID is the hash of that transaction (64 hexadecimal digits).

**What it shows** (guaranteed by the blockchain's consensus):

- Both accounts, the one that issued the card and the one that approved it, signed the record of the contact (the QSO data) on the card.
- The record has not changed since it was confirmed.
- When it was confirmed (the block's time).

**What it doesn't show**:

- **Which callsign an account belongs to.** The card's `fromCallsign` and `toCallsign` were written by the issuing station; the chain does not guarantee that an account belongs to the station with that callsign. Check this separately, as described in §4 (for example, through an attestation by an attestor you trust).
- That the contact actually took place. As with a paper QSL card, the record rests on what the two stations declare.
- **Who made it.** One person holding two accounts can create, for only the fees, a card that passes every check in §3. Without the check in §4 (which callsign each account belongs to), a card shows nothing about the stations that made the contact.

**About networks**: symqsl currently uses the SYMBOL testnet by default. The testnet is a network for testing and may be reset, so do not treat a card on the testnet as permanent evidence. Mainnet can be used only when the user explicitly selects it, and is experimental until symqsl has been proven on mainnet (TODO-050). Please take this into account when deciding whether your award accepts symqsl cards.

## 2. What to check (summary)

1. The transaction with the card's ID is **confirmed** on the network you accept (mainnet or testnet).
2. That transaction has the **shape** of a symqsl QSL card (the table in §3.2). This shape, together with consensus, guarantees that the approving account really signed it.
3. The QSO data (callsigns, date and time, band, mode, etc.) matches the application, and meets the strict rules applied before approval (the note after the table in §3.2).
4. The issuing account and the approving account belong to the stations named in `fromCallsign` and `toCallsign` (§4). If you skip this check, the card is no evidence about the stations that made the contact, even when 1–3 hold.

An "account" in this document is what the [user guide](user-guide.en.md) also calls an account (「口座」 in the Japanese original).

There are two ways to check. §3.1 (using the symqsl CLI) is easier and also judges callsign attestations. `get` in §3.1 also checks both accounts' signatures and does the strict check in item 3 on your computer; that the card was confirmed, and when, is the server's report. §3.2 (asking a SYMBOL node directly) needs no symqsl software, and is the way to cross-check the result of §3.1 (item 3's check included) by another route.

## 3. Checking the card

### 3.1 Method A: the symqsl CLI's `get`

1. Set up symqsl on your computer as described in the [README](../../README.md).
2. So that you don't rely on the answers of a symqsl server someone else runs, start a server on your own computer, and set the node it connects to (`SYMBOL_NODE_URL`) to a SYMBOL node of your own choosing ([technical guide](../technical-guide/technical-guide.en.md) §2). The node must be on the network you accept (the default `.env.example` names a testnet node). You can check this with `"network"` (`mainnet` or `testnet`) in `curl http://127.0.0.1:3000/network/params`.
3. If there are attestors you trust, register their public keys (§4). The list of trusted attestors is kept per network, so on mainnet add `--network mainnet` to the commands below and in §4 (`attestors add`, `get` and `attest check`).

   ```bash
   npm run client -- attestors add <attestor's public key> --name <display name>
   ```

   It asks you to confirm at the terminal: check that the public key is the one you got from the attestor itself, and answer "y".

4. Check the card. If the network of the server's node, or the network the server reports for the card, differs from `--network` (testnet by default), `get` stops without showing anything.

   ```bash
   npm run client -- get <card ID> --server http://127.0.0.1:3000
   ```

How to read the output:

- The card is confirmed only when it shows `"state": "approved"`. A card that is `awaiting_approval`, `rejected_or_expired` (it failed, for example by expiring), or gets a `404` (it doesn't exist, or it expired long enough ago that the node no longer keeps its state) does not confirm a contact.
- `approved` means the server checked that the transaction is confirmed and has the shape in the table in §3.2. A confirmed transaction of a different shape gets a `409` and is not treated as a QSL card.
- `issuerPublicKey` and `approverPublicKey` are the public keys of the issuing and approving accounts, `confirmedAtHeight` is the height of the block the card was confirmed in, `confirmedAtTimestamp` is when it was confirmed (milliseconds since the network's epoch; §3.2), `network` is the network the card was confirmed on, `data` is the QSO data, `messageHex` is the message's raw bytes, `issuerSignature` and `approverSignature` are the two accounts' signatures, and `maxFee` and `deadline` are the signed fee limit and deadline.
- From these values `get` rebuilds the transaction on your computer and checks that it matches the card ID you gave and that the signatures of both the issuing and the approving account are valid. If so, it shows `Checked on this machine: both accounts signed the card with this ID and exactly the message in messageHex. NOT checked: ...` (that the card was confirmed, and when, is not checked). If not, it shows `WARNING: ... Nothing shows that both accounts signed this card ...`, and makes none of the checks, notes and attestation judgments below and no ADIF export, and exits with code 1 (the JSON's `state` still shows the server's `approved`, so a script should look at the exit code). Don't accept such a card on this result; check it with §3.2. A server before 0.2.0 does not return the signatures, so it gets this warning; update the server. A card made by software other than symqsl whose two transfers are in the other order, or whose approving account is a multisig account, can't be checked by `get` either and gets this warning (the table in §3.2 is deliberately wider and covers these).
- If the confirmation time contradicts the signed deadline, `get` shows `WARNING: the confirmation time the server reported does not fit the deadline both accounts signed ...` and does not judge attestations. The server's or the node's report is wrong. If the server returns no usable confirmation time, `get` shows `WARNING: the server reported no usable confirmation time ...`; if the contact time is then after the signed deadline, it also shows `WARNING: the QSO time ... is after the deadline both accounts signed ...`. Don't accept such a card.
- `get` applies §3.2's strict check to `messageHex` and checks that `data` matches those bytes. If not, it shows `WARNING: ... symqsl's approve would not have shown this card as it is ...` (for example, for a message with a field that appears twice). Don't accept such a card until you have checked the message yourself with the steps in §3.2. `get` then makes neither the notes nor the attestation judgment below (so it never shows a leniently read callsign as "attested"), repeats the warning after the JSON, and exits with code 1. `get --format adif` does not export such a card.
- `get` shows notes about the confirmation time, the contact time and the callsigns (lines starting with `WARNING:` or `NOTE:`; what "What an attestation covers" below describes) on standard error. With `--format adif` too, the notes and the attestation judgment go to standard error. The ADIF file itself is not a verification result.
- If you have registered trusted attestors, a line follows for each of `fromCallsign` and `toCallsign`: either `fromCallsign: ... is ATTESTED for this key by: <display name> ...` (attested) or `... is NOT attested for this key by anyone you trust` (not attested). The judgment is made as of when the card was confirmed (an attestation does not count if the confirmation time is after its expiry, `validUntil`; an attestation valid at that moment stays valid even if it is revoked later, except that a revocation backdated (by up to 30 days) takes effect from the backdated time). A callsign with a suffix such as `/P` is judged by its base callsign (`QA1ABC` for `QA1ABC/P`). If the base callsign can't be told (the `/`-separated parts are ambiguous), `... not checked (UNVERIFIED)` is shown, and if the server returns no usable confirmation time, `... attestations were not checked; the callsigns are UNVERIFIED.` is shown; treat both as not attested. If you have not registered any attestors, no judgment is shown.
- **What an attestation covers**: "attested" shows only that, **when the card was confirmed**, the base callsign was attested as belonging to that account.
  - It says nothing about the time of the contact (`qsoDateTimeUtc`). Callsigns can be reissued, so don't accept a contact time after the confirmation (`get` shows `WARNING: the QSO time ... is after the card was confirmed`; for a date and time that does not exist, such as 30 February, `WARNING: qsoDateTimeUtc ... is not a UTC date and time.`), and investigate separately a contact time more than 30 days before it (`NOTE: the card was confirmed ... days after the QSO`).
  - A prefix or suffix such as in `3Y0X/QA1ABC` (the operating location or entity) is not covered by the attestation; it is the station's own claim (`get` shows `NOTE: ... only the base callsign QA1ABC can be attested`).
  - Don't accept a card whose `fromCallsign` and `toCallsign` have the same base callsign (`get` shows `WARNING: both callsigns have the base callsign ...`). One person may hold several callsigns, so also apply your award's rules about contacts with one's own station.

**What this method trusts**: the card's content, and that the two accounts signed it, are checked by the CLI on your computer, so neither the server nor the node can fake them. That the card was confirmed, and its time and height, are the report of the node your local server connects to. If the two accounts are honest, the time can only be faked within the roughly two days up to the signed deadline. But if the holders of both accounts collude with the server or the node, they can present a card signed with a past deadline, and never confirmed, as confirmed in the past (making an expired or revoked attestation look valid). So always cross-check the confirmation and its time as follows. To rule out a node giving a false report, use the steps in §3.2 to check that another, independent node (or a block explorer) gives the same result. The CLI verifies attestation signatures itself too, but the list of attestations and revocations, and their confirmation heights, are the node's report (a node can hide a revocation). Cross-check the attestation judgment too, by running `get` again through a local server connected to a node run by a different operator. If you used a server not on your own machine (`--server`), these are that server's report: for an approved card `get` shows `This server is not on this machine: ...`.

### 3.2 Method B: asking a SYMBOL node directly

Fetch the confirmed transaction through a SYMBOL node's REST API. No symqsl software is needed.

```bash
curl https://<SYMBOL node>:3001/transactions/confirmed/<card ID>
```

If it does not exist (`ResourceNotFound`), it is not confirmed (it is awaiting approval, has expired, the ID is wrong, or it is on another network).

Check all of the following in the response. S is the issuing account, R the approving account.

| # | Field | Condition |
|---|---|---|
| 1 | `meta.hash` | Equals the card ID |
| 2 | `transaction.network` | The network you accept (mainnet `104`, testnet `152`) |
| 3 | `transaction.type` | `16961` (aggregate bonded) |
| 4 | `transaction.transactions` | Exactly 2 entries. Below, each entry's fields are under `transaction.transactions[i].transaction`. Both with `type` `16724` (transfer) and an empty `mosaics` (no XYM or other mosaic is sent) |
| 5 | The entry **with** a `message` | `signerPublicKey` equals `transaction.signerPublicKey` (= S); `recipientAddress` is the address of the other entry's signer (R) |
| 6 | The entry **without** a message | `signerPublicKey` (= R) differs from S; `recipientAddress` is S's address |
| 7 | `message` | Converted from hex to bytes, it starts with `00`, and the rest is the QSO data as JSON (UTF-8), with the fields in [API spec chapter 2](../external-design/external-design.en.md) |

**Checking the message strictly**: the JSON in row 7 must also meet the following; don't accept a card that doesn't (the bundled CLI's `approve` refuses these, but on a card approved with other software, what the approving station saw and what your JSON reader shows may differ). It is valid UTF-8 without a BOM. No field appears twice. There is no field not in the table in [API spec chapter 2](../external-design/external-design.en.md). Every value is a string, and required fields are not empty. Every value except `comment` is written only in printable ASCII characters (0x20–0x7E) (no full-width characters, and no callsigns in non-ASCII look-alike characters; confusable ASCII characters such as `0` and `O`, and lowercase letters, are not stopped by this rule). The bundled CLI also requires it to match the form the CLI makes (field order, no extra whitespace).

You can get an account's address (in hex) from its public key as follows (`account.address` in the response). You can also check it on a block explorer, which shows addresses in the `T…`/`N…` form.

```bash
curl https://<SYMBOL node>:3001/accounts/<public key>
```

The confirmation time is `meta.timestamp`, in milliseconds since the network's epoch: 2021-03-16T00:06:25Z for mainnet, 2022-10-31T21:07:47Z for testnet.

**Example** (testnet; a card created and approved in the 2026-11-15 end-to-end run):

```text
Card ID: 6BA0429D71E95984B2D5F5133C2B9E1975092EDC0259E7A2DA5985AAACA5C59A
transaction.network: 152, transaction.type: 16961, height 3892815
S (issuer):   66DC22CA54DC41C5AC57AF875B40E53731FF8A8F5CB958755A7A6BB958D49D29
              address 984406BB0C11FEB3B840BBDEA315EBE98558F8EB86F6C69B
R (approver): CF0BAEB532EDECA1AB5054AA829CA4E969B03D3BFEA03CDF14E18D1B9FFAC8F0
              address 983E387B1FD29FDD72A01BE8B46B03C75882342F88E8C64F
Entry 1: signer S -> recipient 983E…C64F (R), with a message
Entry 2: signer R -> recipient 9844…C69B (S), no message
Message: {"fromCallsign":"XX0XXX","toCallsign":"YY9YYY","qsoDateTimeUtc":"2026-11-15T00:00:00Z",
          "band":"7MHz","mode":"CW","rstSent":"599","rstReceived":"599",
          "comment":"symqsl testnet E2E (TODO-002)"}
meta.timestamp: 127461150033 (2026-11-15T03:00:17Z)
```

(The callsigns in the example are made up for testing. If the testnet is reset, the example can no longer be looked up.)

**What this method trusts**: the node you ask. Transaction signatures are verified by the node and the network's consensus; in these steps you do not verify any signature yourself. Check that two or more nodes run by different operators, or a node and a block explorer, give the same result.

## 4. Checking which callsign an account belongs to

What §3 establishes is that the two accounts signed. To check that those accounts belong to the stations named in `fromCallsign` and `toCallsign`, use one of the following.

1. **An attestation by an attestor you trust** (recommended): an "attestor" such as a club, an award manager or a radio society checks the station's licence or similar, attests the mapping between the callsign and the account, and the station cosigns it, recording it on the blockchain ([user guide](user-guide.en.md) §5). Once you register a trusted attestor's public key with `attestors add`, `get` in §3.1 shows whether the mapping was attested when the card was confirmed. `attest check <callsign>` shows the judgment as of now. If an attestor's private key leaks, add `--cutoff-height <height>` to that attestor's registration, so that attestations and revocations confirmed after that height are ignored. Use the height of the earliest moment the key could have leaked, not of when the leak was discovered, and check again with `get` the cards you accepted after it.
2. **Become an attestor yourself**: as an award manager, check the applicant's licence and create an attestation with `attest create`; the applicant cosigns it with `attest cosign`. From then on, register your own public key with `attestors add` and judge with §3.1.
3. **Ask the station directly**: over a channel you trust (for example, contact details whose owner you have already verified), have the station tell you its public key (or address), and compare it with the card's `issuerPublicKey` or `approverPublicKey`.

**A callsign claim (`claim`) or the result of `lookup` is not evidence**: a claim is only what its maker says, and anyone can claim any callsign.

The approving account (R) signed the QSO data, including the card's `toCallsign` (the bundled CLI shows the data and asks for confirmation before approving, although `--yes` skips the question where standard input is not a terminal (cron, CI), and up to version 0.2.0 skipped it at a terminal too; what other software showed when approving is unknown). So once you have established that R belongs to the station in `toCallsign`, that station has signed this QSO record.

## 5. Limitations

- **Testnet**: for testing, and may be reset. A card on the testnet is not permanent evidence.
- **Mainnet**: experimental until symqsl has been proven on mainnet (TODO-050).
- **Node reports**: the checks in §3 rest on what the node you ask reports. Cross-check with several independent nodes.
- **Attestation lists**: the list of attestations and revocations is collected from the node by a symqsl server. With a server you run yourself, the only thing you trust is the node it connects to. If the list of an attestor's revocations is incomplete (a failed lookup, or a list cut short), that attestor's attestations don't count, and if no other trusted attestor attests, `could not check <display name>` is shown.
- **A leaked station key**: if an attested station's private key is stolen, a revocation can reach back only 30 days. If the theft is found later than that, cards made with the stolen key before then stay "attested".
- **One card is one QSO.** Other cards recording the same contact may exist, so when counting for an award, remove duplicates by contact (callsigns, date and time, band, mode).

## 6. Translation history

| Date | Translated from | Notes |
|---|---|---|
| 2026-11-22 | `verification-procedure.md` 0.1.0 | First English translation (TODO-044). The Japanese change history (§6 of the original) is not translated |
| 2026-11-23 | `verification-procedure.md` 0.2.0 | Followed 0.2.0 (§3.1 rewritten for the checks `get` now does, TODO-064) |
| 2026-11-27 | `verification-procedure.md` 0.2.1 | Followed 0.2.1 (§2: §3.1's `get` does item 3's strict check on the message the server reports; §3.2 is the independent route. Pre-publication review, 2026-11-27) |
| 2026-12-19 | `verification-procedure.md` 0.3.0 | Followed 0.3.0 (§3.1: the judgment through a server not on your own machine, and the note get shows; example callsigns changed to unassignable forms. TODO-072 (3), TODO-097) |
| 2026-12-25 | `verification-procedure.md` 0.4.0 | Followed 0.4.0 (§2, §3.1: `get` checks both accounts' signatures itself, and what is still a report. §3.2: the example's callsigns corrected to the ones on the chain. TODO-072) |
| 2026-12-25 | `verification-procedure.md` 0.4.1 | Followed 0.4.1 (§3.1: `get` exits with code 1 for a card that fails its checks. TODO-101) |
| 2026-12-26 | `verification-procedure.md` 0.4.2 | Followed 0.4.2 (`attestors add` asks for confirmation; `--yes` skips the question only where there is no terminal. TODO-067) |
