/**
 * @file
 *
 * One `GET` that survives a passing failure of the server or of the network.
 *
 * A CI runner has no cache, so each job downloads Obsidian anew, and one HTTP 504 of GitHub
 * failed the whole run before its first test. Only a failure that can pass by itself is
 * repeated: a 5xx or 429 answer, a request that got no answer, and a connection that broke
 * in the middle of the body. Any other status, a 404 above all, is an answer and goes back
 * to the caller at once, because callers try several URLs and expect some of them to miss.
 */

import { setTimeout as sleep } from 'node:timers/promises';

import { log } from './log.ts';

const FIRST_RETRY_DELAY_IN_MILLISECONDS = 2000;

const HTTP_INTERNAL_SERVER_ERROR = 500;

const HTTP_TOO_MANY_REQUESTS = 429;

const MILLISECONDS_IN_SECOND = 1000;

const RETRY_COUNT = 3;

const RETRY_DELAY_GROWTH_FACTOR = 3;

/**
 * A response whose body has already arrived.
 */
export interface FetchedResponse {
  /**
  The whole body.
   */
  readonly body: Buffer;

  /**
  Whether the status is 2xx.
   */
  readonly ok: boolean;

  /**
  The HTTP status code.
   */
  readonly status: number;

  /**
  The HTTP status text, empty when the server sent none.
   */
  readonly statusText: string;
}

/**
 * Parameters of {@link fetchWithRetry}.
 */
export interface FetchWithRetryParams {
  /**
  The request headers.
   */
  readonly headers?: HeadersInit;

  /**
  The URL to request.
   */
  readonly url: string;
}

/**
 * Requests a URL and reads the whole body, repeating a passing failure after a growing pause.
 *
 * The body is read inside the attempt, so a connection that breaks half way is repeated too.
 *
 * @param params - The {@link FetchWithRetryParams}.
 * @returns The first answer that is not a passing failure, or the last answer when every attempt failed.
 * @throws The network error of the last attempt, when that one got no complete answer.
 */
export async function fetchWithRetry(params: FetchWithRetryParams): Promise<FetchedResponse> {
  let delayInMilliseconds = FIRST_RETRY_DELAY_IN_MILLISECONDS;
  for (let retry = 0; retry < RETRY_COUNT; retry++) {
    let failure: string;
    try {
      const response = await fetchOnce(params);
      if (!isPassingFailure(response.status)) {
        return response;
      }
      failure = `HTTP ${String(response.status)}`;
    } catch (error) {
      failure = describeNetworkError(error);
    }

    log(`[fetch] ${params.url} failed: ${failure}. Retrying in ${String(delayInMilliseconds / MILLISECONDS_IN_SECOND)} s...`);
    await sleep(delayInMilliseconds);
    delayInMilliseconds *= RETRY_DELAY_GROWTH_FACTOR;
  }

  return await fetchOnce(params);
}

/**
 * Describes a failed request. `fetch` rejects with a bare `fetch failed` or `terminated` and
 * keeps the reason, such as `ECONNRESET`, in the cause.
 *
 * @param error - What the request threw.
 * @returns The error and its cause, when it has one.
 */
function describeNetworkError(error: unknown): string {
  return error instanceof Error && error.cause instanceof Error ? `${String(error)} (${String(error.cause)})` : String(error);
}

/**
 * Makes one attempt.
 *
 * @param params - The {@link FetchWithRetryParams}.
 * @returns The answer with its whole body.
 */
async function fetchOnce(params: FetchWithRetryParams): Promise<FetchedResponse> {
  const response = await fetch(params.url, { headers: params.headers ?? {} });
  return {
    body: Buffer.from(await response.arrayBuffer()),
    ok: response.ok,
    status: response.status,
    statusText: response.statusText
  };
}

/**
 * Checks whether a status is a failure that can pass by itself.
 *
 * @param status - The HTTP status code.
 * @returns Whether the request is worth repeating.
 */
function isPassingFailure(status: number): boolean {
  return status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_INTERNAL_SERVER_ERROR;
}
