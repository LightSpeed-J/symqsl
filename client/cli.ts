#!/usr/bin/env node
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { PublicKey } from 'symbol-sdk';
import { NetworkTimestamp } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { assertApprovableQslCardData, assertQslMessageFits, decodeQslMessageStrict } from '../src/qsl/message.js';
import { displaySafe } from './displaySafe.js';
import type { QslCardData } from '../src/qsl/types.js';
import { parseAdifRecords, qslCardDataFromAdifRecord, qslCardDataToAdifRecord } from './adif.js';
import {
  confirmAccountChallenge,
  getNetworkParams,
  getPendingQslCard,
  getQslCard,
  listPendingQslCards,
  registerAccountChallenge,
  SymqslApiError,
  submitApproval,
  submitQslCard,
} from './apiClient.js';
import { getFacade, type SymbolNetwork } from './facade.js';
import {
  defaultSubmissionFileName,
  parseSavedSubmission,
  serializeSavedSubmission,
  type SavedSubmission,
} from './submissionFile.js';
import { readPrivateKey } from './keyInput.js';
import {
  assertServerNetwork,
  assertTotalFeeWithinLimit,
  checkNetworkParams,
  spendingLimitsFromFlags,
} from './spendingLimits.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
  approvalWindowHours,
  buildQslApprovalCosignature,
  verifyPendingQslCard,
} from './transactionBuilder.js';

/**
 * The command prefix the CLI suggests in its hints: `npm run client --` from a repository checkout
 * (npm sets `npm_lifecycle_event`), otherwise `npx --no-install symqsl` for the standalone package.
 * `--no-install` matters: until the npm name `symqsl` is claimed (TODO-052), a bare `npx symqsl`
 * would fetch whatever a third party published under that name, next to the user's private key.
 */
const CLI = process.env.npm_lifecycle_event === 'client' ? 'npm run client --' : 'npx --no-install symqsl';

/** Flags that take no value. */
const BOOLEAN_FLAGS = new Set(['yes']);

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
    return checkedForApproval(JSON.parse(readFileSync(qslDataPath, 'utf8')));
  }

  const records = parseAdifRecords(readFileSync(adifFilePath, 'utf8'));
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

async function runCreate(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const recipientPublicKey = flags['recipient-public-key'];
  if (!recipientPublicKey) {
    throw new Error('create requires --recipient-public-key <hex>');
  }
  const network = selectNetwork(flags);
  const qslData = loadQslData(flags);
  const limits = spendingLimitsFromFlags(flags);
  const senderPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'SENDER_PRIVATE_KEY',
    "Issuing station's private key",
  );

  const params = checkNetworkParams(await getNetworkParams(serverUrl), limits, network);
  try {
    assertQslMessageFits(qslData, params.maxMessageSize);
  } catch (error) {
    throw new Error(`QSL card data is too large: ${error instanceof Error ? error.message : 'invalid'}`, {
      cause: error,
    });
  }
  const facade = getFacade(network);
  const sender = accountFromPrivateKey(facade, senderPrivateKey);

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
  // a new bond (TODO-036). They hold signatures, not keys. Removed again once the relay succeeds.
  const submissionFile = flags['submission-file'] ?? defaultSubmissionFileName(aggregate.hash);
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
  }
  rmSync(submissionFile, { force: true });
  console.log(JSON.stringify({ ...result, approvalDeadlineUtc }, null, 2));
  console.error(
    `Ask the contacted station to approve before ${approvalDeadlineUtc} (about ${approvalHours}h); after that the card ` +
      `expires and the hash lock bond is forfeited. They can find it with: ${CLI} pending --public-key <theirs>`,
  );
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
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const submissionFile = positional[0];
  if (!submissionFile || positional.length !== 1) {
    throw new Error('resubmit requires exactly one <submission file> (as saved by create)');
  }
  const saved = parseSavedSubmission(readFileSync(submissionFile, 'utf8'), submissionFile);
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
  const sender = accountFromPrivateKey(getFacade(saved.network), senderPrivateKey);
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
  rmSync(submissionFile, { force: true });
  console.log(JSON.stringify({ ...result, approvalDeadlineUtc: saved.approvalDeadlineUtc }, null, 2));
}

