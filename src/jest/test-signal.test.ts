import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { CircusEventHandler } from './test-signal.ts';

import {
  getTestSignal,
  setTestSignalResolver
} from '../transport/context-provider.ts';
import { registerTestSignalHandler } from './test-signal.ts';

// The module takes its timers from here so that fake globals do not reach it. These tests need it on the fake clock: on
// the real one, a busy host decides which of two close timers fires first.
vi.mock('node:timers', () => ({
  clearTimeout: (timer: NodeJS.Timeout | undefined): void => {
    globalThis.clearTimeout(timer);
  },
  setTimeout: (callback: () => void, delayInMilliseconds: number): NodeJS.Timeout => globalThis.setTimeout(callback, delayInMilliseconds)
}));

const LONG_TIMEOUT_IN_MILLISECONDS = 60_000;
const SHORT_TIMEOUT_IN_MILLISECONDS = 100;
const SHORT_TIMEOUT_RESERVE_IN_MILLISECONDS = 10;
const LONG_STATE = { testTimeout: LONG_TIMEOUT_IN_MILLISECONDS };
const SHORT_STATE = { testTimeout: SHORT_TIMEOUT_IN_MILLISECONDS };

function register(): CircusEventHandler {
  const handlers: CircusEventHandler[] = [];
  registerTestSignalHandler({ [Symbol.for('EVENT_HANDLERS')]: handlers });
  const [handler] = handlers;
  if (handler === undefined) {
    throw new Error('No handler was registered.');
  }
  return handler;
}

describe('registerTestSignalHandler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setTestSignalResolver(() => null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should leave the resolver alone where Jest has not installed its framework', () => {
    const { signal } = new AbortController();
    setTestSignalResolver(() => signal);
    registerTestSignalHandler();

    expect(getTestSignal()).toBe(signal);
  });

  it('should give no signal before a test starts', () => {
    register();

    expect(getTestSignal()).toBeNull();
  });

  it.each([
    { circusEvent: { name: 'test_fn_start', test: { timeout: SHORT_TIMEOUT_IN_MILLISECONDS } }, source: 'the timeout of the test', state: LONG_STATE },
    { circusEvent: { hook: { timeout: SHORT_TIMEOUT_IN_MILLISECONDS }, name: 'hook_start' }, source: 'the timeout of the hook', state: LONG_STATE },
    { circusEvent: { name: 'test_fn_start', test: {} }, source: 'the default timeout', state: SHORT_STATE },
    { circusEvent: { name: 'test_fn_start', test: { timeout: 0 } }, source: 'the default timeout, for a timeout of 0', state: SHORT_STATE },
    { circusEvent: { hook: {}, name: 'hook_start', test: { timeout: LONG_TIMEOUT_IN_MILLISECONDS } }, source: 'the default timeout, in a hook', state: SHORT_STATE }
  ])('should abort before $source', ({ circusEvent, state }) => {
    const handle = register();
    handle(circusEvent, state);
    const signal = getTestSignal();

    vi.advanceTimersByTime(SHORT_TIMEOUT_IN_MILLISECONDS - SHORT_TIMEOUT_RESERVE_IN_MILLISECONDS - 1);
    expect(signal?.aborted).toBe(false);

    vi.advanceTimersByTime(1);
    expect(signal?.aborted).toBe(true);
  });

  it('should give no signal in a concurrent test', () => {
    const handle = register();
    handle({ name: 'test_fn_start', test: { concurrent: true } }, LONG_STATE);

    expect(getTestSignal()).toBeNull();
  });

  it.each(['hook_failure', 'hook_success', 'test_done', 'test_fn_failure', 'test_fn_success'])('should drop the signal on %s, without aborting it', (name) => {
    const handle = register();
    handle({ name: 'test_fn_start', test: {} }, SHORT_STATE);
    const signal = getTestSignal();
    handle({ name }, SHORT_STATE);
    vi.advanceTimersByTime(SHORT_TIMEOUT_IN_MILLISECONDS);

    expect(getTestSignal()).toBeNull();
    expect(signal?.aborted).toBe(false);
  });

  it('should keep the signal on any other event', () => {
    const handle = register();
    handle({ name: 'test_fn_start', test: {} }, LONG_STATE);
    const signal = getTestSignal();
    handle({ name: 'error' }, LONG_STATE);

    expect(signal).not.toBeNull();
    expect(getTestSignal()).toBe(signal);
  });
});
