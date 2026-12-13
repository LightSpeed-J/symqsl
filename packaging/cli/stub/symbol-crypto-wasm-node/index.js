// symqsl's stand-in for symbol-crypto-wasm-node 0.1.1, bundled in the standalone CLI package in place
// of the upstream package, which declares no license and so is not redistributed (TODO-068 (6),
// decision log 2026-12-13). symbol-sdk imports these names statically (src/impl/ed25519_wasm.js) but
// calls them only when it uses its WebAssembly Ed25519; the CLI sets SYMBOL_SDK_NO_WASM
// (client/ed25519Backend.ts), so symbol-sdk uses its JavaScript implementation and never calls them.
// Should that ever change, signing fails loudly instead of silently using something else.
// client/wasmStub.test.ts checks these names against what symbol-sdk imports.

const unavailable = (name) => () => {
  throw new Error(
    `symbol-crypto-wasm-node.${name} is not available in the symqsl CLI (a stand-in package): symbol-sdk must use its JavaScript Ed25519 (SYMBOL_SDK_NO_WASM)`,
  );
};

/** The upstream values, so that symbol-sdk's lookups by name behave the same until a call fails. */
export const HashMode = Object.freeze({ Keccak: 0, 0: 'Keccak', Sha2_512: 1, 1: 'Sha2_512' });
export const crypto_sign_keypair = unavailable('crypto_sign_keypair');
export const crypto_private_sign = unavailable('crypto_private_sign');
export const crypto_private_verify = unavailable('crypto_private_verify');
