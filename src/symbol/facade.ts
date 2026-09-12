import { SymbolFacade } from 'symbol-sdk/symbol';

// A facade only encodes network constants (identifier, generation hash seed, epoch time) and
// transaction-building rules; it holds no state tied to a particular node, so one shared
// instance per network ('testnet' here) is all any part of the app needs.
let facade: SymbolFacade | undefined;

export function getFacade(): SymbolFacade {
  if (!facade) {
    facade = new SymbolFacade('testnet');
  }
  return facade;
}
