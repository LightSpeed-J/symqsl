#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PublicKey } from 'symbol-sdk';
import { NetworkTimestamp } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { baseCallsign, canonicalCallsign } from '../src/directory/callsign.js';
import { assertApprovableQslCardData, assertQslMessageFits, decodeQslMessageStrict } from '../src/qsl/message.js';
import {
  approvalNoticeLines,
  issuerGetCommand,
  pendingDeadlineUtc,
  suggestedCheckTimes,
  type QsoSummary,
} from './approvalNotice.js';
import { cutShort, displaySafe, displaySafeLine, quoted } from './displaySafe.js';
import { registrationChallengeMessage } from '../src/http/signatureBase.js';
import type { QslCardData, QslCardView } from '../src/qsl/types.js';
import { cardVerificationNotes, strictCardData } from './cardVerification.js';
import {
  adifBandFor,
  adifBandForFrequency,
  adifFieldsLeftOut,
  decodeUtf8Input,
  parseAdifRecords,
  qslCardDataFromAdifRecord,
  qslCardDataToAdifRecord,
} from './adif.js';
import {
  confirmAccountChallenge,
  getNetworkParams,
  getPendingQslCard,
  getQslCard,
  listPendingQslCards,
  lookupCallsign,
  registerAccountChallenge,
  submitCallsignClaim,
  SymqslApiError,
  submitApproval,
  submitAttestation,
  submitRevocation,
  submitQslCard,
  getBalance,
  getTransactionStatus,
} from './apiClient.js';
import {
  checkedClaims,
  decideRecipient,
  recipientFlagsError,
  toCallsignMismatch,
  type CheckedClaim,
} from './callsignResolution.js';
import { announcedOutcome, assertBalanceCovers, failureHint, type AnnouncedOutcome } from './chainStatus.js';
import { getFacade, type SymbolNetwork } from './facade.js';
import { knownCallsignsPath, loadKnownCallsigns, rememberCallsign } from './knownCallsigns.js';
import {
  defaultSubmissionFileName,
  parseSavedSubmission,
  serializeSavedSubmission,
  type SavedSubmission,
} from './submissionFile.js';
import { keyComesFromEnvironment, readPrivateKey } from './keyInput.js';
import { mainnetAccountDecision } from './signingAccount.js';
import { consentModeError, isYes } from './consent.js';
import {
  ATTESTATION_DEADLINE_HOURS,
  buildAttestationRequest,
  buildRevocationTransfer,
  checkAttestationRequest,
  cosignAttestation,
  parseAttestationRequest,
} from './attestationBuilder.js';
import { canonicalUtcSeconds } from '../src/directory/attestation.js';
import { checkAttestations, describeAttestation } from './attestationCheck.js';
import { distrustAttestor, loadTrustedAttestors, trustAttestor, trustedAttestorsPath } from './trustedAttestors.js';
import { checkRemindersIcs } from './calendar.js';
import { loadOutbox, outboxPath, prunable, recordSentCard, removeFromOutbox, type CardState } from './outbox.js';
import { pollUntil } from './pollUntil.js';
import {
  assertServerNetwork,
  assertTotalFeeWithinLimit,
  checkNetworkParams,
  formatXym,
  spendingLimitsFromFlags,
} from './spendingLimits.js';
import {
  accountFromPrivateKey,
  buildCallsignClaimTransaction,
  buildHashLockTransaction,
  buildQslAggregateBonded,
  approvalWindowHours,
  buildQslApprovalCosignature,
  verifyPendingQslCard,
} from './transactionBuilder.js';

/**
 * The command prefix the CLI suggests in its hints: `npm run client --` from a repository checkout
 * (npm sets `npm_lifecycle_event`), otherwise `npx --no-install symqsl` for the standalone package.
 * `--no-install` matters: until a real version is published (TODO-052; the name is only reserved by a
 * code-free 0.0.0), a bare `npx symqsl` would fetch whatever is published under that name.
 */
const CLI = process.env.npm_lifecycle_event === 'client' ? 'npm run client --' : 'npx --no-install symqsl';

/** Where every command goes unless `--server` or `SYMQSL_SERVER_URL` says otherwise. */
const DEFAULT_SERVER_URL = 'http://localhost:3000';

/** Flags that take no value. */
const BOOLEAN_FLAGS = new Set(['yes', 'accept-unverified', 'prune']);

/**
 * The Symbol network to sign for: `--network`, else `SYMQSL_NETWORK`, else testnet. Mainnet spends
 * real XYM, so it is only ever chosen explicitly here — never taken from the server (which is
 * merely checked against this choice).
 */
function selectNetwork(flags: Record<string, string>): SymbolNetwork {
  const value = flags.network ?? process.env.SYMQSL_NETWORK ?? 'testnet';
  if (value !== 'testnet' && value !== 'mainnet') {
    throw new Error(`--network must be "testnet" or "mainnet" (got "${value}")`);
  }
  return value;
}

