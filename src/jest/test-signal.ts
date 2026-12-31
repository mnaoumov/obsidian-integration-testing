/**
 * @file
 *
 * Publishes a signal for the running Jest test or hook, so {@link pollInObsidian} ends when it times out.
 *
 * Registered by the per-worker `jest-setup`. Jest has no such signal and tells a setup file nothing about timeouts, so
 * this module makes one from the events of `jest-circus`, Jest's default runner. Its handler list is a global under a
 * registered symbol, which exists once the framework is installed: in `setupFilesAfterEnv`, not in `setupFiles`.
 *
 * Jest gives no access to the error it reports, so this signal aborts a little before the timeout. That way the test
 * fails with the poll's own error.
 */

// Not the globals, which Jest's fake timers replace.
import {
  clearTimeout,
  setTimeout
} from 'node:timers';

import { setTestSignalResolver } from '../transport/context-provider.ts';

/**
 * The part of a `jest-circus` event this module reads.
 */
export interface CircusEvent {
  /**
   * The hook, for a hook event.
   */
  readonly hook?: CircusRunnable;

  /**
   * The event's name.
   */
  readonly name: string;

  /**
   * The test, for a test event.
   */
  readonly test?: CircusRunnable | null;
}

/**
 * Handles a `jest-circus` event.
 */
export type CircusEventHandler = (this: void, circusEvent: CircusEvent, state: CircusState) => void;

/**
 * A test or a hook, as `jest-circus` keeps it.
 */
export interface CircusRunnable {
  /**
   * Whether the test comes from `test.concurrent`.
   */
  readonly concurrent?: boolean;

  /**
   * The timeout given to this test or hook, in milliseconds. Jest takes `0` for none given.
   */
  readonly timeout?: number | undefined;
}

/**
 * The part of the `jest-circus` state this module reads.
 */
export interface CircusState {
  /**
   * The timeout of a test or hook without one of its own, in milliseconds.
   */
  readonly testTimeout: number;
}

const EVENT_HANDLERS_SYMBOL = Symbol.for('EVENT_HANDLERS');

/**
 * How long before the timeout the signal aborts: a tenth of the timeout, one second at most. It leaves the test time to
 * report the error, and to run a short `finally`.
 */
const MAX_RESERVE_IN_MILLISECONDS = 1000;
const RESERVE_RATIO = 0.1;

/**
 * Registers the resolver, and the event handler that makes a signal for each test and hook.
 *
 * @param globalObject - The global object that holds the handler list of `jest-circus`.
 */
export function registerTestSignalHandler(globalObject: object = globalThis): void {
  const handlers: unknown = Reflect.get(globalObject, EVENT_HANDLERS_SYMBOL);
  if (!Array.isArray(handlers)) {
    return;
  }

  let signal: AbortSignal | null = null;
  let timer: NodeJS.Timeout | undefined;
  setTestSignalResolver(() => signal);

  function end(): void {
    clearTimeout(timer);
    signal = null;
  }

  function start(runnable: CircusRunnable | null | undefined, state: CircusState): void {
    end();
    const ownTimeoutInMilliseconds = runnable?.timeout ?? 0;
    const timeoutInMilliseconds = ownTimeoutInMilliseconds === 0 ? state.testTimeout : ownTimeoutInMilliseconds;
    const reserveInMilliseconds = Math.min(MAX_RESERVE_IN_MILLISECONDS, timeoutInMilliseconds * RESERVE_RATIO);
    const abortController = new AbortController();
    ({ signal } = abortController);
    timer = setTimeout(() => {
      abortController.abort();
    }, timeoutInMilliseconds - reserveInMilliseconds);
    timer.unref();
  }

  function handleEvent(circusEvent: CircusEvent, state: CircusState): void {
    switch (circusEvent.name) {
      case 'hook_failure':
      case 'hook_success':
      case 'test_done':
      case 'test_fn_failure':
      case 'test_fn_success': {
        end();
        break;
      }
      case 'hook_start': {
        start(circusEvent.hook, state);
        break;
      }
      case 'test_fn_start': {
        // A `test.concurrent` function has been running since before this event, beside others.
        if (circusEvent.test?.concurrent !== true) {
          start(circusEvent.test, state);
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  handlers.push(handleEvent satisfies CircusEventHandler);
}
