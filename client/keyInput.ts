import { createInterface } from 'node:readline';

/** Whether {@link readPrivateKey} will take the key from `envVarName` rather than ask for it. */
export function keyComesFromEnvironment(envVarName: string): boolean {
  return Boolean(process.env[envVarName]);
}

/**
 * Reads a private key without letting it appear as a CLI argument (which would leak into shell
 * history and `ps` output). Prefers the named environment variable; if it's unset, falls back to
 * an interactive prompt whose input is masked (not echoed) on the terminal.
 */
export async function readPrivateKey(envVarName: string, promptLabel: string): Promise<string> {
  const fromEnv = process.env[envVarName];
  if (fromEnv) {
    // Said out loud: a key left in the environment from earlier work is otherwise used silently
    // (in the TODO-002 run, a stale one signed for the wrong, unfunded account — TODO-054).
    process.stderr.write(`Using the private key in the environment variable ${envVarName}.\n`);
    return fromEnv.trim();
  }
  if (!process.stdin.isTTY) {
    // Nothing here echoes piped input, but a human may still be typing into a terminal at the far
    // end of the pipe (`docker run -i` without `-t`, `ssh` without `-t`, mintty) that echoes
    // locally — so never claim the input is hidden.
    process.stderr.write(
      `Standard input is not a terminal, so what you type is NOT hidden. Prefer setting ${envVarName}.\n`,
    );
    return readLineUnmasked(`${promptLabel}: `);
  }
  return promptMasked(`${promptLabel} (input hidden): `);
}

/** State of a masked line being typed; see {@link applyMaskedInput}. */
export interface MaskedInputState {
  /** The characters accepted so far. */
  readonly value: string;
  /** Inside a terminal escape sequence (e.g. an arrow key), whose bytes are not part of the input. */
  readonly escape: 'none' | 'started' | 'csi' | 'ss3';
}

export const INITIAL_MASKED_INPUT: MaskedInputState = { value: '', escape: 'none' };

export type MaskedInputResult =
  | { readonly kind: 'pending'; readonly state: MaskedInputState }
  | { readonly kind: 'submit'; readonly value: string }
  | { readonly kind: 'cancel' };

/**
 * Applies one chunk of raw-mode terminal input to a masked line: Enter submits, Ctrl-C cancels,
 * Ctrl-D on an empty line submits it empty, Backspace deletes, and other control characters and
 * escape sequences (arrow keys etc.) are dropped. Anything after Enter in the same chunk is
 * ignored. Pure, so the keystroke handling is testable without a terminal.
 */
export function applyMaskedInput(state: MaskedInputState, chunk: string): MaskedInputResult {
  let { value, escape } = state;
  for (const ch of chunk) {
    const code = ch.codePointAt(0) ?? 0;
    // Ctrl-C always cancels, even inside an unfinished escape sequence.
    if (ch === '\u0003') return { kind: 'cancel' };
    if (escape === 'started') {
      // ESC [ ... starts a CSI sequence, ESC O an SS3 one (one more byte, e.g. arrow keys in
      // application mode); ESC followed by anything else is a two-byte sequence.
      escape = ch === '[' ? 'csi' : ch === 'O' ? 'ss3' : 'none';
      continue;
    }
    if (escape === 'ss3') {
      escape = 'none';
      continue;
    }
    if (escape === 'csi') {
      // A CSI sequence ends at its final byte, 0x40-0x7E.
      if (code >= 0x40 && code <= 0x7e) escape = 'none';
      continue;
    }
    if (ch === '\r' || ch === '\n') return { kind: 'submit', value: value.trim() };
    if (ch === '\u0004') {
      if (value === '') return { kind: 'submit', value: '' };
      continue;
    }
    if (ch === '\u007f' || ch === '\b') {
      value = Array.from(value).slice(0, -1).join('');
      continue;
    }
    if (ch === '\u001b') {
      escape = 'started';
      continue;
    }
    if (code < 0x20) continue;
    value += ch;
  }
  return { kind: 'pending', state: { value, escape } };
}

// Prompts go to stderr, like the y/N confirmations in cli.ts: stdout carries the command's JSON
// result and may be redirected, which would hide the prompt and corrupt the output.

function promptMasked(prompt: string): Promise<string> {
  const { stdin, stderr } = process;
  return new Promise((resolve, reject) => {
    // Raw mode, reading the keystrokes ourselves: the terminal echoes nothing, and nothing redraws
    // the line. (readline, even with its echo silenced, clears the line when it starts reading,
    // which erased the prompt label so the user never saw a prompt — found in the TODO-002 run.)
    let state = INITIAL_MASKED_INPUT;
    const finish = (): void => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onEnd);
      // A dead terminal can refuse to leave raw mode and emit 'error'; with our listener gone that
      // would throw past reject(). Swallow it: the process is about to report and exit anyway.
      // eslint-disable-next-line @typescript-eslint/no-empty-function -- deliberately a no-op
      const ignore = (): void => {};
      stdin.on('error', ignore);
      try {
        stdin.setRawMode(false);
      } catch {
        // as above
      } finally {
        stdin.removeListener('error', ignore);
      }
      stdin.pause();
      stderr.write('\n');
    };
    const onData = (data: Buffer): void => {
      const result = applyMaskedInput(state, data.toString('utf8'));
      if (result.kind === 'pending') {
        state = result.state;
        return;
      }
      finish();
      if (result.kind === 'submit') resolve(result.value);
      else reject(new Error('Cancelled; nothing was signed or sent'));
    };
    // The terminal went away mid-prompt: fail rather than leave the promise pending, which would
    // let the process exit silently with status 0.
    const onEnd = (): void => {
      finish();
      reject(new Error('Input ended; nothing was signed or sent'));
    };
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.once('end', onEnd);
    stdin.once('error', onEnd);
    stdin.resume();
  });
}

/** A plain line read, for piped (non-terminal) input; the caller has already warned it is not hidden. */
function readLineUnmasked(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    const rl = createInterface({ input: process.stdin, terminal: false });
    let answer = '';
    rl.once('line', (line) => {
      answer = line;
      rl.close();
    });
    rl.once('close', () => {
      process.stderr.write('\n');
      resolve(answer.trim());
    });
  });
}