async function runApprove(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash || positional.length !== 1) {
    throw new Error('approve requires exactly one <aggregateTransactionHash> (note: --yes takes no value)');
  }
  const assumeYes = flags.yes === 'true';
  if (!assumeYes && !process.stdin.isTTY) {
    throw new Error('approve needs an interactive terminal to confirm the QSO, or --yes to skip confirmation');
  }
  const cosignerPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'COSIGNER_PRIVATE_KEY',
    "Contacted station's private key",
  );

  const network = selectNetwork(flags);
  assertServerNetwork(await getNetworkParams(serverUrl), network);
  const facade = getFacade(network);
  const cosigner = accountFromPrivateKey(facade, cosignerPrivateKey);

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
  console.error("Note: fromCallsign is the issuer's own claim; symqsl does not verify it belongs to that account.");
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
    return /^y(?:es)?$/i.test((await rl.question(prompt)).trim());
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
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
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
  // Everything below comes from issuers or the server, so every line printed is escaped.
  const report = (line: string) => console.error(displaySafe(line));
  const approvable: {
    aggregateTransactionHash: string;
    issuerAddress: string;
    approveBeforeUtc: string;
    qslData: QslCardData;
  }[] = [];
  for (const card of cards) {
    if (card.signerPublicKey.toUpperCase() === publicKeyHex.toUpperCase()) continue; // issued by this account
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

/** Converts a network timestamp (ms since the network's epoch) to an ISO 8601 UTC string. */
function networkTimestampToIso(facade: ReturnType<typeof getFacade>, timestamp: bigint): string {
  return facade.network.toDatetime(new NetworkTimestamp(timestamp)).toISOString();
}

async function runRegister(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const privateKey = await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', 'Account private key');

  const facade = getFacade(selectNetwork(flags));
  const account = accountFromPrivateKey(facade, privateKey);
  const publicKeyHex = account.keyPair.publicKey.toString();

  const challenge = await registerAccountChallenge(serverUrl, publicKeyHex);
  const signature = account.keyPair.sign(new TextEncoder().encode(challenge.nonce));
  const result = await confirmAccountChallenge(
    serverUrl,
    challenge.challengeId,
    Buffer.from(signature.bytes).toString('hex'),
  );
  console.log(JSON.stringify(result, null, 2));
}

async function runGet(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash) {
    throw new Error('get requires <aggregateTransactionHash>');
  }
  const format = flags.format ?? 'json';
  if (format !== 'json' && format !== 'adif') {
    throw new Error(`--format must be "json" or "adif" (got "${format}")`);
  }

  const card = await getQslCard(serverUrl, aggregateTransactionHash);
  if (format === 'json') {
    console.log(JSON.stringify(card, null, 2));
    return;
  }

  if (!card.data) {
    throw new Error(
      `QSL card ${aggregateTransactionHash} is "${card.state}", not approved — cannot export as ADIF yet`,
    );
  }
  process.stdout.write(qslCardDataToAdifRecord(card.data));
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  if (flags.yes !== undefined && command !== 'approve') {
    throw new Error('--yes is only valid for approve (create always enforces its spending limits)');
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
    default:
      console.error(
        'Usage:\n' +
          `  ${CLI} create (--qsl-data <file.json> | --adif-file <file.adi> [--from-callsign <call>])\n` +
          '                            --recipient-public-key <hex> [--key-env NAME] [--server <url>]\n' +
          '                            [--max-fee-xym <xym>] [--max-hash-lock-xym <xym>]\n' +
          '                            [--max-hash-lock-duration-blocks <n>] [--min-hash-lock-duration-blocks <n>]\n' +
          '                            [--submission-file <path>]\n' +
          `  ${CLI} resubmit <submission file> [--key-env NAME] [--server <url>]\n` +
          `  ${CLI} approve <aggregateTransactionHash> [--key-env NAME] [--server <url>] [--yes]\n` +
          `  ${CLI} get <aggregateTransactionHash> [--format json|adif] [--server <url>]\n` +
          `  ${CLI} register [--key-env NAME] [--server <url>]\n` +
          `  ${CLI} pending --public-key <your PUBLIC key hex> [--server <url>]\n` +
          '\nEvery command signs for testnet unless --network mainnet (or SYMQSL_NETWORK=mainnet) is given;\n' +
          "mainnet spends real XYM. The server's node must be on the same network, or the command stops.\n" +
          '\n`create` saves the signed submission (signatures only, no keys) before sending it and deletes it\n' +
          'on success. If the relay fails after the hash lock was locked, `resubmit <file>` completes the card\n' +
          'without a new bond (until 1h before the approval deadline).\n' +
          '\nPrivate keys are never passed as arguments: set them via the environment variable named by\n' +
          '--key-env (default SENDER_PRIVATE_KEY / COSIGNER_PRIVATE_KEY), or leave it unset to be prompted.\n' +
          '\n--adif-file must contain exactly one QSO record; --from-callsign fills in STATION_CALLSIGN\n' +
          'when the ADIF record omits it. --format adif on `get` only works once the card is approved.\n' +
          '\n`create` refuses to submit if the server-supplied parameters would exceed its spending limits\n' +
          '(defaults: 1 XYM total fees, 10 XYM hash lock, lock duration 1440-5760 blocks); relax them with\n' +
          'the --max-*/--min-* flags only for a server you trust.\n' +
          '\n`approve` first checks the pending card is exactly a QSL card addressed to your account (nothing\n' +
          'else embedded, e.g. no transfer of your funds), shows the QSO, and asks before signing;\n' +
          '--yes skips the question (the check itself always runs).\n' +
          '\n`pending` lists cards waiting for your approval (only the public key is needed; nothing is\n' +
          'signed). Each is checked the same way approve checks it; anything failing is reported, not listed.\n' +
          'It is best-effort (a busy account may see a truncation warning); approve <hash> always works.\n' +
          '\n`register` activates a free-tier account registry entry for a public key (optional — an\n' +
          'unregistered key already gets the free-tier default rate limit; register is only needed ahead\n' +
          'of a future higher-quota tier).',
      );
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  // Error text can carry issuer-, server- or node-controlled content (an unknown field name from a
  // pending card's message, a JSON parser excerpt, an HTTP error body), so it gets the same escaping
  // as the QSO display before reaching the terminal (security-critic finding, TODO-032 round 2).
  console.error(displaySafe(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
