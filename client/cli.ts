#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import type { QslCardData } from '../src/qsl/types.js';
import { parseAdifRecords, qslCardDataFromAdifRecord, qslCardDataToAdifRecord } from './adif.js';
import {
  confirmAccountChallenge,
  getNetworkParams,
  getQslCard,
  registerAccountChallenge,
  SymqslApiError,
  submitApproval,
  submitQslCard,
} from './apiClient.js';
import { getFacade } from './facade.js';
import { readPrivateKey } from './keyInput.js';
import { assertTotalFeeWithinLimit, checkNetworkParams, spendingLimitsFromFlags } from './spendingLimits.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
  buildQslApprovalCosignature,
} from './transactionBuilder.js';

function parseArgs(args: string[]): { flags: Record<string, string>; positional: string[] } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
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
    return JSON.parse(readFileSync(qslDataPath, 'utf8')) as QslCardData;
  }

  const records = parseAdifRecords(readFileSync(adifFilePath, 'utf8'));
  if (records.length !== 1) {
    throw new Error(
      `--adif-file must contain exactly one QSO record (found ${records.length}); symqsl does not support batch creation`,
    );
  }
  return qslCardDataFromAdifRecord(records[0], { fromCallsign: flags['from-callsign'] });
}

async function runCreate(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const recipientPublicKey = flags['recipient-public-key'];
  if (!recipientPublicKey) {
    throw new Error('create requires --recipient-public-key <hex>');
  }
  const qslData = loadQslData(flags);
  const limits = spendingLimitsFromFlags(flags);
  const senderPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'SENDER_PRIVATE_KEY',
    "Issuing station's private key",
  );

  const params = checkNetworkParams(await getNetworkParams(serverUrl), limits);
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);

  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipientPublicKey,
    qslData,
    feeMultiplier: params.feeMultiplier,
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

  let result;
  try {
    result = await submitQslCard(
      serverUrl,
      {
        signedHashLockPayload: hashLock.payloadJson,
        signedAggregatePayload: aggregate.payloadJson,
        aggregateTransactionHash: aggregate.hash,
        hashLockTransactionHash: hashLock.hash,
      },
      sender.keyPair,
    );
  } catch (error) {
    // 409: the server is already relaying this exact submission (e.g. a retried request). Not a
    // failure of the card itself — point the user at its status instead.
    if (error instanceof SymqslApiError && error.status === 409) {
      throw new Error(
        `This QSL card is already being submitted; check its status with: npm run client -- get ${aggregate.hash}`,
        { cause: error },
      );
    }
    throw error;
  }
  console.log(JSON.stringify(result, null, 2));
}

async function runApprove(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash) {
    throw new Error('approve requires <aggregateTransactionHash>');
  }
  const cosignerPrivateKey = await readPrivateKey(
    flags['key-env'] ?? 'COSIGNER_PRIVATE_KEY',
    "Contacted station's private key",
  );

  const facade = getFacade();
  const cosigner = accountFromPrivateKey(facade, cosignerPrivateKey);
  const cosignature = buildQslApprovalCosignature({ cosignerKeyPair: cosigner.keyPair, aggregateTransactionHash });

  await submitApproval(serverUrl, aggregateTransactionHash, cosignature, cosigner.keyPair);
  console.log(JSON.stringify({ aggregateTransactionHash, state: 'cosignature_submitted' }, null, 2));
}

async function runRegister(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const privateKey = await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', 'Account private key');

  const facade = getFacade();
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

  switch (command) {
    case 'create':
      return runCreate(flags);
    case 'approve':
      return runApprove(positional, flags);
    case 'get':
      return runGet(positional, flags);
    case 'register':
      return runRegister(flags);
    default:
      console.error(
        'Usage:\n' +
          '  npm run client -- create (--qsl-data <file.json> | --adif-file <file.adi> [--from-callsign <call>])\n' +
          '                            --recipient-public-key <hex> [--key-env NAME] [--server <url>]\n' +
          '                            [--max-fee-xym <xym>] [--max-hash-lock-xym <xym>]\n' +
          '                            [--max-hash-lock-duration-blocks <n>] [--min-hash-lock-duration-blocks <n>]\n' +
          '  npm run client -- approve <aggregateTransactionHash> [--key-env NAME] [--server <url>]\n' +
          '  npm run client -- get <aggregateTransactionHash> [--format json|adif] [--server <url>]\n' +
          '  npm run client -- register [--key-env NAME] [--server <url>]\n' +
          '\nPrivate keys are never passed as arguments: set them via the environment variable named by\n' +
          '--key-env (default SENDER_PRIVATE_KEY / COSIGNER_PRIVATE_KEY), or leave it unset to be prompted.\n' +
          '\n--adif-file must contain exactly one QSO record; --from-callsign fills in STATION_CALLSIGN\n' +
          'when the ADIF record omits it. --format adif on `get` only works once the card is approved.\n' +
          '\n`create` refuses to submit if the server-supplied parameters would exceed its spending limits\n' +
          '(defaults: 1 XYM total fees, 10 XYM hash lock, lock duration 1440-5760 blocks); relax them with\n' +
          'the --max-*/--min-* flags only for a server you trust.\n' +
          '\n`register` activates a free-tier account registry entry for a public key (optional — an\n' +
          'unregistered key already gets the free-tier default rate limit; register is only needed ahead\n' +
          'of a future higher-quota tier).',
      );
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