function parseArgs(args: string[]): { flags: Record<string, string>; positional: string[] } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--') && arg.includes('=')) {
      throw new Error(`Use "--name value", not "${arg}"`);
    }
    if (arg.startsWith('--') && BOOLEAN_FLAGS.has(arg.slice(2))) {
      flags[arg.slice(2)] = 'true';
    } else if (arg.startsWith('--')) {
      const value = args[++i];
      if (value === undefined) throw new Error(`--${arg.slice(2)} requires a value`);
      flags[arg.slice(2)] = value;
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function loadQslData(flags: Record<string, string>): QslCardData {
  const qslDataPath = flags['qsl-data'];
  const adifFilePath = flags['adif-file'];
  if (Boolean(qslDataPath) === Boolean(adifFilePath)) {
    throw new Error('create requires exactly one of --qsl-data <file.json> or --adif-file <file.adi>');
  }

  if (qslDataPath) {
    return checkedForApproval(JSON.parse(decodeUtf8Input(readFileSync(qslDataPath), '--qsl-data file')));
  }

  const records = parseAdifRecords(decodeUtf8Input(readFileSync(adifFilePath), '--adif-file file'));
  if (records.length !== 1) {
    throw new Error(
      `--adif-file must contain exactly one QSO record (found ${records.length}); symqsl does not support batch creation`,
    );
  }
  return checkedForApproval(qslCardDataFromAdifRecord(records[0], { fromCallsign: flags['from-callsign'] }));
}

/**
 * Applies the approver's strict rules (external design §2/§3.4) before anything is signed: a card
 * the contacted station's client must refuse would never complete, and its hash lock bond would be
 * forfeited on expiry.
 */
function checkedForApproval(data: unknown): QslCardData {
  try {
    assertApprovableQslCardData(data);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid';
    throw new Error(`QSL card data would be refused by the contacted station's client: ${reason}`, { cause: error });
  }
  return data;
}

/** Prints a line that may carry server- or claimant-controlled text, escaped. */
function report(line: string): void {
  console.error(displaySafe(line));
}

/**
 * A field of leniently decoded on-chain data, for a message: strings quoted, anything else as JSON
 * (never `String()`, which can throw on an object with a non-function `toString`).
 */
function shownValue(value: unknown): string {
  // JSON.stringify for strings too: it escapes newlines, so a card's value can't add output lines.
  return cutShort(JSON.stringify(value) ?? 'nothing', 200);
}

/** The account address for a public key as 48 uppercase hex digits (the form the server reports). */
function accountAddressHex(facade: ReturnType<typeof getFacade>, publicKey: PublicKey): string {
  return Buffer.from((facade.network.publicKeyToAddress(publicKey) as Address).bytes)
    .toString('hex')
    .toUpperCase();
}

/** The account address for a public key (the SDK returns `any`; a Symbol facade always yields an `Address`). */
function accountAddress(facade: ReturnType<typeof getFacade>, publicKey: PublicKey): string {
  return (facade.network.publicKeyToAddress(publicKey) as Address).toString();
}

function describeClaims(claims: CheckedClaim[]): string {
  return claims.map((claim) => `  ${claim.address} (public key ${claim.publicKey})`).join('\n');
}

/** Where to record a key accepted via `--to-callsign`, once the card has actually been sent. */
interface AcceptedCallsignKey {
  path: string;
  callsign: string;
  publicKey: string;
}

/**
 * The contacted station's public key for `create`: `--recipient-public-key` as given, or the key
 * `--to-callsign` resolves to through the callsign directory (TODO-049; rules in
 * `decideRecipient`). A resolved key comes from an unverified self-claim, and from a list the
 * server chose, so it is shown and used only with explicit consent; a key differing from the one
 * accepted before is refused. The accepted key is returned for recording only after the card is
 * sent, so an aborted `create` never vouches for it later.
 */
async function resolveRecipientPublicKey(
  flags: Record<string, string>,
  serverUrl: string,
  network: SymbolNetwork,
  qslData: QslCardData,
): Promise<{ publicKey: string; accepted?: AcceptedCallsignKey }> {
  const explicit = flags['recipient-public-key'];
  const toCallsign = flags['to-callsign'];
  const acceptUnverified = flags['accept-unverified'] === 'true';
  const flagsError = recipientFlagsError({ recipientPublicKey: explicit, toCallsign, acceptUnverified });
  if (flagsError) throw new Error(flagsError);
  if (!toCallsign) return { publicKey: explicit };

  const callsign = canonicalCallsign(toCallsign);
  const result = await lookupCallsign(serverUrl, callsign);
  const { claims, rejected } = checkedClaims(getFacade(network), network, callsign, result);
  if (rejected > 0) {
    report(
      `WARNING: ${rejected} entr${rejected === 1 ? 'y' : 'ies'} from the server did not hold up and were ignored.`,
    );
  }
  const knownPath = knownCallsignsPath(network);
  // Which claims an attestor the user trusts attests right now (TODO-023). Without trusted
  // attestors nothing is asked, and every claim stays unverified.
  const facade = getFacade(network);
  const trusted = loadTrustedAttestors(trustedAttestorsPath(network));
  const attested: string[] = [];
  let attestationsIncomplete = false;
  if (trusted.length > 0) {
    for (const claim of claims) {
      const check = await checkAttestations({
        serverUrl,
        facade,
        network,
        stationPublicKey: claim.publicKey,
        callsign,
        at: { timeMs: Date.now() },
        trusted,
      });
      report(`${claim.address}: ${describeAttestation(callsign, check)}`);
      if (check.attestedBy.length > 0) attested.push(claim.publicKey);
      if (check.unknown.length > 0) attestationsIncomplete = true;
    }
  }
  const decision = decideRecipient({
    toCallsign: callsign,
    cardToCallsign: qslData.toCallsign,
    explicitPublicKey: explicit,
    claims,
    truncated: result.truncated === true,
    previousPublicKey: loadKnownCallsigns(knownPath).get(callsign),
    network,
    acceptUnverified,
    interactive: process.stdin.isTTY === true,
    cli: CLI,
    attested,
    attestationsIncomplete,
  });
  if (decision.kind === 'refuse') throw new Error(decision.message);
  if (decision.kind === 'attested') {
    const { claim } = decision;
    report(`${callsign} resolves to account ${claim.address} (public key ${claim.publicKey}), attested (see above).`);
    if (decision.unattestedOthers > 0) {
      report(
        `NOTE: ${decision.unattestedOthers} other account(s) also claim ${callsign} without an attestation you trust.`,
      );
    }
    return { publicKey: claim.publicKey, accepted: { path: knownPath, callsign, publicKey: claim.publicKey } };
  }
  if (decision.kind === 'explicit') {
    decision.warnings.forEach(report);
    const publicKey = decision.publicKey.toUpperCase();
    return decision.remember ? { publicKey, accepted: { path: knownPath, callsign, publicKey } } : { publicKey };
  }

  const { claim } = decision;
  report(`${callsign} resolves to account ${claim.address} (public key ${claim.publicKey}).`);
  report(
    "This is UNVERIFIED: it is only that account's own claim (anyone can claim any callsign), and the list of " +
      'claims comes from the server, which could leave some out or make one up. On mainnet, check the key with the ' +
      'station first.',
  );
  if (decision.seenBefore) {
    report('It is the same key you accepted for this callsign before (which does not make it verified).');
  }
  if (decision.consent === 'ask' && !(await confirm('Address the card to this unverified key? [y/N] '))) {
    throw new Error('Cancelled; nothing was signed or sent');
  }
  return { publicKey: claim.publicKey, accepted: { path: knownPath, callsign, publicKey: claim.publicKey } };
}

async function runCreate(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const network = selectNetwork(flags);
  const qslData = loadQslData(flags);
  const limits = spendingLimitsFromFlags(flags);
  // Before resolving --to-callsign: a server on the other network would otherwise surface as a
  // confusing "no account claims ..." instead of the network mismatch it is.
  const params = checkNetworkParams(await getNetworkParams(serverUrl), limits, network);
  // The key first, then the recipient: the same order as claim and approve (key, then any y/N
  // question), so nobody waits at a y/N prompt for the key prompt — and pastes the key there,
  // where it is echoed (TODO-054, found in the TODO-002 run).
  // Recipient flag mistakes are still caught before the key is asked for.
  const flagsError = recipientFlagsError({
    recipientPublicKey: flags['recipient-public-key'],
    toCallsign: flags['to-callsign'],
    acceptUnverified: flags['accept-unverified'] === 'true',
  });
  if (flagsError) throw new Error(flagsError);
  if (flags['to-callsign']) {
    // The card and the flag must agree before the key is asked for (TODO-058 (4)).
    const mismatch = toCallsignMismatch(canonicalCallsign(flags['to-callsign']), qslData.toCallsign);
    if (mismatch !== undefined) throw new Error(mismatch);
  }
  const keyEnv = flags['key-env'] ?? 'SENDER_PRIVATE_KEY';
  const keyFromEnvironment = keyComesFromEnvironment(keyEnv);
  const senderPrivateKey = await readPrivateKey(keyEnv, "Issuing station's private key");
  const facade = getFacade(network);
  const sender = accountFromPrivateKey(facade, senderPrivateKey);
  report(`Issuing from account ${accountAddress(facade, sender.keyPair.publicKey)}.`);
  // On mainnet a key left in the environment from earlier work would lock real XYM without a word
  // (create asks nothing when the recipient is given as a key), so the account is confirmed first —
  // by a person at the terminal, or beforehand with --expect-account (TODO-058 (3)).
  const accountDecision = mainnetAccountDecision({
    network,
    keyFromEnvironment,
    interactive: process.stdin.isTTY === true,
    expectedAccount: flags['expect-account'],
    signingAccount: accountAddress(facade, sender.keyPair.publicKey),
  });
  if (accountDecision.kind === 'refuse') throw new Error(accountDecision.message);
  if (accountDecision.kind === 'ask' && !(await confirm('Sign with this account on mainnet (real XYM)? [y/N] '))) {
    throw new Error('Cancelled; nothing was signed or sent');
  }
  const recipient = await resolveRecipientPublicKey(flags, serverUrl, network, qslData);
  const recipientPublicKey = recipient.publicKey;

  try {
    assertQslMessageFits(qslData, params.maxMessageSize);
  } catch (error) {
    throw new Error(`QSL card data is too large: ${error instanceof Error ? error.message : 'invalid'}`, {
      cause: error,
    });
  }
  // The contacted station can approve only until the aggregate's deadline (TODO-040).
  const approvalHours = approvalWindowHours(params.hashLockDurationBlocks, params);
  // The server rejects windows under 1h, and time passes before it checks; refuse early and clearly.
  if (approvalHours < 2) {
    throw new Error(
      `The hash lock duration (${params.hashLockDurationBlocks} blocks) leaves under 2h to approve; refusing to create the card`,
    );
  }
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipientPublicKey,
    qslData,
    feeMultiplier: params.feeMultiplier,
    approvalHours,
  });
  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId: params.currencyMosaicId,
    lockedAmountMicroXym: params.hashLockMicroXym,
    durationBlocks: params.hashLockDurationBlocks,
    feeMultiplier: params.feeMultiplier,
  });
  assertTotalFeeWithinLimit(aggregate.fee + hashLock.fee, limits);
  // An account that can't pay would have its hash lock refused by the node, possibly only after the
  // server reported success; stop here instead (TODO-058 (2)). The server's answer is untrusted, so
  // this only ever stops early.
  assertBalanceCovers(
    await getBalance(serverUrl, accountAddress(facade, sender.keyPair.publicKey)),
    accountAddressHex(facade, sender.keyPair.publicKey),
    params.hashLockMicroXym + aggregate.fee + hashLock.fee,
    'the hash lock plus fees',
  );

  const approvalDeadlineUtc = networkTimestampToIso(facade, aggregate.deadline);
  const saved: SavedSubmission = {
    format: 'symqsl-submission-v1',
    network,
    approvalDeadlineUtc,
    submission: {
      signedHashLockPayload: hashLock.payloadJson,
      signedAggregatePayload: aggregate.payloadJson,
      aggregateTransactionHash: aggregate.hash,
      hashLockTransactionHash: hashLock.hash,
    },
  };
  // Saved before anything is sent: once the hash lock is announced the bond is committed, and if
  // the aggregate's relay then fails, only these exact signed payloads can complete the card without
  // a new bond (TODO-036). They hold signatures, not keys. Kept after the relay too (see reportSent).
  const submissionFile = flags['submission-file'] ?? defaultSubmissionFileName(aggregate.hash);
  assertIcsFileUsable(flags.ics);
  try {
    // 'wx': never overwrite (or follow a symlink to) an existing file, which may be another card's
    // still-needed submission.
    writeFileSync(submissionFile, serializeSavedSubmission(saved), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    throw new Error(
      `Could not save the signed submission to ${submissionFile} (it must not already exist); nothing was sent`,
      {
        cause: error,
      },
    );
  }

  // Interrupted while sending: the hash lock may already be locked, and the server finishes the
  // relay regardless. Re-running create would lock a second bond for the same QSO (as happened in
  // the TODO-002 run), so say what to do instead (TODO-054).
  const onInterrupt = (): void => {
    report(
      `\nInterrupted. The server may still finish sending this card, and its hash lock may already be locked, so ` +
        `do NOT run create again for this QSO. Check the card with: ${CLI} get ${aggregate.hash}\n` +
        `If it is still unknown after a few minutes, finish it without a new bond with: ${CLI} resubmit ${submissionFile}`,
    );
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  let result;
  try {
    result = await submitQslCard(serverUrl, saved.submission, sender.keyPair);
  } catch (error) {
    // 409: the server is already relaying this exact submission (e.g. a retried request). Not a
    // failure of the card itself — point the user at its status instead.
    if (error instanceof SymqslApiError && error.status === 409) {
      throw new Error(
        `This QSL card is already being submitted; check its status with: ${CLI} get ${aggregate.hash}\n` +
          `The signed submission stays saved in ${submissionFile}; keep it until the card is approved or expires.`,
        { cause: error },
      );
    }
    // Kept on every failure: a status code from the server (or anything between) cannot prove that
    // no hash lock was announced, and the file is the only way to finish the card without a new bond.
    throw resubmitHint(error, submissionFile);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
  reportSent(result, aggregate.hash, approvalDeadlineUtc, submissionFile);
  reportApprovalNotice(aggregate.hash, approvalDeadlineUtc, serverUrl, network, qslData);
  afterSend(aggregate.hash, approvalDeadlineUtc, serverUrl, network, flags.ics, qslData.toCallsign);
  // Only now, with the card sent and reported, does the user's acceptance of a resolved key count
  // (TOFU). A failure here must never look like a failed send — re-running create would lock a
  // second bond for the same QSO.
  if (recipient.accepted) {
    const { path, callsign, publicKey } = recipient.accepted;
    try {
      rememberCallsign(path, callsign, publicKey);
    } catch (error) {
      report(
        `WARNING: the card WAS sent (see above), but the accepted key for ${callsign} could not be recorded in ` +
          `${path}: ${error instanceof Error ? error.message : String(error)}. Do not run create again for this QSO.`,
      );
    }
  }
}

/**
 * After a failed `POST /qsl`, the hash lock may or may not have been announced (a dropped connection
 * says nothing either way). Point at the saved submission: resubmitting it is safe — the same lock
 * can't be spent twice — and completes the card without a new bond if the lock did confirm.
 */
function resubmitHint(error: unknown, submissionFile: string): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(
    `${reason}\nThe signed submission is saved in ${submissionFile} (signatures only, no keys). If the hash lock was ` +
      `locked, finish the card without a new bond until 1h before the approval deadline — also via another server ` +
      `with --server: ${CLI} resubmit ${submissionFile}\nKeep the file until the card is approved or its approval deadline has passed.`,
    { cause: error },
  );
}

/** Re-sends a submission `create` saved, after a failed relay (TODO-036). Builds and signs nothing new. */
async function runResubmit(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const submissionFile = positional[0];
  if (!submissionFile || positional.length !== 1) {
    throw new Error('resubmit requires exactly one <submission file> (as saved by create)');
  }
  const saved = parseSavedSubmission(readFileSync(submissionFile, 'utf8'), submissionFile);
  assertIcsFileUsable(flags.ics);
  const { submission } = saved;
  if (flags.network !== undefined && selectNetwork(flags) !== saved.network) {
    throw new Error(`${submissionFile} was signed for ${saved.network}, not ${flags.network}`);
  }
  assertServerNetwork(await getNetworkParams(serverUrl), saved.network);
  // Only for the HTTP request signature (AUTH_MODE=required); the transactions are already signed.
  const senderPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'SENDER_PRIVATE_KEY',
    "Issuing station's private key (signs the request only)",
  );
  const resubmitFacade = getFacade(saved.network);
  const sender = accountFromPrivateKey(resubmitFacade, senderPrivateKey);
  // Said out loud like create's, so a stale key in the environment is noticed (TODO-058).
  report(`Signing the request with account ${accountAddress(resubmitFacade, sender.keyPair.publicKey)}.`);
  let result;
  try {
    result = await submitQslCard(serverUrl, submission, sender.keyPair);
  } catch (error) {
    if (error instanceof SymqslApiError && error.status === 409) {
      throw new Error(
        `This QSL card is already being submitted; check its status with: ${CLI} get ${submission.aggregateTransactionHash}`,
        { cause: error },
      );
    }
    throw error;
  }
  reportSent(result, submission.aggregateTransactionHash, saved.approvalDeadlineUtc, submissionFile);
  reportApprovalNotice(submission.aggregateTransactionHash, saved.approvalDeadlineUtc, serverUrl, saved.network);
  afterSend(submission.aggregateTransactionHash, saved.approvalDeadlineUtc, serverUrl, saved.network, flags.ics);
}

