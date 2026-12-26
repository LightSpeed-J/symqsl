import type { SymbolNetwork } from './facade.js';

// Whether a command is about to sign on mainnet from an AI coding assistant's own shell (TODO-067
// (5)). Text in a card can steer an assistant into running a command, and a key in the environment
// would then sign real transactions with nobody asked. This is a tripwire, not a boundary: it knows
// only the tools below, and unsetting the variable defeats it. Pure, so every branch is tested.

/**
 * Variables these tools set in the shells they run commands in. Left out on purpose: ones an editor
 * also sets in the terminal its user types in (such as CURSOR_TRACE_ID).
 */
export const AGENT_SHELL_VARIABLES = [
  'AI_AGENT', // a convention several tools follow
  'CLAUDECODE',
  'CODEX_CI',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'COPILOT_AGENT_SESSION_ID',
  'COPILOT_CLI',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'OPENCODE',
] as const;

/** Whether a tool in the list above started this shell, as far as the environment tells. */
export function isAgentShell(env: Readonly<Record<string, string | undefined>>): boolean {
  return AGENT_SHELL_VARIABLES.some((name) => Boolean(env[name]));
}

/**
 * Why this run may not sign, or `undefined` if it may. A run at a terminal is allowed even in an
 * assistant's shell, so that people can keep working together with one (user decision, 2026-12-26).
 * Known and accepted (risk R13): a tool that gives its commands a pseudo-terminal gets past this,
 * and can type the answer to `create`'s question itself. Only loosening the spending limits is
 * refused there too (`loosenedLimitsError`), so the loss stays within the default limits for the
 * tools listed above (one not listed could loosen them and answer the question). A real solution is
 * TODO-104.
 */
export function agentSigningError(input: {
  network: SymbolNetwork;
  interactive: boolean;
  env: Readonly<Record<string, string | undefined>>;
}): string | undefined {
  if (input.network !== 'mainnet' || input.interactive) return undefined;
  // Only the name is looked at and none is reported: naming it would tell an injected text what to unset.
  if (!isAgentShell(input.env)) return undefined;
  return (
    'This looks like an AI assistant running the command: on mainnet, symqsl does not sign there. ' +
    'Run it yourself in your own terminal, after checking what it does; nothing was signed or sent.'
  );
}
