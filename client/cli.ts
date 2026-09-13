#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import type { QslCardData } from '../src/qsl/types.js';
import { getNetworkParams, getQslCard, submitApproval, submitQslCard } from './apiClient.js';
import { getFacade } from './facade.js';
import { readPrivateKey } from './keyInput.js';
import { accountFromPrivateKey, buildHashLockTransaction, buildQslAggregateBonded, buildQslApprovalCosignature } from './transactionBuilder.js';

const MICRO_XYM_PER_XYM = 1_000_000n;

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

async function runCreate(flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const qslDataPath = flags['qsl-data'];
  const recipientPublicKey = flags['recipient-public-key'];
  if (!qslDataPath || !recipientPublicKey) {
    throw new Error('create requires --qsl-data <file.json> and --recipient-public-key <hex>');
  }
  const qslData = JSON.parse(readFileSync(qslDataPath, 'utf8')) as QslCardData;
  const senderPrivateKey = await readPrivateKey(flags['key-env'] ?? 'SENDER_PRIVATE_KEY', "Issuing station's private key");

  const params = await getNetworkParams(serverUrl);
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);

  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipientPublicKey,
    qslData,
    feeMultiplier: BigInt(params.feeMultiplier),
  });
  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId: BigInt(params.currencyMosaicId),
    lockedAmountMicroXym: BigInt(Math.round(params.hashLockAmountXym * Number(MICRO_XYM_PER_XYM))),
    durationBlocks: BigInt(params.hashLockDurationBlocks),
    feeMultiplier: BigInt(params.feeMultiplier),
  });

  const result = await submitQslCard(serverUrl, {
    signedHashLockPayload: hashLock.payloadJson,
    signedAggregatePayload: aggregate.payloadJson,
    aggregateTransactionHash: aggregate.hash,
    hashLockTransactionHash: hashLock.hash,
  });
  console.log(JSON.stringify(result, null, 2));
}

async function runApprove(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash) {
    throw new Error('approve requires <aggregateTransactionHash>');
  }
  const cosignerPrivateKey = await readPrivateKey(flags['key-env'] ?? 'COSIGNER_PRIVATE_KEY', "Contacted station's private key");

  const facade = getFacade();
  const cosigner = accountFromPrivateKey(facade, cosignerPrivateKey);
  const cosignature = buildQslApprovalCosignature({ cosignerKeyPair: cosigner.keyPair, aggregateTransactionHash });

  await submitApproval(serverUrl, aggregateTransactionHash, cosignature);
  console.log(JSON.stringify({ aggregateTransactionHash, state: 'cosignature_submitted' }, null, 2));
}

async function runGet(positional: string[], flags: Record<string, string>): Promise<void> {
  const serverUrl = flags.server ?? process.env.SYMQSL_SERVER_URL ?? 'http://localhost:3000';
  const aggregateTransactionHash = positional[0];
  if (!aggregateTransactionHash) {
    throw new Error('get requires <aggregateTransactionHash>');
  }
  console.log(JSON.stringify(await getQslCard(serverUrl, aggregateTransactionHash), null, 2));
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
    default:
      console.error(
        'Usage:\n' +
          '  npm run client -- create --qsl-data <file.json> --recipient-public-key <hex> [--key-env NAME] [--server <url>]\n' +
          '  npm run client -- approve <aggregateTransactionHash> [--key-env NAME] [--server <url>]\n' +
          '  npm run client -- get <aggregateTransactionHash> [--server <url>]\n' +
          '\nPrivate keys are never passed as arguments: set them via the environment variable named by\n' +
          '--key-env (default SENDER_PRIVATE_KEY / COSIGNER_PRIVATE_KEY), or leave it unset to be prompted.',
      );
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
