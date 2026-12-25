// The y/N questions signing commands ask before they sign (TODO-030 (b)), kept pure so the rules
// are tested: only "y" or "yes" (any case, surrounding spaces ignored) is a yes — an empty answer,
// a stray key or a pasted private key is a no — and who may skip a question.

/** Whether an answer to a y/N question is a yes. */
export function isYes(answer: string): boolean {
  return /^y(?:es)?$/i.test(answer.trim());
}

/** `ask`: show the question; `skip`: --yes answered it; `refuse`: there is nobody to ask. */
export type ConsentPlan = { kind: 'ask'; note?: string } | { kind: 'skip' } | { kind: 'refuse'; message: string };

/**
 * How a command that asks before signing gets its answer. Without --yes it needs a terminal (piped
 * input could answer for the user). At a terminal it always asks, even with --yes: there --yes most
 * likely came with a command line somebody else wrote (an AI assistant, a message), and the person
 * is there to read what they sign (TODO-067). --yes is for runs without a terminal (cron, CI, a
 * pipe), which this can't tell from an AI assistant's shell: there it still signs unasked.
 */
export function consentPlan(input: { what: string; assumeYes: boolean; interactive: boolean }): ConsentPlan {
  if (input.interactive) {
    return input.assumeYes
      ? {
          kind: 'ask',
          note: '--yes only skips the question where there is no terminal; you will still be asked to confirm.',
        }
      : { kind: 'ask' };
  }
  if (input.assumeYes) return { kind: 'skip' };
  return {
    kind: 'refuse',
    message: `${input.what} needs an interactive terminal to confirm, or --yes to skip confirmation`,
  };
}

/**
 * Why a question can't be asked although there is a terminal to answer on, or `undefined` if it can:
 * with standard error redirected (`2>/dev/null`) nobody would see what they are agreeing to. This is
 * never treated as "no terminal", or a redirection would turn --yes back into a skip (TODO-067).
 */
export function hiddenQuestionError(input: { interactive: boolean; questionVisible: boolean }): string | undefined {
  if (!input.interactive || input.questionVisible) return undefined;
  return 'The question to confirm would not be visible: run this again without redirecting standard error';
}

/**
 * Why a change that only a person may make can't run, or `undefined` if it can: whom the user trusts
 * decides what is shown as ATTESTED and which keys are used without asking, so no option skips the
 * question (TODO-067). It stops a command injected into an AI assistant's shell, not a program that
 * writes the file itself or pretends to be a terminal.
 */
export function personNeededError(input: { what: string; interactive: boolean }): string | undefined {
  if (input.interactive) return undefined;
  return `${input.what} needs an interactive terminal: a person must confirm it, and no option skips the question`;
}