/**
 * After a card is sent and reported: records it in the outbox (TODO-059) and, with `--ics`, writes
 * calendar reminders for the check times (TODO-060 (4)). Neither may look like a failed send — a
 * re-run would lock a second bond for the same QSO — so a failure here only warns.
 */
function afterSend(
  cardId: string,
  approvalDeadlineUtc: string,
  serverUrl: string,
  network: SymbolNetwork,
  icsFile: string | undefined,
  toCallsign?: string,
): void {
  const sentAt = new Date();
  let path = 'your outbox';
  try {
    path = outboxPath(network);
    recordSentCard(path, { id: cardId, approvalDeadlineUtc, sentAtUtc: sentAt.toISOString(), toCallsign });
    report(
      `Recorded in your outbox (${path}); list your sent cards and their states with: ${CLI} outbox${networkFlag(network)}`,
    );
  } catch (error) {
    report(
      `WARNING: the card WAS sent (see above), but it could not be recorded in ${path}: ` +
        `${error instanceof Error ? error.message : String(error)}. Do not run create again for this QSO; keep its ID.`,
    );
  }
  if (icsFile === undefined) return;
  try {
    const deadline = new Date(approvalDeadlineUtc);
    const command = issuerGetCommand({
      aggregateTransactionHash: cardId,
      serverUrl,
      defaultServerUrl: DEFAULT_SERVER_URL,
      network,
      cli: CLI,
    });
    const ics = checkRemindersIcs({
      cardId,
      approvalDeadline: deadline,
      checkTimes: suggestedCheckTimes(sentAt, deadline),
      getCommand: command,
      now: sentAt,
    });
    // 'wx': never overwrite (or follow a symlink to) an existing file.
    writeFileSync(icsFile, ics, { mode: 0o600, flag: 'wx' });
    report(`Calendar reminders for the check times were written to ${icsFile}.`);
  } catch (error) {
    report(
      `WARNING: the card WAS sent (see above), but the reminders could not be written to ${icsFile} (it must not ` +
        `already exist): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Refuses an `--ics` file that could not be written after the send (it already exists, or its folder
 * doesn't), so the user learns it before the bond is locked rather than in a warning afterwards.
 * The 'wx' write stays the real guard.
 */
function assertIcsFileUsable(icsFile: string | undefined): void {
  if (icsFile === undefined) return;
  // lstat, not exists: a dangling symlink there would also make the 'wx' write fail after the send.
  if (pathTaken(icsFile)) {
    throw new Error(`--ics ${icsFile} already exists; choose a new file name. Nothing was sent.`);
  }
  if (!existsSync(dirname(resolve(icsFile)))) {
    throw new Error(`The folder for --ics ${icsFile} does not exist. Nothing was sent.`);
  }
}

/** Whether anything — a file, a folder, or a symlink, even a dangling one — is at `path`. */
function pathTaken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** ` --network mainnet` for mainnet, else nothing (testnet is the default). */
function networkFlag(network: SymbolNetwork): string {
  return network === 'mainnet' ? ' --network mainnet' : '';
}

/**
 * Lists the cards recorded in the outbox with their current state, deadline and when to check next
 * (TODO-059); `--prune` drops the settled ones (approved, or past the deadline and no longer awaiting
 * approval). The states come from the server: a card a hostile server calls approved is only
 * dropped from the list — `get` through another server can still check it.
 */
async function runOutbox(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const network = selectNetwork(flags);
  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const path = outboxPath(network);
  const entries = loadOutbox(path);
  const now = new Date();
  const rows = [];
  const pruned = new Set<string>();
  for (const entry of entries) {
    let state: CardState;
    try {
      const card = await getQslCard(serverUrl, entry.id);
      state =
        card.state === 'awaiting_approval' || card.state === 'approved' || card.state === 'rejected_or_expired'
          ? card.state
          : 'unknown';
    } catch (error) {
      state = error instanceof SymqslApiError && error.status === 404 ? 'not_found' : 'unknown';
    }
    const deadline = new Date(entry.approvalDeadlineUtc);
    const nextCheck = suggestedCheckTimes(new Date(entry.sentAtUtc), deadline).find(
      (time) => time.getTime() > now.getTime(),
    );
    rows.push({
      id: entry.id,
      ...(entry.toCallsign ? { toCallsign: entry.toCallsign } : {}),
      state,
      approvalDeadlineUtc: entry.approvalDeadlineUtc,
      ...(state === 'awaiting_approval' && nextCheck ? { nextCheckUtc: nextCheck.toISOString() } : {}),
    });
    if (flags.prune === 'true' && prunable(entry, state, now)) pruned.add(entry.id);
  }
  console.log(displaySafe(JSON.stringify(rows, null, 2)));
  if (entries.length === 0) report(`No cards recorded in ${path}.`);
  report('The states are what the server reports; "not_found" may also mean the card has not reached the node yet.');
  if (flags.prune === 'true') {
    removeFromOutbox(path, pruned);
    report(`Removed ${pruned.size} settled card(s) from ${path}${pruned.size > 0 ? ':' : '.'}`);
    for (const id of pruned) report(`  ${id}`);
    if (pruned.size > 0) {
      report(
        'A server could falsely report a card approved: if in doubt, check it through another server or a block ' +
          `explorer (${CLI} get <ID> --server <another server>${networkFlag(network)}).`,
      );
    }
  }
}

/**
 * Prints the server's answer to a sent card (escaped: it is the server's text) and keeps the signed
 * submission. A 202 proves nothing: a faulty or hostile server could announce the hash lock and
 * drop the aggregate, and with the file deleted the bond could no longer be saved through another
 * server (security-critic, G6 review 2026-11-15, Medium). So the file stays until `get` shows the
 * card approved (it then says the file may go) or the approval deadline has passed.
 */
function reportSent(
  result: { aggregateTransactionHash?: unknown },
  aggregateTransactionHash: string,
  approvalDeadlineUtc: string,
  submissionFile: string,
): void {
  console.log(displaySafe(JSON.stringify({ ...result, approvalDeadlineUtc }, null, 2)));
  const reported = result.aggregateTransactionHash;
  if (typeof reported !== 'string' || reported.toUpperCase() !== aggregateTransactionHash.toUpperCase()) {
    report(
      `WARNING: the server reported a different card ID than the one signed here (${aggregateTransactionHash}). ` +
        'Use the ID signed here, and check it with get, if possible through another server.',
    );
  }
  report(
    `The signed submission stays saved in ${submissionFile} (signatures only, no keys). Keep it until the card ` +
      `shows as approved through another server or a block explorer, or its approval deadline has passed. If the ` +
      `card is unknown, finish it ` +
      `without a new bond with: ${CLI} resubmit ${submissionFile}`,
  );
}

/** After a card is sent: the request to forward to the contacted station, and when to check (TODO-060). */
function reportApprovalNotice(
  aggregateTransactionHash: string,
  approvalDeadlineUtc: string,
  serverUrl: string,
  network: SymbolNetwork,
  qso?: QsoSummary,
): void {
  const lines = approvalNoticeLines({
    aggregateTransactionHash,
    approvalDeadlineUtc,
    serverUrl,
    defaultServerUrl: DEFAULT_SERVER_URL,
    network,
    sentAt: new Date(),
    cli: CLI,
    qso,
  });
  for (const line of lines) report(line);
}

async function runApprove(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash || positional.length !== 1) {
    throw new Error('approve requires exactly one <aggregateTransactionHash> (note: --yes takes no value)');
  }
  const assumeYes = flags.yes === 'true';
  const consentError = consentModeError({ what: 'approve', assumeYes, interactive: process.stdin.isTTY === true });
  if (consentError !== undefined) throw new Error(consentError);
  const cosignerPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'COSIGNER_PRIVATE_KEY',
    "Contacted station's private key",
  );

  const network = selectNetwork(flags);
  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const facade = getFacade(network);
  const cosigner = accountFromPrivateKey(facade, cosignerPrivateKey);
  report(`Approving as account ${accountAddress(facade, cosigner.keyPair.publicKey)}.`);

  // Never cosign blind: cosigning approves everything embedded in the aggregate (risk R9 / TODO-032).
  const pending = await getPendingQslCard(serverUrl, aggregateTransactionHash);
  const verification = verifyPendingQslCard({
    facade,
    aggregateTransactionHash,
    cosignerPublicKey: cosigner.keyPair.publicKey,
    fields: pending,
  });
  if (!verification.ok) {
    throw new Error(`Refusing to approve ${aggregateTransactionHash}: ${verification.reason}`);
  }
  let qslData: QslCardData;
  try {
    qslData = decodeQslMessageStrict(verification.message);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'undecodable';
    throw new Error(`Refusing to approve ${aggregateTransactionHash}: its QSL card data is invalid (${reason})`, {
      cause: error,
    });
  }

  // Same `any`-typed SDK return as in transactionBuilder.ts; a Symbol facade always yields an `Address`.
  const issuerAddress = (
    facade.network.publicKeyToAddress(new PublicKey(pending.signerPublicKey)) as Address
  ).toString();
  console.error(`QSL card ${aggregateTransactionHash}`);
  console.error(`Issued by account ${issuerAddress} (public key ${pending.signerPublicKey}).`);
  if (
    !(await reportCallsignAttestation(
      serverUrl,
      network,
      pending.signerPublicKey,
      qslData.fromCallsign,
      'fromCallsign',
      { timeMs: Date.now() },
    ))
  ) {
    console.error("Note: fromCallsign is the issuer's own claim; symqsl does not verify it belongs to that account.");
  }
  console.error(
    `Approve before ${networkTimestampToIso(facade, BigInt(pending.deadline))} (the card expires after that).`,
  );
  console.error(displaySafe(JSON.stringify(qslData, null, 2)));
  if (!assumeYes && !(await confirm('Approve this QSO? [y/N] '))) {
    throw new Error('Approval cancelled; nothing was signed or sent');
  }

  const cosignature = buildQslApprovalCosignature({ cosignerKeyPair: cosigner.keyPair, aggregateTransactionHash });
  await submitApproval(serverUrl, aggregateTransactionHash, cosignature, cosigner.keyPair);
  console.log(JSON.stringify({ aggregateTransactionHash, state: 'cosignature_submitted' }, null, 2));
}

async function confirm(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return isYes(await rl.question(prompt));
  } finally {
    rl.close();
  }
}

/**
 * Lists QSL cards waiting for this station's approval (TODO-040), so the contacted station doesn't
 * need each hash handed over out of band. Needs only the public key — nothing is signed. Every entry
 * gets the same rebuild-and-hash and strict-decode checks `approve` applies, and anything failing
 * them is reported as not approvable rather than shown as a card.
 */
async function runPending(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const publicKeyHex = flags['public-key'];
  if (!publicKeyHex || !/^[0-9a-fA-F]{64}$/.test(publicKeyHex)) {
    throw new Error(
      'pending requires --public-key <64-character hex>: your account PUBLIC key (never your private key)',
    );
  }
  const network = selectNetwork(flags);
  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const facade = getFacade(network);
  const publicKey = new PublicKey(publicKeyHex);
  const address = (facade.network.publicKeyToAddress(publicKey) as Address).toString();

  const { cards, truncated } = await listPendingQslCards(serverUrl, address);
  // Everything below comes from issuers or the server, so every line printed is escaped, newlines
  // included: each report is one line by design, and none may pass for further CLI output.
  const report = (line: string) => console.error(displaySafeLine(line, 1000));
  const approvable: {
    aggregateTransactionHash: string;
    issuerAddress: string;
    approveBeforeUtc: string;
    qslData: QslCardData;
  }[] = [];
  for (const card of cards) {
    if (typeof card.aggregateTransactionHash !== 'string' || !/^[0-9A-Fa-f]{64}$/.test(card.aggregateTransactionHash)) {
      report('An entry from the server has no well-formed card ID and was skipped.');
      continue;
    }
    if (typeof card.signerPublicKey === 'string' && card.signerPublicKey.toUpperCase() === publicKeyHex.toUpperCase())
      continue; // issued by this account
    const verification = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: card.aggregateTransactionHash,
      cosignerPublicKey: publicKey,
      fields: card,
    });
    if (!verification.ok) {
      report(`${card.aggregateTransactionHash}: NOT approvable (${verification.reason})`);
      continue;
    }
    try {
      const qslData = decodeQslMessageStrict(verification.message);
      approvable.push({
        aggregateTransactionHash: card.aggregateTransactionHash,
        issuerAddress: (facade.network.publicKeyToAddress(new PublicKey(card.signerPublicKey)) as Address).toString(),
        approveBeforeUtc: networkTimestampToIso(facade, BigInt(card.deadline)),
        qslData,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'undecodable';
      report(`${card.aggregateTransactionHash}: NOT approvable (its QSL card data is invalid: ${reason})`);
    }
  }
  if (truncated) {
    report(
      'WARNING: more pending transactions involve this account than were examined; this list may be ' +
        'incomplete. Ask issuers for the hash and run approve <hash> directly.',
    );
  }
  report("fromCallsign values are the issuers' own claims; symqsl does not verify them.");
  console.log(displaySafe(JSON.stringify(approvable, null, 2)));
}

/**
 * A pending card's approval deadline as ISO 8601 UTC, read from `GET /qsl/:hash/pending`, or why it
 * can't be (gone from the node's partial cache, a server on another network, a malformed value).
 * Display only: nothing is signed with it.
 */
async function pendingDeadline(
  serverUrl: string,
  aggregateTransactionHash: string,
  network: SymbolNetwork,
  params: Awaited<ReturnType<typeof getNetworkParams>>,
): Promise<{ readonly utc: string } | { readonly reason: string }> {
  try {
    const pending = await getPendingQslCard(serverUrl, aggregateTransactionHash);
    // Inside the try too: the server's pending JSON is unchecked, and a body such as `null` must not crash get.
    return pendingDeadlineUtc(params.network, network, pending.deadline, (timestamp) =>
      networkTimestampToIso(getFacade(network), timestamp),
    );
  } catch {
    return { reason: 'the server did not return it' };
  }
}

/** Converts a network timestamp (ms since the network's epoch) to an ISO 8601 UTC string. */
function networkTimestampToIso(facade: ReturnType<typeof getFacade>, timestamp: bigint): string {
  return facade.network.toDatetime(new NetworkTimestamp(timestamp)).toISOString();
}

/**
 * Claims a callsign for this account in the callsign directory (TODO-049, design study §3.3): a
 * public, self-asserted metadata entry on the station's own account, costing only a fee. Others see
 * it as unverified until third-party attestation exists.
 */
async function runClaim(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  if (positional.length !== 1) {
    throw new Error('claim requires exactly one <callsign> (note: --yes takes no value)');
  }
  const callsign = canonicalCallsign(positional[0]);
  const network = selectNetwork(flags);
  const limits = spendingLimitsFromFlags(flags);
  const assumeYes = flags.yes === 'true';
  const consentError = consentModeError({ what: 'claim', assumeYes, interactive: process.stdin.isTTY === true });
  if (consentError !== undefined) throw new Error(consentError);
  const params = await getNetworkParams(serverUrl);
  assertServerNetwork(params, network);
  if (!/^\d+$/.test(String(params.feeMultiplier))) throw new Error('Server returned an invalid feeMultiplier');
  const privateKey = await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', "Station's private key");
  const facade = getFacade(network);
  const account = accountFromPrivateKey(facade, privateKey);
  const ownPublicKey = account.keyPair.publicKey.toString().toUpperCase();

  const existing = await lookupCallsign(serverUrl, callsign);
  const { claims } = checkedClaims(facade, network, callsign, existing);
  if (claims.some((claim) => claim.publicKey === ownPublicKey)) {
    report(
      `The server reports that this account already claims ${callsign}; nothing to do. (A server could say so ` +
        "falsely; you can check the account's metadata on a node or explorer of your choice.)",
    );
    return;
  }
  // Every remaining claim belongs to another account (an own claim returned above).
  if (claims.length > 0) {
    report(
      `NOTE: ${callsign} is also claimed by other accounts; senders will see the claims as ambiguous and must ` +
        `pick a key themselves until one is attested:\n${describeClaims(claims)}`,
    );
  }

  const built = buildCallsignClaimTransaction({
    facade,
    keyPair: account.keyPair,
    network,
    callsign,
    feeMultiplier: BigInt(String(params.feeMultiplier)),
  });
  assertTotalFeeWithinLimit(built.fee, limits);
  // An unfunded account's claim is refused by the node (TODO-058 (2)); stop before asking.
  assertBalanceCovers(
    await getBalance(serverUrl, accountAddress(facade, account.keyPair.publicKey)),
    accountAddressHex(facade, account.keyPair.publicKey),
    built.fee,
    'the claim fee',
  );
  report(
    `Claim ${callsign} for account ${accountAddress(facade, account.keyPair.publicKey)} ` +
      `on ${network}, for a fee of up to ${formatXym(built.fee)}.`,
  );
  report('The claim is public and self-asserted: others will see it as unverified.');
  if (!assumeYes && !(await confirm('Publish this claim? [y/N] '))) {
    throw new Error('Cancelled; nothing was signed or sent');
  }
  const result = await submitCallsignClaim(serverUrl, built.payloadJson, account.keyPair);
  if (result.transactionHash !== built.hash) {
    throw new Error(
      `The server reported a different transaction hash than the claim built here (${built.hash}); ` +
        `check with: ${CLI} lookup ${callsign}`,
    );
  }
  console.log(displaySafe(JSON.stringify(result, null, 2)));
  // Announcing is not confirming: the node can still refuse the claim (in the TODO-002 run an
  // unfunded account's claim failed at once with Failure_Core_Insufficient_Balance, while this
  // reported only "announced"). Follow the transaction's status until it is confirmed or refused,
  // so a refusal shows its reason (TODO-054, TODO-058 (1)).
  report('Waiting for the claim to be confirmed (usually within a minute; Ctrl-C stops waiting, not the claim)...');
  // A property, not a `let`: TypeScript can't see the closure assign it, and would narrow a `let`.
  const latest: { outcome: AnnouncedOutcome } = { outcome: { kind: 'unknown' } };
  let settled: boolean;
  try {
    settled = await pollUntil(
      async () => {
        latest.outcome = announcedOutcome(
          await getTransactionStatus(serverUrl, built.hash, AbortSignal.timeout(CLAIM_WAIT_REQUEST_TIMEOUT_MS)),
        );
        return latest.outcome.kind === 'confirmed' || latest.outcome.kind === 'failed';
      },
      {
        attempts: CLAIM_WAIT_ATTEMPTS,
        intervalMs: CLAIM_WAIT_INTERVAL_MS,
        // Stop at once when the server says it is busy, rather than adding to the load. (A 404 —
        // the node does not know the hash yet — is just "not yet", like any other failed poll.)
        isFatal: (error) => error instanceof SymqslApiError && error.status === 429,
      },
    );
  } catch (error) {
    if (!(error instanceof SymqslApiError && error.status === 429)) throw error;
    report(
      `The server is busy, so the claim's progress cannot be checked now; the claim itself was sent. ` +
        `Check later with: ${CLI} lookup ${callsign}`,
    );
    process.exitCode = 1;
    return;
  }
  // The server reports these; a hostile one could say either falsely, which the messages admit.
  const final = latest.outcome;
  if (settled && final.kind === 'confirmed') {
    report(
      `The server reports the claim confirmed. Check it with: ${CLI} lookup ${callsign} (or the account's ` +
        'metadata on a node or explorer of your choice).',
    );
    return;
  }
  if (settled && final.kind === 'failed') {
    const hint = failureHint(final.code);
    report(
      `The server reports that the node REFUSED the claim: ${final.code}${hint ? ` (${hint})` : ''}. A refused ` +
        `claim records nothing and costs no fee. Fix the cause and claim again (if in doubt, first check with: ` +
        `${CLI} lookup ${callsign}).`,
    );
    process.exitCode = 1;
    return;
  }
  report(
    `WARNING: the claim is not confirmed after ${(CLAIM_WAIT_ATTEMPTS * CLAIM_WAIT_INTERVAL_MS) / 60_000} minutes. ` +
      `It may still be on its way.\nCheck later with: ${CLI} lookup ${callsign}`,
  );
  process.exitCode = 1;
}

/**
 * How long `claim` waits for its claim to settle: 8 x 15 s, about four blocks' time. Each poll is
 * one read from the server's shared read budget.
 */
const CLAIM_WAIT_ATTEMPTS = 8;
const CLAIM_WAIT_INTERVAL_MS = 15_000;
/** A poll that has not answered by then counts as "not yet", so a stalled server cannot hang the wait. */
const CLAIM_WAIT_REQUEST_TIMEOUT_MS = 15_000;

/** Lists the accounts claiming a callsign (a `/` designator is reduced to the base callsign first). */
async function runLookup(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  if (positional.length !== 1) throw new Error('lookup requires exactly one <callsign>');
  const callsign = baseCallsign(positional[0]);
  if (callsign === undefined) {
    throw new Error(`Cannot tell the base callsign of "${positional[0]}"; give it without "/" designators`);
  }
  const network = selectNetwork(flags);
  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const result = await lookupCallsign(serverUrl, callsign);
  const { claims, rejected } = checkedClaims(getFacade(network), network, callsign, result);
  if (rejected > 0) report(`WARNING: ${rejected} entries from the server did not hold up and were ignored.`);
  if (result.truncated) report('WARNING: the list may be incomplete.');
  report('Every entry is an UNVERIFIED self-claim: anyone can claim any callsign.');
  console.log(
    displaySafe(
      JSON.stringify(
        { callsign, claims: claims.map((claim) => ({ ...claim, status: 'unverified-self-claim' })) },
        null,
        2,
      ),
    ),
  );
}

async function runRegister(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const privateKey = await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', 'Account private key');

  const network = selectNetwork(flags);
  const facade = getFacade(network);
  const account = accountFromPrivateKey(facade, privateKey);
  const publicKeyHex = account.keyPair.publicKey.toString();
  report(`Registering account ${accountAddress(facade, account.keyPair.publicKey)}.`);

  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const challenge = await registerAccountChallenge(serverUrl, publicKeyHex);
  // Never sign the server's bytes as they are: see registrationChallengeMessage (it also refuses a
  // malformed challengeId before it goes into the URL path).
  const signature = account.keyPair.sign(new TextEncoder().encode(registrationChallengeMessage(challenge)));
  const result = await confirmAccountChallenge(
    serverUrl,
    challenge.challengeId,
    Buffer.from(signature.bytes).toString('hex'),
  );
  console.log(JSON.stringify(result, null, 2));
}

/**
 * Prints whether `callsign` (as written on a card, `/` designators allowed) is attested for
 * `publicKey` at `at` by an attestor the user trusts (TODO-023, design study §3.7). Returns false
 * when nothing was checked (no trusted attestors, or no base callsign), so the caller can print its
 * usual "unverified" note instead. A failure to check only says so: it never fails the command.
 */
async function reportCallsignAttestation(
  serverUrl: string,
  network: SymbolNetwork,
  publicKey: string,
  callsign: unknown,
  label: string,
  at: { timeMs: number; height?: bigint },
): Promise<boolean> {
  const trusted = loadTrustedAttestors(trustedAttestorsPath(network));
  if (trusted.length === 0) return false;
  const base = typeof callsign === 'string' ? baseCallsign(callsign) : undefined;
  if (base === undefined) {
    report(`${label} ${quoted(callsign)}: its base callsign cannot be told, so it is not checked (UNVERIFIED).`);
    return true;
  }
  try {
    const check = await checkAttestations({
      serverUrl,
      facade: getFacade(network),
      network,
      stationPublicKey: publicKey,
      callsign: base,
      at,
      trusted,
    });
    report(`${label}: ${describeAttestation(base, check)}`);
  } catch (error) {
    report(
      `${label} ${base}: attestations could not be checked (${error instanceof Error ? error.message : 'error'}); UNVERIFIED.`,
    );
  }
  return true;
}

/**
 * The confirmation time (Unix ms) of an approved card, from the server-reported network timestamp;
 * undefined when missing, malformed or in the future.
 */
function confirmedAtMs(card: QslCardView, network: SymbolNetwork): number | undefined {
  const timestamp = card.confirmedAtTimestamp;
  if (timestamp === undefined || !/^\d{1,20}$/.test(timestamp)) return undefined;
  const timeMs = getFacade(network)
    .network.toDatetime(new NetworkTimestamp(BigInt(timestamp)))
    .getTime();
  return Number.isFinite(timeMs) && timeMs <= Date.now() ? timeMs : undefined;
}

/**
 * For an approved card, whether its callsigns were attested for the signing keys when the card was
 * confirmed (design study §3.7: judged at the confirmation's height and time).
 */
async function reportApprovedCardAttestations(
  serverUrl: string,
  network: SymbolNetwork,
  card: QslCardView,
): Promise<void> {
  if (
    card.state !== 'approved' ||
    !card.data ||
    card.issuerPublicKey === undefined ||
    card.approverPublicKey === undefined
  ) {
    return;
  }
  const height = card.confirmedAtHeight;
  const timeMs = confirmedAtMs(card, network);
  // A missing, malformed or future confirmation time can't be judged at: say so rather than nothing.
  if (height === undefined || !/^\d{1,20}$/.test(height) || timeMs === undefined) {
    if (loadTrustedAttestors(trustedAttestorsPath(network)).length > 0) {
      report(
        'The server gave no usable confirmation time, so attestations were not checked; the callsigns are UNVERIFIED.',
      );
    }
    return;
  }
  const at = { height: BigInt(height), timeMs };
  await reportCallsignAttestation(serverUrl, network, card.issuerPublicKey, card.data.fromCallsign, 'fromCallsign', at);
  await reportCallsignAttestation(serverUrl, network, card.approverPublicKey, card.data.toCallsign, 'toCallsign', at);
}

async function runGet(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash) {
    throw new Error('get requires <aggregateTransactionHash>');
  }
  const format = flags.format ?? 'json';
  if (format !== 'json' && format !== 'adif') {
    throw new Error(`--format must be "json" or "adif" (got "${format}")`);
  }
  const network = selectNetwork(flags);
  // A card is only evidence on the network the reader accepts: never report a testnet card while the
  // reader asked about mainnet (verification procedure §3.1, qa-critic TODO-044).
  const params = await getNetworkParams(serverUrl);
  assertServerNetwork(params, network);

  const card = await getQslCard(serverUrl, aggregateTransactionHash);
  // What a verifier must weigh, for an approved card (TODO-064). Checked before anything is printed;
  // problems go to stderr; the JSON output stays the server's view, escaped.
  let strict: ReturnType<typeof strictCardData> | undefined;
  if (card.state === 'approved') {
    // The card must say it is on the network the reader accepts (TODO-064 (6)).
    if (card.network !== network) {
      throw new Error(
        `The server reports this card on ${card.network === undefined ? 'no network' : quoted(card.network)}, but this command is for ${network}`,
      );
    }
    strict = strictCardData(card);
  }
  const strictProblem = strict !== undefined && 'problem' in strict ? strict.problem : undefined;
  const failedStrictWarning = (problem: string) =>
    `WARNING: ${problem}. symqsl's approve would not have shown this card as it is; do not accept it ` +
    'without checking the message bytes yourself (verification procedure §3.2).';
  // create names the file after the uppercase hash (symbol-sdk's Hash256.toString()).
  const savedSubmission = defaultSubmissionFileName(aggregateTransactionHash.toUpperCase());
  if (card.state === 'approved' && /^[0-9A-Fa-f]{64}$/.test(aggregateTransactionHash) && existsSync(savedSubmission)) {
    // Only the server says so: a hostile one could answer "approved" for a card it dropped (G6 round 2).
    report(
      `This server reports the card approved. Once that is confirmed through another server or a block explorer, ` +
        `${savedSubmission} is no longer needed and may be deleted.`,
    );
  }
  if (strict !== undefined) {
    if ('problem' in strict) {
      report(failedStrictWarning(strict.problem));
    } else {
      // Only about the strictly decoded data: a lenient reading is not what the card's bytes say.
      for (const note of cardVerificationNotes(strict.data, confirmedAtMs(card, network))) report(note);
    }
  }
  if (format === 'json') {
    if (card.state !== 'awaiting_approval') {
      // Escaped like pending's output: the card's text is the issuer's, read leniently (stays valid JSON).
      console.log(displaySafe(JSON.stringify(card, null, 2)));
      if (strictProblem === undefined) {
        await reportApprovedCardAttestations(serverUrl, network, card);
      } else {
        // Never an ATTESTED line for callsigns read leniently (security-critic, TODO-064); and repeat
        // the warning, which the JSON has scrolled away.
        report(
          `Attestations were not checked: the card failed the strict check. ${failedStrictWarning(strictProblem)}`,
        );
      }
      return;
    }
    // The rule is "the deadline decides" (user guide §6), so show it while the card is pending
    // (TODO-060). Best-effort and as the server reports it; failing to read it never fails `get`.
    const deadline = await pendingDeadline(serverUrl, aggregateTransactionHash, network, params);
    const shown = 'utc' in deadline ? { ...card, serverReportedApprovalDeadlineUtc: deadline.utc } : card;
    console.log(displaySafe(JSON.stringify(shown, null, 2)));
    report(
      'utc' in deadline
        ? `Awaiting approval until ${deadline.utc}, as reported by the server (the deadline create printed when it ` +
            'sent the card is the one to trust). After that it can never be confirmed, whatever this command shows.'
        : `Awaiting approval; the approval deadline could not be read (${deadline.reason}). It is in the output of ` +
            'the create that sent the card.',
    );
    return;
  }

  if (card.state !== 'approved' || strict === undefined) {
    throw new Error(
      `QSL card ${aggregateTransactionHash} is ${quoted(card.state)}, not approved — cannot export as ADIF yet`,
    );
  }
  // A log record must be what the card's bytes say under the approval rules, never a lenient reading
  // of them (TODO-064 (1)).
  if ('problem' in strict) {
    throw new Error(`Not exported as ADIF: ${strict.problem}`);
  }
  const data = strict.data;
  // The attestation judgment goes to stderr in ADIF mode too (TODO-064 (8)).
  await reportApprovedCardAttestations(serverUrl, network, card);
  const band = adifBandFor(data);
  if (band === undefined) {
    report(
      `WARNING: BAND is left out: ${shownValue(data.band)} is not an ADIF band (such as 40m) or a frequency ` +
        'that falls in one, and there is no usable frequencyMhz. Add the band in your logging software.',
    );
  } else {
    const frequencyBand = adifBandForFrequency(data.frequencyMhz);
    if (frequencyBand !== undefined && frequencyBand !== band) {
      report(
        `WARNING: the card's band (${band}) and its frequency (${shownValue(data.frequencyMhz)} MHz, in ` +
          `${frequencyBand}) disagree; your logging software may flag the record.`,
      );
    }
  }
  const leftOut = adifFieldsLeftOut(data);
  if (leftOut.length > 0) {
    report(
      `WARNING: ${leftOut.join(', ')} ${leftOut.length === 1 ? 'is' : 'are'} left out: ADIF (.adi) fields can only ` +
        'hold printable ASCII. The full card is in the JSON output (get without --format adif).',
    );
  }
  process.stdout.write(qslCardDataToAdifRecord(data));
}

