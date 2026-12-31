import {
  beforeEach,
  describe,
  expect,
  it
} from 'vitest';

import type { CircusEventHandler } from './test-signal.ts';

import {
  getTestSignal,
  setTestSignalResolver
} from '../transport/context-provider.ts';
import { registerTestSignalHandler } from './test-signal.ts';

const LONG_TIMEOUT_IN_MILLISECONDS = 60_000;
const SHORT_TIMEOUT_IN_MILLISECONDS = 100;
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

async function waitForAbort(signal: AbortSignal | null): Promise<void> {
  await new Promise<void>((resolve) => {
    signal?.addEventListener('abort', () => {
      resolve();
    });
  });
}

describe('registerTestSignalHandler', () => {
  beforeEach(() => {
    setTestSignalResolver(() => null);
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
  ])('should abort before $source', async ({ circusEvent, state }) => {
    const handle = register();
    // Started first, so it fires first unless the signal aborts ahead of the timeout.
    let isTimeoutOver = false;
    setTimeout(() => {
      isTimeoutOver = true;
    }, SHORT_TIMEOUT_IN_MILLISECONDS);
    handle(circusEvent, state);

    await waitForAbort(getTestSignal());

    expect(isTimeoutOver).toBe(false);
  });

  it('should give no signal in a concurrent test', () => {
    const handle = register();
    handle({ name: 'test_fn_start', test: { concurrent: true } }, LONG_STATE);

    expect(getTestSignal()).toBeNull();
  });

  it.each(['hook_failure', 'hook_success', 'test_done', 'test_fn_failure', 'test_fn_success'])('should drop the signal on %s, without aborting it', async (name) => {
    const handle = register();
    handle({ name: 'test_fn_start', test: {} }, SHORT_STATE);
    const signal = getTestSignal();
    handle({ name }, SHORT_STATE);
    await new Promise((resolve) => {
      setTimeout(resolve, SHORT_TIMEOUT_IN_MILLISECONDS);
    });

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
