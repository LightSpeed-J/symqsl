import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

// Lint-only tsconfig (tsconfig.eslint.json) covers both src/ and client/, including
// src/qsl/message.test.ts and src/routes/validation.test.ts — the only two test files not part of
// any type-checked project otherwise (the root tsconfig.json deliberately excludes *.test.ts from
// the build; client/tsconfig.json already includes its own test files). See
// docs/internal-design/internal-design.md's coding-style section for the full rationale.
// Type-aware rules only apply to **/*.ts: this file itself (eslint.config.js) is plain JS and
// isn't part of that tsconfig.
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
          paths: [
            {
              // Bip32 is exported only from the package root; symbol-sdk/symbol has no Bip32, and the
              // package's exports map blocks deep imports. A dynamic import('symbol-sdk') is not
              // caught by this rule (TODO-046).
              name: 'symbol-sdk',
              importNames: ['Bip32'],
              message: 'Bip32 runs on unpatched bitcore-lib dependencies; see TODO-046 before using it.',
            },
          ],
        },
      ],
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
    languageOptions: { sourceType: 'module', globals: { process: 'readonly', URL: 'readonly' } },
  },
  eslintConfigPrettier,
);
