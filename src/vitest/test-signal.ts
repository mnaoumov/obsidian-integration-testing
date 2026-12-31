/**
 * @file
 *
 * Publishes the signal of the running Vitest test, so {@link pollInObsidian} ends when the test times out.
 *
 * Registered by the per-worker `vitest-setup`.
 */

import type { TestContext } from 'vitest';

import { beforeEach } from 'vitest';

import { setTestSignalResolver } from '../transport/context-provider.ts';

/**
 * Registers the resolver, and the hook that tells it which test is running.
 *
 * Vitest aborts the signal of a test's context when the test, or a `beforeEach` or `afterEach` hook of it, times out,
 * with the error it is about to report as the reason. The `beforeAll` and `afterAll` hooks have no such signal.
 */
export function registerTestSignalHooks(): void {
  let currentContext: null | TestContext = null;

  setTestSignalResolver(() => currentContext?.signal ?? null);

  beforeEach((context: TestContext) => {
    // Nothing tells which of several concurrent tests is asking.
    // Any other test runs alone, so it replaces the one before: Vitest skips the cleanup below when an `afterEach` fails.
    currentContext = context.task.concurrent ? null : context;
    // Vitest runs a returned cleanup after the `afterEach` hooks.
    return (): void => {
      currentContext = null;
    };
  });
}
