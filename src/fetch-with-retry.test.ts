import type {
  RequestListener,
  Server
} from 'node:http';

import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { fetchWithRetry } from './fetch-with-retry.ts';
import { log } from './log.ts';

vi.mock('./log.ts', () => ({ log: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));

const RETRY_DELAYS_IN_MILLISECONDS = [2000, 6000, 18_000];
const ATTEMPT_COUNT = RETRY_DELAYS_IN_MILLISECONDS.length + 1;
const BODY = 'the whole installer';

let server: Server | undefined;
let requestCount = 0;

beforeEach(() => {
  requestCount = 0;
  vi.mocked(log).mockClear();
  vi.mocked(sleep).mockClear();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const startedServer = server;
  server = undefined;
  if (!startedServer) {
    return;
  }
  await new Promise<void>((resolve) => {
    startedServer.close(() => {
      resolve();
    });
    startedServer.closeAllConnections();
  });
});

describe('fetchWithRetry', () => {
  it.each([500, 502, 503, 504, 429])('should repeat a request answered with HTTP %i first', async (status) => {
    const url = await serve((_request, response) => {
      if (requestCount === 1) {
        response.writeHead(status).end('try later');
        return;
      }
      response.end(BODY);
    });

    const response = await fetchWithRetry({ url });

    expect(response.ok).toBe(true);
    expect(response.body.toString()).toBe(BODY);
    expect(requestCount).toBe(2);
    expect(log).toHaveBeenCalledExactlyOnceWith(`[fetch] ${url} failed: HTTP ${String(status)}. Retrying in 2 s...`);
  });

  it.each([404, 403])('should return HTTP %i at once', async (status) => {
    const url = await serve((_request, response) => {
      response.writeHead(status, 'Some Reason').end();
    });

    const response = await fetchWithRetry({ url });

    expect(response).toMatchObject({ ok: false, status, statusText: 'Some Reason' });
    expect(requestCount).toBe(1);
  });

  it('should repeat a request whose connection broke before the answer', async () => {
    const url = await serve((request, response) => {
      if (requestCount === 1) {
        request.socket.destroy();
        return;
      }
      response.end(BODY);
    });

    const response = await fetchWithRetry({ url });

    expect(response.body.toString()).toBe(BODY);
    expect(requestCount).toBe(2);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/fetch failed \(.+\)\. Retrying/));
  });

  it('should repeat a request whose connection broke in the middle of the body', async () => {
    const url = await serve((_request, response) => {
      if (requestCount === 1) {
        response.writeHead(200, { 'Content-Length': String(BODY.length) });
        response.write(BODY.slice(0, 3), () => {
          response.destroy();
        });
        return;
      }
      response.end(BODY);
    });

    const response = await fetchWithRetry({ url });

    expect(response.body.toString()).toBe(BODY);
    expect(requestCount).toBe(2);
  });

  it('should return the last answer when every attempt fails', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(504).end();
    });

    const response = await fetchWithRetry({ url });

    expect(response).toMatchObject({ ok: false, status: 504 });
    expect(requestCount).toBe(ATTEMPT_COUNT);
  });

  it('should throw the network error of the last attempt', async () => {
    const url = await serve((request) => {
      request.socket.destroy();
    });

    await expect(fetchWithRetry({ url })).rejects.toThrow('fetch failed');
    expect(requestCount).toBe(ATTEMPT_COUNT);
  });

  it('should name an error that has no cause', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('no cause')).mockResolvedValueOnce(new Response(BODY)));

    await fetchWithRetry({ url: 'https://example.com/' });

    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('failed: Error: no cause. Retrying'));
  });

  it('should send the headers with every attempt', async () => {
    const userAgents: (string | undefined)[] = [];
    const url = await serve((request, response) => {
      userAgents.push(request.headers['user-agent']);
      response.writeHead(requestCount === 1 ? 504 : 200).end();
    });

    await fetchWithRetry({ headers: { 'User-Agent': 'some-agent' }, url });

    expect(userAgents).toEqual(['some-agent', 'some-agent']);
  });

  it('should pause longer before each repeat', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(504).end();
    });

    await fetchWithRetry({ url });

    expect(vi.mocked(sleep).mock.calls).toEqual(RETRY_DELAYS_IN_MILLISECONDS.map((delay) => [delay]));
  });
});

/**
 * Starts a server on a free local port and counts its requests.
 *
 * @param listener - Answers a request, which {@link requestCount} already includes.
 * @returns The server's URL.
 */
async function serve(listener: RequestListener): Promise<string> {
  const newServer = createServer((request, response) => {
    requestCount++;
    listener(request, response);
  });
  server = newServer;
  await new Promise<void>((resolve) => {
    newServer.listen(0, '127.0.0.1', resolve);
  });
  const address = newServer.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The server has no port.');
  }
  return `http://127.0.0.1:${String(address.port)}/asset`;
}
