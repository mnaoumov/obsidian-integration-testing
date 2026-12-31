/**
 * @file
 *
 * Ends a poll together with the test around it.
 *
 * A test framework reports its own timeout only as "Test timed out", with no word on what the test was waiting for,
 * and leaves the wait running into the tests after it. So a poll listens to the signal of the running test, which a
 * framework adapter provides: once it aborts, the poll rejects with an error that names it, and that error also
 * becomes the `cause` of the error the framework reports. The poll does not wait for the attempt in flight, because an
 * eval that hangs is one of the ways a poll outlives its test.
 *
 * Extracted from the integration-only {@link pollInObsidian} wrapper so it stays unit-testable.
 */

const MAX_POLL_SOURCE_LENGTH = 200;

/**
 * The name of the error Vitest aborts a test's signal with when the run is cancelled, by the user or by `--bail`.
 */
const RUN_CANCELLED_ERROR_NAME = 'TestRunAbortError';

/**
 * Parameters for {@link describePoll}.
 */
export interface DescribePollParams {
  /**
   * The `poll` closure.
   */
  readonly poll: (this: void, ...functionArguments: never[]) => unknown;

  /**
   * The caller's own description of what the poll waits for, if it gave one.
   */
  readonly timeoutMessage: string | undefined;
}

/**
 * Parameters for {@link runUntilTestTimeout}.
 */
export interface RunUntilTestTimeoutParams<Result> {
  /**
   * What the poll waits for, for the error message.
   */
  readonly description: string;

  /**
   * Runs the poll. The poll must start nothing more once the signal, if there is one, is aborted.
   */
  readonly run: (this: void, signal: AbortSignal | null) => Promise<Result>;

  /**
   * The signal that aborts when the running test times out, or `null` if there is none.
   */
  readonly testSignal: AbortSignal | null;
}

/**
 * Names a poll for its timeout error: the caller's message, or else the source of the `poll` closure on one line.
 *
 * @param params - The poll closure and the caller's message.
 * @returns The description.
 */
export function describePoll(params: DescribePollParams): string {
  const { poll, timeoutMessage } = params;
  if (timeoutMessage !== undefined) {
    return timeoutMessage;
  }
  const source = String(poll).replaceAll(/\s+/g, ' ');
  return source.length > MAX_POLL_SOURCE_LENGTH ? `${source.slice(0, MAX_POLL_SOURCE_LENGTH)}…` : source;
}

/**
 * Runs a poll, and rejects as soon as the test around it times out.
 *
 * @param params - The poll and the test's signal.
 * @returns A {@link Promise} that settles with the poll's own outcome, or rejects when the test times out.
 */
export async function runUntilTestTimeout<Result>(params: RunUntilTestTimeoutParams<Result>): Promise<Result> {
  const { description, run, testSignal } = params;

  // The signal of a test that timed out stays aborted in its `afterEach` hooks, whose cleanup has to run in full.
  if (testSignal === null || testSignal.aborted) {
    return run(null);
  }

  // Created here, so its stack leads to the call of the poll rather than to the timer that ended the test.
  const error = new Error(`pollInObsidian was still polling when the test timed out: ${description}`);
  const listenerController = new AbortController();
  const testTimeout = new Promise<never>((_resolve, reject) => {
    testSignal.addEventListener('abort', () => {
      const reason: unknown = testSignal.reason;
      if (reason instanceof Error) {
        if (reason.name === RUN_CANCELLED_ERROR_NAME) {
          // Passed on as it is, because Vitest does not count this one as a failure.
          reject(reason);
          return;
        }
        reason.cause ??= error;
      }
      reject(error);
    }, { signal: listenerController.signal });
  });

  try {
    return await Promise.race([run(testSignal), testTimeout]);
  } finally {
    listenerController.abort();
  }
}
