/**
 * Calls `check` until it returns true, waiting `intervalMs` before each call, at most `attempts`
 * times. A `check` that throws counts as "not yet" (e.g. a briefly unreachable server), so a
 * transient error never ends the wait early — unless `isFatal` says the error should end it, in
 * which case it is rethrown. Resolves to whether `check` succeeded.
 */
export async function pollUntil(
  check: () => Promise<boolean>,
  options: {
    attempts: number;
    intervalMs: number;
    sleep?: (ms: number) => Promise<void>;
    isFatal?: (error: unknown) => boolean;
  },
): Promise<boolean> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < options.attempts; attempt++) {
    await sleep(options.intervalMs);
    try {
      if (await check()) return true;
    } catch (error) {
      if (options.isFatal?.(error)) throw error;
      // Not yet; try again on the next attempt.
    }
  }
  return false;
}
