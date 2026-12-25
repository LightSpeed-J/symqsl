import { describe, expect, it } from 'vitest';
import { AGENT_SHELL_VARIABLES, agentSigningError, isAgentShell } from './agentShell.js';

describe('isAgentShell', () => {
  it('goes by the listed variables only', () => {
    expect(isAgentShell({ CLAUDECODE: '1' })).toBe(true);
    expect(isAgentShell({ CLAUDECODE: '', CURSOR_TRACE_ID: 'x', PATH: '/bin' })).toBe(false);
  });
});

describe('agentSigningError (TODO-067)', () => {
  const base = { network: 'mainnet' as const, interactive: false };

  it.each(AGENT_SHELL_VARIABLES)('refuses to sign on mainnet where %s is set, without naming it', (name) => {
    const message = agentSigningError({ ...base, env: { [name]: '1' } });
    expect(message).toMatch(/in your own terminal/);
    expect(message).not.toContain(name);
  });

  it('allows a terminal, testnet, and shells no assistant set up', () => {
    const env = { CLAUDECODE: '1' };
    expect(agentSigningError({ ...base, interactive: true, env })).toBeUndefined();
    expect(agentSigningError({ ...base, network: 'testnet', env })).toBeUndefined();
    expect(agentSigningError({ ...base, env: { CLAUDECODE: '', PATH: '/bin' } })).toBeUndefined();
  });
});
