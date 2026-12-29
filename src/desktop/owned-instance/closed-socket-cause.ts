/**
 * @file
 *
 * Finds out why the CDP socket of a harness-owned instance closed under an eval.
 *
 * The socket closes at the moment the instance exits, so the eval in flight is
 * the first to learn of a death and the one that knows least about it: the port
 * may still answer, and the process that launched the instance has not yet
 * recorded the exit (measured 2026-12-28: the exit was recorded more than 100 ms
 * after a worker found the port refused). So the instance is asked for a short
 * while, until its death is known with its exit details. An instance that goes
 * on answering lost only the window, and the closed socket is then the answer.
 */

import type { CdpSocketClosedError } from '../cdp-socket-closed-error.ts';

import { OwnedInstanceExitedError } from './owned-instance-exited-error.ts';

/**
 * Parameters for {@link resolveClosedSocketError}.
 */
export interface ResolveClosedSocketErrorParams {
  /**
  The error the eval failed with.
   */
  readonly closedSocketError: CdpSocketClosedError;

  /**
  Returns the current time in milliseconds (injected for deterministic tests).
   */
  readonly nowInMilliseconds: (this: void) => number;

  /**
  Asks the instance for a sign of life. Rejects with {@link OwnedInstanceExitedError} when it is gone.
   */
  readonly probe: (this: void) => Promise<void>;

  /**
  Sleeps for the given number of milliseconds (injected for deterministic tests).
   */
  readonly sleep: (this: void, milliseconds: number) => Promise<void>;
}

/**
 * How long the instance is asked before the best answer so far is reported.
 */
export const CLOSED_SOCKET_CAUSE_TIMEOUT_IN_MILLISECONDS = 5000;

const PROBE_INTERVAL_IN_MILLISECONDS = 250;

/**
 * Resolves the error to report for an eval whose socket closed.
 *
 * @param params - The closed-socket error, the probe and the clock.
 * @returns The instance's death, with its exit details when they were recorded in time, or the closed-socket error
 *   when the instance is still there.
 */
export async function resolveClosedSocketError(params: ResolveClosedSocketErrorParams): Promise<Error> {
  const deadline = params.nowInMilliseconds() + CLOSED_SOCKET_CAUSE_TIMEOUT_IN_MILLISECONDS;
  let cause: Error = params.closedSocketError;

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Loop exits via return.
  while (true) {
    try {
      await params.probe();
    } catch (error: unknown) {
      if (error instanceof OwnedInstanceExitedError) {
        cause = error;
        if (error.code !== undefined) {
          return cause;
        }
      }
    }
    if (params.nowInMilliseconds() >= deadline) {
      return cause;
    }
    await params.sleep(PROBE_INTERVAL_IN_MILLISECONDS);
  }
}