/**
 * Third-party attestations (TODO-023, design study §3.4/§3.5):
 * - `attest create` (attestor): signs an attestation of a station's key for a callsign, written to
 *   a request file for the station.
 * - `attest cosign <file>` (station): checks the request rebuilds to exactly an attestation of its
 *   own account, shows it, and cosigns and sends it.
 * - `attest revoke` (attestor): sends a revocation transfer.
 * - `attest check <callsign>`: judges each account claiming the callsign against the trusted attestors.
 */
async function runAttest(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? DEFAULT_SERVER_URL;
  const network = selectNetwork(flags);
  const facade = getFacade(network);
  const [action, ...rest] = positional;
  switch (action) {
    case 'create': {
      const station = flags['station-public-key'];
      const callsign = flags.callsign;
      const validUntil = flags['valid-until'];
      const method = flags.method;
      if (!station || !callsign || !validUntil || !method) {
        throw new Error('attest create needs --station-public-key, --callsign, --valid-until and --method');
      }
      if (!/^[0-9a-fA-F]{64}$/.test(station)) throw new Error('--station-public-key must be 64 hex digits');
      const canonical = canonicalCallsign(callsign);
      canonicalUtcSeconds(validUntil, '--valid-until');
      if (Date.parse(validUntil) <= Date.now()) throw new Error('--valid-until must be in the future');
      const out = flags.out ?? `symqsl-attestation-${canonical}-${station.slice(0, 8).toUpperCase()}.json`;
      if (pathTaken(out)) throw new Error(`${out} already exists; choose another --out`);
      const limits = spendingLimitsFromFlags(flags);
      const params = await getNetworkParams(serverUrl);
      assertServerNetwork(params, network);
      if (!/^\d+$/.test(String(params.feeMultiplier))) throw new Error('Server returned an invalid feeMultiplier');
      const attestor = accountFromPrivateKey(
        facade,
        await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', "Attestor's private key"),
      );
      report(`Attesting as account ${accountAddress(facade, attestor.keyPair.publicKey)}.`);
      const request = buildAttestationRequest({
        facade,
        network,
        attestorKeyPair: attestor.keyPair,
        stationPublicKeyHex: station,
        callsign: canonical,
        method,
        validUntil,
        feeMultiplier: BigInt(String(params.feeMultiplier)),
      });
      // The fee is paid by the attestor (the aggregate's signer); check it like any other.
      assertTotalFeeWithinLimit(BigInt(request.fee), limits);
      writeFileSync(out, `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      report(
        `Wrote ${out}. Send it to the station; it must run "${CLI} attest cosign ${out}" within ` +
          `${ATTESTATION_DEADLINE_HOURS} hours (the transaction's deadline). The fee (up to ${formatXym(BigInt(request.fee))}) ` +
          'is paid from your account when it is confirmed.',
      );
      return;
    }
    case 'cosign': {
      const file = rest[0];
      if (!file || rest.length !== 1) throw new Error('attest cosign needs exactly one <attestation request file>');
      const assumeYes = flags.yes === 'true';
      const consentError = consentModeError({
        what: 'attest cosign',
        assumeYes,
        interactive: process.stdin.isTTY === true,
      });
      if (consentError !== undefined) throw new Error(consentError);
      const request = parseAttestationRequest(readFileSync(file, 'utf8'));
      assertServerNetwork(await getNetworkParams(serverUrl), network);
      const stationAccount = accountFromPrivateKey(
        facade,
        await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', "Station's private key"),
      );
      report(`Cosigning as account ${accountAddress(facade, stationAccount.keyPair.publicKey)}.`);
      const checked = checkAttestationRequest({
        facade,
        network,
        stationPublicKey: stationAccount.keyPair.publicKey,
        request,
      });
      if (!checked.ok) throw new Error(`Refusing to cosign ${file}: ${checked.reason}`);
      const deadline = BigInt(request.deadline);
      const now = BigInt(facade.now().timestamp);
      if (deadline <= now) {
        throw new Error(`${file} has expired (its deadline has passed); ask the attestor for a new one`);
      }
      // Beyond the network's 6h maxTransactionLifetime the node would refuse it anyway.
      if (deadline > now + 6n * 3_600_000n) {
        throw new Error(`${file} has a deadline more than 6 hours ahead, which the network refuses; ask for a new one`);
      }
      const attestorAddress = accountAddress(facade, new PublicKey(request.attestorPublicKey));
      report(`Attestor: account ${attestorAddress} (public key ${request.attestorPublicKey}).`);
      report(
        `It attests that your account is the station ${checked.attestation.callsign} until ` +
          `${checked.attestation.validUntil} (method: ${quoted(checked.attestation.method)}).`,
      );
      report(
        'Cosigning records this on your account and is your own consent to it; nothing else is in the ' +
          'transaction (checked), and the attestor pays the fee.',
      );
      if (!assumeYes && !(await confirm('Cosign this attestation? [y/N] '))) {
        throw new Error('Cancelled; nothing was signed or sent');
      }
      const payload = cosignAttestation(facade, checked, stationAccount.keyPair);
      const result = await submitAttestation(serverUrl, payload, stationAccount.keyPair);
      if (result.transactionHash !== checked.hash) {
        throw new Error(
          `The server reported a different transaction hash than the one cosigned here (${checked.hash})`,
        );
      }
      console.log(displaySafe(JSON.stringify(result, null, 2)));
      report(
        `Sent. Check it in a minute or two with: ${CLI} attest check ${checked.attestation.callsign}${networkFlag(network)}`,
      );
      return;
    }
    case 'revoke': {
      const station = flags['station-public-key'];
      const callsign = flags.callsign;
      if (!station || !callsign) throw new Error('attest revoke needs --station-public-key and --callsign');
      const effectiveFrom = flags['effective-from'] ?? `${new Date().toISOString().slice(0, 19)}Z`;
      canonicalUtcSeconds(effectiveFrom, '--effective-from');
      const assumeYes = flags.yes === 'true';
      const consentError = consentModeError({
        what: 'attest revoke',
        assumeYes,
        interactive: process.stdin.isTTY === true,
      });
      if (consentError !== undefined) throw new Error(consentError);
      const limits = spendingLimitsFromFlags(flags);
      const params = await getNetworkParams(serverUrl);
      assertServerNetwork(params, network);
      if (!/^\d+$/.test(String(params.feeMultiplier))) throw new Error('Server returned an invalid feeMultiplier');
      const attestor = accountFromPrivateKey(
        facade,
        await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', "Attestor's private key"),
      );
      report(`Revoking as account ${accountAddress(facade, attestor.keyPair.publicKey)}.`);
      const built = buildRevocationTransfer({
        facade,
        attestorKeyPair: attestor.keyPair,
        stationPublicKeyHex: station,
        revocation: { network, callsign: canonicalCallsign(callsign), effectiveFrom },
        feeMultiplier: BigInt(String(params.feeMultiplier)),
      });
      assertTotalFeeWithinLimit(built.fee, limits);
      report(
        `Revoke your attestations of ${canonicalCallsign(callsign)} for public key ${station.toUpperCase()} from ` +
          `${effectiveFrom} (at most 30 days before it is confirmed), for a fee of up to ${formatXym(built.fee)}. ` +
          'A revocation can not be undone.',
      );
      if (!assumeYes && !(await confirm('Send this revocation? [y/N] '))) {
        throw new Error('Cancelled; nothing was signed or sent');
      }
      const result = await submitRevocation(serverUrl, built.payloadJson, attestor.keyPair);
      console.log(displaySafe(JSON.stringify(result, null, 2)));
      return;
    }
    case 'check': {
      const raw = rest[0];
      if (!raw || rest.length !== 1) throw new Error('attest check needs exactly one <callsign>');
      const callsign = baseCallsign(raw);
      if (callsign === undefined) throw new Error(`Cannot tell the base callsign of "${raw}"`);
      assertServerNetwork(await getNetworkParams(serverUrl), network);
      const trusted = loadTrustedAttestors(trustedAttestorsPath(network));
      if (trusted.length === 0) {
        report(
          `You trust no attestors on ${network} yet; add one with: ${CLI} attestors add <public key> --name <name>`,
        );
      }
      const lookup = await lookupCallsign(serverUrl, callsign);
      const { claims, rejected } = checkedClaims(facade, network, callsign, lookup);
      if (rejected > 0) report(`WARNING: ${rejected} entries from the server did not hold up and were ignored.`);
      if (lookup.truncated) report('WARNING: the list of claims may be incomplete.');
      if (claims.length === 0) report(`No account claims ${callsign}.`);
      const rows = [];
      for (const claim of claims) {
        const check = await checkAttestations({
          serverUrl,
          facade,
          network,
          stationPublicKey: claim.publicKey,
          callsign,
          at: { timeMs: Date.now() },
          trusted,
        });
        rows.push({
          ...claim,
          status: check.attestedBy.length > 0 ? 'attested' : 'unverified-self-claim',
          attestedBy: check.attestedBy.map((by) => ({
            attestor: by.attestor.name,
            method: by.method,
            validUntil: by.validUntil,
          })),
          ...(check.revoked.length > 0 ? { revokedBy: check.revoked.map((r) => r.attestor.name) } : {}),
          ...(check.unknown.length > 0 ? { notChecked: check.unknown.map((a) => a.name) } : {}),
        });
      }
      console.log(displaySafe(JSON.stringify({ callsign, claims: rows }, null, 2)));
      return;
    }
    default:
      throw new Error('attest needs one of: create, cosign <file>, revoke, check <callsign>');
  }
}

/** The attestors this user trusts (TODO-023): `attestors list | add <public key> --name <n> [--cutoff-height <h>] | remove <public key>`. */
function runAttestors(positional: string[], flags: Record<string, string>): void {
  const network = selectNetwork(flags);
  const path = trustedAttestorsPath(network);
  const [action, key] = positional;
  switch (action ?? 'list') {
    case 'list':
      console.log(
        displaySafe(
          JSON.stringify(
            loadTrustedAttestors(path).map((attestor) => ({
              ...attestor,
              cutoffHeight: attestor.cutoffHeight?.toString(),
            })),
            null,
            2,
          ),
        ),
      );
      return;
    case 'add': {
      if (!key || !flags.name) throw new Error('attestors add needs <public key> and --name <name>');
      const cutoff = flags['cutoff-height'];
      if (cutoff !== undefined && !/^\d{1,20}$/.test(cutoff)) throw new Error('--cutoff-height must be a block height');
      trustAttestor(path, {
        publicKey: key,
        name: flags.name,
        ...(cutoff === undefined ? {} : { cutoffHeight: BigInt(cutoff) }),
      });
      report(
        `Trusting ${quoted(flags.name)} (${key.toUpperCase()}) on ${network}: its attestations now make callsigns ` +
          'ATTESTED for you. Only trust a key you got from the attestor itself.' +
          (cutoff === undefined ? '' : ` Its attestations and revocations after height ${cutoff} are ignored.`),
      );
      return;
    }
    case 'remove':
      if (!key) throw new Error('attestors remove needs <public key>');
      report(distrustAttestor(path, key) ? 'Removed.' : 'That attestor was not trusted.');
      return;
    default:
      throw new Error(
        'attestors needs one of: list, add <public key> --name <name> [--cutoff-height <h>], remove <public key>',
      );
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  if (flags.yes !== undefined && command !== 'approve' && command !== 'claim' && command !== 'attest') {
    throw new Error('--yes is only valid for approve, claim and attest (create always enforces its spending limits)');
  }
  if (flags.ics !== undefined && command !== 'create' && command !== 'resubmit') {
    throw new Error('--ics is only valid for create and resubmit');
  }
  if (flags.prune !== undefined && command !== 'outbox') {
    throw new Error('--prune is only valid for outbox');
  }
  if (flags['expect-account'] !== undefined && command !== 'create') {
    throw new Error('--expect-account is only valid for create');
  }
  if (flags['accept-unverified'] !== undefined && command !== 'create') {
    throw new Error('--accept-unverified is only valid for create (with --to-callsign)');
  }

  switch (command) {
    case 'create':
      return runCreate(flags);
    case 'resubmit':
      return runResubmit(positional, flags);
    case 'approve':
      return runApprove(positional, flags);
    case 'get':
      return runGet(positional, flags);
    case 'register':
      return runRegister(flags);
    case 'pending':
      return runPending(flags);
    case 'claim':
      return runClaim(positional, flags);
    case 'lookup':
      return runLookup(positional, flags);
    case 'outbox':
      return runOutbox(flags);
    case 'attest':
      return runAttest(positional, flags);
    case 'attestors':
      return runAttestors(positional, flags);
    default:
      console.error(
        'Usage:\n' +
          `  ${CLI} create (--qsl-data <file.json> | --adif-file <file.adi> [--from-callsign <call>])\n` +
          '      (--recipient-public-key <hex> | --to-callsign <callsign> [--accept-unverified])\n' +
          '      [--key-env NAME] [--server <url>]\n' +
          '      [--max-fee-xym <xym>] [--max-hash-lock-xym <xym>]\n' +
          '      [--max-hash-lock-duration-blocks <n>] [--min-hash-lock-duration-blocks <n>]\n' +
          '      [--submission-file <path>] [--expect-account <address>] [--ics <file.ics>]\n' +
          `  ${CLI} resubmit <submission file> [--key-env NAME] [--server <url>] [--ics <file.ics>]\n` +
          `  ${CLI} outbox [--prune] [--server <url>]\n` +
          `  ${CLI} attest create --station-public-key <hex> --callsign <call> --valid-until <UTC> --method <text> [--out <file>]\n` +
          `  ${CLI} attest cosign <request file> [--yes]\n` +
          `  ${CLI} attest revoke --station-public-key <hex> --callsign <call> [--effective-from <UTC>] [--yes]\n` +
          `  ${CLI} attest check <callsign>\n` +
          `  ${CLI} attestors [list | add <public key> --name <name> [--cutoff-height <h>] | remove <public key>]\n` +
          `  ${CLI} approve <aggregateTransactionHash> [--key-env NAME] [--server <url>] [--yes]\n` +
          `  ${CLI} get <aggregateTransactionHash> [--format json|adif] [--server <url>]\n` +
          `  ${CLI} register [--key-env NAME] [--server <url>]\n` +
          `  ${CLI} pending --public-key <your PUBLIC key hex> [--server <url>]\n` +
          `  ${CLI} claim <your callsign> [--key-env NAME] [--server <url>] [--max-fee-xym <xym>] [--yes]\n` +
          `  ${CLI} lookup <callsign> [--server <url>]\n` +
          '\nEvery command signs for testnet unless --network mainnet (or SYMQSL_NETWORK=mainnet) is given;\n' +
          "mainnet spends real XYM. The server's node must be on the same network, or the command stops.\n" +
          '\nAfter sending, `create` prints a request to forward to the contacted station (card ID, deadline,\n' +
          'approve command) and when to check on the card. The card expires, and its bond is forfeited, unless\n' +
          'it is approved before the deadline; `get` shows the deadline while the card awaits approval.\n' +
          '\n`create` and `resubmit` record each sent card in your outbox; `outbox` shows their states and when\n' +
          'to check them, `outbox --prune` drops the approved and expired ones. --ics writes calendar reminders\n' +
          'for the two check times.\n' +
          '\n`create` saves the signed submission (signatures only, no keys) before sending it and keeps it:\n' +
          'a reply from the server proves nothing. If the card is not on the chain (the relay failed after the\n' +
          'hash lock was locked), `resubmit <file>` completes it without a new bond (until 1h before the\n' +
          'approval deadline). Delete the file only after the deadline, or once the card shows as approved\n' +
          'through another server or a block explorer.\n' +
          '\nPrivate keys are never passed as arguments: set them via the environment variable named by\n' +
          '--key-env (default SENDER_PRIVATE_KEY / COSIGNER_PRIVATE_KEY), or leave it unset to be prompted.\n' +
          '\n--adif-file must contain exactly one QSO record; --from-callsign fills in STATION_CALLSIGN\n' +
          'when the ADIF record omits it. --format adif on `get` only works once the card is approved.\n' +
          '\n`create` and `claim` first check the account can pay (as the server reports its balance).\n' +
          'On mainnet, `create` with a key from the environment asks you to confirm the signing account, or\n' +
          'needs --expect-account <that address> where there is no terminal to ask on.\n' +
          '\n`create` refuses to submit if the server-supplied parameters would exceed its spending limits\n' +
          '(defaults: 1 XYM total fees, 10 XYM hash lock, lock duration 1440-5760 blocks); relax them with\n' +
          'the --max-*/--min-* flags only for a server you trust.\n' +
          '\n`approve` first checks the pending card is exactly a QSL card addressed to your account (nothing\n' +
          'else embedded, e.g. no transfer of your funds), shows the QSO, and asks before signing;\n' +
          '--yes skips the question (the check itself always runs).\n' +
          '\n`pending` lists cards waiting for your approval (only the public key is needed; nothing is\n' +
          'signed). Each is checked the same way approve checks it; anything failing is reported, not listed.\n' +
          'It is best-effort (a busy account may see a truncation warning); approve <hash> always works.\n' +
          '\n`claim` publishes your callsign on your own account so others can address cards to you with\n' +
          '--to-callsign (costs a fee only; it waits until the claim is confirmed, or shows why the node\n' +
          'refused it). `lookup` lists the accounts claiming a callsign. A claim is\n' +
          'self-asserted: anyone can claim any callsign, so create --to-callsign shows the key it resolves\n' +
          'to as UNVERIFIED and uses it only after you confirm (or with --accept-unverified); it refuses\n' +
          'when several accounts claim the callsign, and when the key differs from one you accepted (check\n' +
          'with the station, then pass it with --recipient-public-key together with --to-callsign; it is then\n' +
          'recorded as the new key once sent). On mainnet, --accept-unverified only\n' +
          're-uses a key you accepted before; a first use needs your interactive yes.\n' +
          '\n`attest` handles third-party attestations of a callsign claim: an attestor (a club, an award\n' +
          'manager...) signs one for a station, the station checks and cosigns it. A claim counts as\n' +
          'ATTESTED only for attestors you trust (`attestors add`); create --to-callsign then uses it without\n' +
          'asking, and approve/get show it. Without trusted attestors every claim stays unverified.\n' +
          '\n`register` activates a free-tier account registry entry for a public key (optional — an\n' +
          'unregistered key already gets the free-tier default rate limit; register is only needed ahead\n' +
          'of a future higher-quota tier).',
      );
      process.exitCode = 1;
  }
}

/** The longest error message printed in full. */
const MAX_ERROR_LENGTH = 4000;

main().catch((error: unknown) => {
  // Error text can carry issuer-, server- or node-controlled content (an unknown field name from a
  // pending card's message, a JSON parser excerpt, an HTTP error body), so it gets the same escaping
  // as the QSO display before reaching the terminal (security-critic finding, TODO-032 round 2).
  // Untrusted parts are already one line each where they enter a message (server error bodies,
  // TODO-035 (5)); our own messages may span lines on purpose. The whole is still cut short.
  console.error(displaySafe(cutShort(error instanceof Error ? error.message : String(error), MAX_ERROR_LENGTH)));
  process.exitCode = 1;
});
