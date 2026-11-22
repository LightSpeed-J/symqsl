// The y/N questions signing commands ask before they sign (TODO-030 (b)), kept pure so the rules
// are tested: only "y" or "yes" (any case, surrounding spaces ignored) is a yes — an empty answer,
// a stray key or a pasted private key is a no — and a command that must ask needs a terminal unless
// --yes skips the question.

/** Whether an answer to a y/N question is a yes. */
export function isYes(answer: string): boolean {
  return /^y(?:es)?$/i.test(answer.trim());
}

/**
 * Why a command that asks before signing can't run, or `undefined` if it can: without --yes it
 * needs an interactive terminal to ask on (piped input could answer for the user).
 */
export function consentModeError(input: {
  what: string;
  assumeYes: boolean;
  interactive: boolean;
}): string | undefined {
  if (input.assumeYes || input.interactive) return undefined;
  return `${input.what} needs an interactive terminal to confirm, or --yes to skip confirmation`;
}
