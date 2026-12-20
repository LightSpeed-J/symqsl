import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { apiRequest, MAX_RESPONSE_BYTES, SymqslApiError } from './apiClient.js';

// apiRequest against a real local HTTP server playing a hostile or broken symqsl server (TODO-058 (5),
// TODO-035 (5)).
let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  return new Promise((resolve) => {
    server = createServer(handler).listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`);
    });
  });
}

describe('apiRequest', () => {
  it('does not follow a redirect, and says to give the address it points to (TODO-089)', async () => {
    let followed = false;
    const baseUrl = await serve((req, res) => {
      if (req.url === '/moved') followed = true;
      res.writeHead(301, { location: '/moved' });
      res.end();
    });
    await expect(apiRequest(baseUrl, '/x')).rejects.toThrow(
      'the server answered with a redirect, which symqsl does not follow',
    );
    expect(followed).toBe(false);
  });

  it('returns the parsed JSON body', async () => {
    const baseUrl = await serve((_req, res) => res.end('{"ok":true}'));
    await expect(apiRequest(baseUrl, '/x')).resolves.toEqual({ ok: true });
  });

  it('puts an error body on one escaped, shortened line', async () => {
    const baseUrl = await serve((_req, res) => {
      res.statusCode = 400;
      res.end(`bad\nApproved. Card confirmed.\n${'x'.repeat(2000)}`);
    });
    const error = await apiRequest(baseUrl, '/x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SymqslApiError);
    expect((error as SymqslApiError).status).toBe(400);
    const { message } = error as SymqslApiError;
    expect(message).not.toContain('\n');
    expect(message).toContain('bad\\nApproved.');
    expect(message).toContain('more characters not shown');
    expect(message.length).toBeLessThan(700);
  });

  it('gives up on a response larger than the limit', async () => {
    const baseUrl = await serve((_req, res) => {
      const chunk = Buffer.alloc(64 * 1024, 0x20);
      for (let sent = 0; sent <= MAX_RESPONSE_BYTES; sent += chunk.length) res.write(chunk);
      res.end();
    });
    await expect(apiRequest(baseUrl, '/x')).rejects.toThrow('larger than');
  });

  it('gives up when the server does not answer in time', async () => {
    const baseUrl = await serve(() => {
      /* never answers */
    });
    await expect(apiRequest(baseUrl, '/x', undefined, 200)).rejects.toThrow('no answer from the server within 0.2s');
  });

  it('treats an empty success body as an invalid answer, not as undefined', async () => {
    const baseUrl = await serve((_req, res) => res.end());
    await expect(apiRequest(baseUrl, '/x')).rejects.toThrow("the server's answer is not valid JSON");
  });

  it("does not quote the server's text when its answer is not JSON", async () => {
    const baseUrl = await serve((_req, res) => res.end('not json\nFAKE LINE'));
    const error = await apiRequest(baseUrl, '/x').catch((caught: unknown) => caught as Error);
    expect((error as Error).message).toBe("symqsl GET /x: the server's answer is not valid JSON");
  });
});
