// Every key and signature goes through a facade: make sure symbol-sdk uses its JavaScript Ed25519
// here too, not only when cli.ts is the entry point (TODO-080).
import './ed25519Backend.js';
import { SymbolFacade } from 'symbol-sdk/symbol';

export type SymbolNetwork = 'mainnet' | 'testnet';

// A facade only encodes network constants (identifier, generation hash seed, epoch time) and
// transaction-building rules; it holds no state tied to a particular node, so one shared
// instance per network is all any part of the app needs.
const facades = new Map<SymbolNetwork, SymbolFacade>();

/** The facade for `network` (default testnet, symqsl's default network; mainnet only when chosen explicitly). */
export function getFacade(network: SymbolNetwork = 'testnet'): SymbolFacade {
  let facade = facades.get(network);
  if (facade === undefined) {
    facade = new SymbolFacade(network);
    facades.set(network, facade);
  }
  return facade;
}
