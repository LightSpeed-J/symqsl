// Shared by the read-only commands (TODO-066, design study §5.1, internal design §6.11): the commands
// in client/commands/ compute and return structured results and never print; client/cli.ts formats
// them, and a later MCP mode will reuse them. Nothing under client/commands/ reads a key or signs.
import { NetworkTimestamp } from 'symbol-sdk/symbol';
import { getNetworkParams, type NetworkParams } from '../apiClient.js';
import { getFacade, type SymbolNetwork } from '../facade.js';
import { assertServerNetwork } from '../spendingLimits.js';

declare const checkedServer: unique symbol;

/**
 * A symqsl server whose node was found on the network the user chose. Only {@link checkServer}
 * makes one, and every command calls {@link assertFreshCheck} on it first: an object built or
 * copied any other way (a cast, a spread) is refused at runtime — not at compile time — and so is
 * a check older than the `maxAgeMs` it was made with (TODO-064 (7)).
 */
export interface CheckedServer {
  readonly serverUrl: string;
  readonly network: SymbolNetwork;
  readonly params: NetworkParams;
  /** When the network was checked (Unix ms). */
  readonly checkedAtMs: number;
  /** How long after `checkedAtMs` commands still accept this check. */
  readonly maxAgeMs: number;
  readonly [checkedServer]: true;
}

/**
 * The default age limit, for one CLI command: long enough for its own requests one after another
 * (each bounded by apiClient's timeouts, up to 180s for the slow reads). The MCP mode must instead
 * check on every tool call and pass `maxAgeMs` of at most 60s (design study D4, external design §6.2):
 * a check made for one call must not stand for the next.
 */
export const CLI_CHECK_MAX_AGE_MS = 5 * 60_000;

/** The CheckedServer objects checkServer made: the only ones commands accept. */
const issued = new WeakSet<object>();

/**
 * Reads the server's `GET /network/params` and refuses a server whose node is on another network
 * than `network`, or that does not say which (never assumed to be testnet).
 */
export async function checkServer(
  serverUrl: string,
  network: SymbolNetwork,
  options: { maxAgeMs?: number } = {},
): Promise<CheckedServer> {
  const maxAgeMs = options.maxAgeMs ?? CLI_CHECK_MAX_AGE_MS;
  // NaN or Infinity would make the check never expire.
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || maxAgeMs > CLI_CHECK_MAX_AGE_MS) {
    throw new Error(`Internal error: maxAgeMs must be a number of ms in 1..${CLI_CHECK_MAX_AGE_MS}`);
  }
  const params = await getNetworkParams(serverUrl);
  assertServerNetwork(params, network);
  // Frozen through `params` too: nothing may change what was checked.
  const server = Object.freeze({
    serverUrl,
    network,
    params: Object.freeze({ ...params }),
    checkedAtMs: Date.now(),
    maxAgeMs,
  }) as CheckedServer;
  issued.add(server);
  return server;
}

/** Refuses a CheckedServer that checkServer did not make, or whose check is too old. */
export function assertFreshCheck(server: CheckedServer, nowMs: number = Date.now()): void {
  if (!issued.has(server)) {
    throw new Error("Internal error: the server's network was not checked (use checkServer)");
  }
  if (nowMs - server.checkedAtMs > server.maxAgeMs) {
    throw new Error("Internal error: the server's network check is too old; check it again (checkServer)");
  }
}

/** Converts a network timestamp (ms since the network's epoch) to an ISO 8601 UTC string. */
export function networkTimestampToIso(facade: ReturnType<typeof getFacade>, timestamp: bigint): string {
  return facade.network.toDatetime(new NetworkTimestamp(timestamp)).toISOString();
}
