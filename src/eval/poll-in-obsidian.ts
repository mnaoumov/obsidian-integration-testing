/**
 * @file
 *
 * Node-side "kick off, then poll" helper over {@link evalInObsidian}.
 *
 * A single `evalInObsidian` closure cannot run longer than the transport's
 * per-eval cap — `DEFAULT_EVAL_CAP_IN_MILLISECONDS` (30s) on both, one shared
 * declared number rather than an inherited one: desktop enforces it as
 * `commandTimeoutInMilliseconds`, Android as `scriptTimeoutInMilliseconds`,
 * which it also sends as its W3C `timeouts.script` capability. Either
 * way an overrun is reported as `EvalCapExceededError`, which names the
 * cap and points here. So a long-running in-Obsidian operation (e.g. a whole
 * plugin/vault bootstrap) cannot be awaited inside one closure. This helper does
 * it from Node instead: it optionally runs a short `start` closure once to kick
 * the work off, then repeatedly runs a short `poll` closure — each a separate,
 * well-under-30s eval — until the Node-side `until` predicate accepts a poll
 * result, or a Node-side timeout elapses. It removes the per-test hand-rolled
 * `evalInObsidian` + `sleep` loop.
 *
 * The poll also ends when the test around it times out, if the test framework's adapter gives the signal of the test,
 * because the framework's own error does not say which wait hung.
 *
 * The timing loop lives in the pure, unit-tested {@link pollUntil}, and the end with the
 * test in {@link runUntilTestTimeout}; this module is the integration-only wiring (it drives a live Obsidian), covered by an
 * integration test.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian via evalInObsidian) covered by integration tests, not unit tests. */

import type { Promisable } from 'type-fest';

import { setTimeout as sleep } from 'node:timers/promises';

import type { ContextArguments } from '../transport/context-id.ts';
import type { ObsidianTransport } from '../transport/transport.ts';
import type {
  CommonArguments,
  EvalInObsidianParams,
  GenericObject
} from './eval-in-obsidian.ts';

import { ContextId } from '../transport/context-id.ts';
import { getTestSignal } from '../transport/context-provider.ts';
import { evalInObsidian } from './eval-in-obsidian.ts';
import { pollUntil } from './poll-until.ts';
import {
  describePoll,
  runUntilTestTimeout
} from './run-until-test-timeout.ts';

const DEFAULT_POLL_INTERVAL_IN_MILLISECONDS = 500;
const DEFAULT_POLL_TIMEOUT_IN_MILLISECONDS = 120_000;

/**
 * Parameters for {@link pollInObsidian}. Mirrors {@link EvalInObsidianParams} for
 * the shared forwarded fields (`input` / `contextId` / `transport` / `vaultPath`);
 * `start` / `poll` are the in-Obsidian closures and `until` is the Node-side
 * acceptance predicate.
 */
export interface PollInObsidianParams<Input extends GenericObject, PollResult, TContextId extends ContextId<unknown> | undefined = undefined> {
  /**
   * A {@link ContextId} shared by `start` and `poll`, so `start` can stash
   * non-serializable state that `poll` later reads. When omitted, each closure
   * gets a fresh empty `context`.
   */
  readonly contextId?: TContextId;

  /**
   * Additional arguments passed to both `start` and `poll` (serialized like
   * {@link EvalInObsidianParams.input}).
   */
  readonly input?: Input;

  /**
   * Delay between `poll` attempts, in milliseconds.
   *
   * @default `500`
   */
  readonly intervalInMilliseconds?: number;

  /**
   * The closure polled repeatedly inside Obsidian. Keep it short (well under the
   * ~30s CDP cap): it should read and return a JSON-serializable status, not
   * await the long operation itself.
   */
  readonly poll: (this: void, input: CommonArguments & ContextArguments<TContextId> & Input) => Promisable<PollResult>;

  /**
   * An optional closure run **once** before polling begins, to kick off the
   * long-running work (fire-and-forget from Node's perspective). Keep it short —
   * start the work and return; do not await it to completion here.
   */
  readonly start?: (this: void, input: CommonArguments & ContextArguments<TContextId> & Input) => Promisable<unknown>;

  /**
   * Total budget before the poll rejects, in milliseconds.
   *
   * A test that times out sooner ends the poll with it, and the error of the test names the poll. That needs the
   * adapter's per-worker setup file: `vitest-setup` in `setupFiles`, or `jest-setup` in `setupFilesAfterEnv`.
   *
   * @default `120000`
   */
  readonly timeoutInMilliseconds?: number;

  /**
   * What the poll waits for, appended to the timeout error message.
   *
   * @default The source of the `poll` closure, cut to 200 characters.
   */
  readonly timeoutMessage?: string;

  /**
   * Override the transport (forwarded to every underlying `evalInObsidian`).
   */
  readonly transport?: ObsidianTransport;

  /**
   * Whether a given `poll` result is acceptable, evaluated in **Node**. Returning
   * `true` resolves {@link pollInObsidian} with that result.
   */
  readonly until: (this: void, result: PollResult) => boolean;

  /**
   * The vault path to evaluate against (forwarded to every underlying
   * `evalInObsidian`).
   */
  readonly vaultPath?: string;
}

/**
 * Kicks off an optional `start` closure once, then polls `poll` from Node until
 * `until` accepts a result, the timeout elapses, or the test around it times out.
 *
 * @param params - The poll parameters.
 * @returns A {@link Promise} that resolves with the first accepted `poll` result.
 */
export async function pollInObsidian<Input extends GenericObject, PollResult, TContextId extends ContextId<unknown> | undefined = undefined>(
  params: PollInObsidianParams<Input, PollResult, TContextId>
): Promise<PollResult> {
  const {
    contextId,
    input,
    intervalInMilliseconds = DEFAULT_POLL_INTERVAL_IN_MILLISECONDS,
    poll,
    start,
    timeoutInMilliseconds = DEFAULT_POLL_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage,
    transport,
    until,
    vaultPath
  } = params;

  async function runEval<Result>(callback: (functionArguments: CommonArguments & ContextArguments<TContextId> & Input) => Promisable<Result>): Promise<Result> {
    const evalParams: EvalInObsidianParams<Input, Result, TContextId> = {
      callback,
      ...(input !== undefined && { input }),
      // eslint-disable-next-line typescript-dev-toolkit/no-unsafe-class-instance-assignment -- The caller's own `ContextId` passed through unchanged; nothing here builds one.
      ...(contextId !== undefined && { contextId }),
      ...(transport !== undefined && { transport }),
      ...(vaultPath !== undefined && { vaultPath })
    };
    return evalInObsidian<Input, Result, TContextId>(evalParams);
  }

  const description = describePoll({ poll, timeoutMessage });

  return runUntilTestTimeout<PollResult>({
    description,
    async run(signal) {
      if (start) {
        await runEval(start);
      }

      return pollUntil<PollResult>({
        attempt: async () => runEval(poll),
        intervalInMilliseconds,
        nowInMilliseconds: () => Date.now(),
        sleep: async (milliseconds: number) => {
          await sleep(milliseconds);
        },
        timeoutInMilliseconds,
        timeoutMessage: description,
        until,
        ...(signal !== null && { signal })
      });
    },
    testSignal: getTestSignal()
  });
}

/* v8 ignore stop */
