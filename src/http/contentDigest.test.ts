import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeContentDigestHeader } from './contentDigest.js';

describe('computeContentDigestHeader', () => {
  it('matches an independently computed sha-256/base64 digest', () => {
    const body = Buffer.from('{"hello":"world"}', 'utf8');
    const expectedBase64 = createHash('sha256').update(body).digest('base64');

    expect(computeContentDigestHeader(body)).toBe(`sha-256=:${expectedBase64}:`);
  });

  it('computes a digest for an empty body', () => {
    const header = computeContentDigestHeader(Buffer.alloc(0));
    expect(header).toBe('sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:');
  });
});
