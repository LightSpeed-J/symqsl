// Makes symbol-sdk sign, derive keys and verify with its JavaScript Ed25519 implementation instead of
// the WebAssembly one (TODO-080, user decision 2026-12-06). The WebAssembly build that symbol-sdk
// uses by default (symbol-crypto-wasm-node 0.1.1, last published in April 2023) contains
// curve25519-dalek 3.2.0, which is in the range of RUSTSEC-2024-0344 (a timing side channel in scalar
// subtraction, fixed in 4.1.3), and upstream has not republished it. The JavaScript implementation
// is symbol-sdk's copy of tweetnacl-js nacl-fast: its field and scalar arithmetic is unchanged from
// tweetnacl-js 1.0.3; only the hash function is passed in (@noble/hashes SHA-512 for Symbol).
// ed25519Backend.test.ts checks it against node:crypto and the WebAssembly build.
//
// symbol-sdk reads this variable once, the first time it needs Ed25519 (src/impl/ed25519.js), so it
// must be set before any key is used: cli.ts imports this module first. The WebAssembly module is
// still loaded (symbol-sdk imports it statically) but never called; the standalone package bundles a
// stand-in in its place whose functions throw (packaging/cli/stub/, TODO-068 (6)).
process.env.SYMBOL_SDK_NO_WASM = '1';
