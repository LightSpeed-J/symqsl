import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

// Lint-only tsconfig (tsconfig.eslint.json) covers src/, client/, test/ and the root *.ts files
// (vitest configs), including every src/**/*.test.ts — which no type-checked project covers (the
// root tsconfig.json deliberately excludes *.test.ts from the build; client/tsconfig.json includes
// its own test files). Linting with it does not report type errors, so src/ tests are not
// type-checked yet (TODO-071). See docs/internal-design/internal-design.md's coding-style section
// for the full rationale.
// Type-aware rules only apply to **/*.ts: this file itself (eslint.config.js) is plain JS and
// isn't part of that tsconfig.
// Bip32 is exported only from the package root; symbol-sdk/symbol has no Bip32, and the package's
// exports map blocks deep imports. A dynamic import('symbol-sdk') is not caught by this rule (TODO-046).
const NO_BIP32 = {
  name: 'symbol-sdk',
  importNames: ['Bip32'],
  message: 'Bip32 runs on unpatched bitcore-lib dependencies; see TODO-046 before using it.',
};
// With symbol-sdk's JavaScript Ed25519 (TODO-080), its Verifier and SymbolFacade.verifyTransaction accept
// "signatures" against small-order public keys that nobody made: verify through client/signatureCheck.ts.
const VERIFY_MESSAGE =
  'Verify signatures with client/signatureCheck.ts, which refuses small-order public keys (TODO-080).';
const NO_VERIFIER = { name: 'symbol-sdk/symbol', importNames: ['Verifier'], message: VERIFY_MESSAGE };

export default tseslint.config(
  { ignores: ['dist/**', 'dist-cli/**', 'node_modules/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.recommendedTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Prefer the TS-aware version of this rule over core `no-unused-vars` (from
      // js.configs.recommended above), and allow a leading underscore to mark a parameter as
      // intentionally unused — e.g. Express error-handler middleware, which must keep a 4th
      // `next` parameter to be recognized as an error handler even when it's never called.
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // symbol-sdk's Bip32 (mnemonic / HD keys) runs on bitcore-lib with a pinned, advisory-affected
    // bn.js and elliptic. That risk is accepted only while nothing calls it (TODO-046): adding
    // mnemonic or HD-key support must first revisit that TODO.
    files: ['client/**/*.ts', 'src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [NO_BIP32, NO_VERIFIER],
        },
      ],
    },
  },
  {
    // The read-only commands (and the planned MCP mode) never read a key or sign anything (TODO-066,
    // design study §5.1): they must not load the modules that do. A mistake guard, not a guarantee —
    // a dynamic import() is not caught; the MCP mode will also test the modules it actually loads.
    // Repeats NO_BIP32: a later config replaces an earlier one's options for the same rule.
    files: ['client/commands/**/*.ts', 'client/mcp/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            NO_BIP32,
            NO_VERIFIER,
            {
              name: 'symbol-sdk',
              importNames: ['PrivateKey'],
              message: 'client/commands/ and client/mcp/ never handle a private key (TODO-066).',
            },
            {
              name: 'symbol-sdk/symbol',
              importNames: ['KeyPair'],
              message: 'client/commands/ and client/mcp/ never handle a key pair (TODO-066).',
            },
          ],
          patterns: [
            {
              group: [
                '**/keyInput.js',
                '**/httpSignature.js',
                '**/signedApi.js',
                '**/transactionBuilder.js',
                '**/attestationBuilder.js',
                // cli.ts statically loads all of the above.
                '**/cli.js',
              ],
              message:
                'client/commands/ and client/mcp/ must not load key reading or signing (TODO-066); use apiClient.js, qslCard.js or attestationVerify.js.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['client/**/*.ts', 'src/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'verifyTransaction', message: VERIFY_MESSAGE },
        { object: 'SymbolFacade', property: 'Verifier', message: VERIFY_MESSAGE },
      ],
    },
  },
  {
    // The one place that may call symbol-sdk's verify, and its test, which shows what that accepts on its own.
    files: ['client/signatureCheck.ts', 'client/signatureCheck.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [NO_BIP32] }],
      'no-restricted-properties': 'off',
    },
  },
  {
    // The read-only browser UI (TODO-031): plain ES modules run in the browser, no build step.
    files: ['web/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { document: 'readonly', fetch: 'readonly', TextDecoder: 'readonly', URLSearchParams: 'readonly' },
    },
  },
  {
    // Node build scripts (plain ES modules, e.g. the CLI packaging script).
    files: ['scripts/**/*.mjs'],
    languageOptions: { sourceType: 'module', globals: { console: 'readonly', process: 'readonly', URL: 'readonly' } },
  },
  eslintConfigPrettier,
);
