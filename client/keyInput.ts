import { createInterface } from 'node:readline';

/**
 * Reads a private key without letting it appear as a CLI argument (which would leak into shell
 * history and `ps` output). Prefers the named environment variable; if it's unset, falls back to
 * an interactive prompt whose input is masked (not echoed) on the terminal.
 */
export async function readPrivateKey(envVarName: string, promptLabel: string): Promise<string> {
  const fromEnv = process.env[envVarName];
  if (fromEnv) return fromEnv.trim();
  return promptMasked(`${promptLabel} (input hidden): `);
}

function promptMasked(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    // Write the prompt label ourselves, first: `rl.question()` would otherwise render it through
    // the same `_writeToOutput` hook we're about to silence below, which would suppress the label
    // itself rather than just the echoed keystrokes.
    process.stdout.write(prompt);
    // @ts-expect-error - `_writeToOutput` is an undocumented readline internal, used here to
    // suppress echoing the typed characters; there is no public API for masked prompts in Node's
    // readline module.
    // eslint-disable-next-line @typescript-eslint/no-empty-function -- deliberately a no-op, to suppress echo
    rl._writeToOutput = () => {};
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}
