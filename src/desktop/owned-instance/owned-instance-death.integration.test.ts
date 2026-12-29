/**
 * @file
 *
 * Regression suite for the death of a harness-owned instance **mid-run**.
 *
 * It runs in its own project because it deliberately destroys the instance the
 * whole project shares — the same reason `failed-setup-fail-fast` has one — and
 * it reproduces, on purpose and in miniature, what cost `obsidian-patterns` 156
 * failing tests across 21 files on 2026-09-05: the app goes away, and every
 * later eval fails with `connect ECONNREFUSED` naming nothing.
 *
 * What it asserts is the fix: the process that owns the instance sees the exit,
 * records it, and a worker that only knows the port reports the death **by
 * name, with the exit code**, instead of a refused connection.
 */

import {
  describe,
  expect,
  inject,
  it
} from 'vitest';

import { EvalCapExceededError } from '../../eval/eval-cap-exceeded-error.ts';
import { evalInObsidian } from '../../eval/eval-in-obsidian.ts';
import { readOwnedInstanceExitMarker } from './owned-instance-exit-marker.ts';
import { OwnedInstanceExitedError } from './owned-instance-exited-error.ts';

/*
 * Above the 30 s per-eval cap with room for a second eval: a renderer torn down while its socket stays open
 * answers nothing, so the eval in flight then can still spend the whole cap before the port closes. Under bulk
 * load the instance has taken 20-25 s to exit after the destroy (measured 2026-11-11).
 */
const DEATH_REPORT_TIMEOUT_IN_MILLISECONDS = 90_000;
const TEST_TIMEOUT_IN_MILLISECONDS = DEATH_REPORT_TIMEOUT_IN_MILLISECONDS + 30_000;
const DEATH_REPORT_POLL_INTERVAL_IN_MILLISECONDS = 250;

/**
 * Destroys the renderer's own window, which — being the only one — quits the
 * app, and stays in flight until that happens.
 *
 * The eval that is running when the instance goes is the first to learn of the
 * death, and its socket closes before the process that owns the instance has
 * recorded the exit. A closure that returned right after scheduling the destroy
 * raced it instead: on a loaded machine its reply was lost too, and the raw
 * closed-socket error failed this suite.
 *
 * @returns What the eval in flight was told.
 */
async function dieWithEvalInFlight(): Promise<unknown> {
  try {
    await evalInObsidian({
      /* v8 ignore start -- Evaluated inside Obsidian, not in the coverage-instrumented process. */
      async callback(): Promise<void> {
        interface IntegrationTestingNamespace {
          readonly destroyCurrentWindow: () => Promise<void>;
        }
        interface IntegrationTestingHolder {
          readonly __obsidianIntegrationTesting: IntegrationTestingNamespace;
        }

        const LONGER_THAN_THE_CAP_IN_MILLISECONDS = 60_000;
        // eslint-disable-next-line no-restricted-syntax -- Approved double cast: `__obsidianIntegrationTesting` is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
        const holder = globalThis as unknown as IntegrationTestingHolder;
        await holder.__obsidianIntegrationTesting.destroyCurrentWindow();
        await new Promise<void>((resolve) => {
          setTimeout(resolve, LONGER_THAN_THE_CAP_IN_MILLISECONDS);
        });
      }
      /* v8 ignore stop */
    });
  } catch (error: unknown) {
    return error;
  }
  throw new Error('The eval in flight was answered, so the instance outlived its own window.');
}

/**
 * Evals until the instance's death is reported with its exit code.
 *
 * A retry loop rather than a single call, because the death is not
 * instantaneous from a worker's side: the window has to go, the process has to
 * exit, the owning process has to observe it, and only then does the worker's
 * open WebSocket start failing. Any eval before that point legitimately answers
 * something else.
 *
 * @returns The named error, once it carries what the owning process recorded.
 */
async function waitForReportedDeath(): Promise<OwnedInstanceExitedError> {
  const deadline = Date.now() + DEATH_REPORT_TIMEOUT_IN_MILLISECONDS;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      await evalInObsidian({ callback: () => 'still alive' });
    } catch (error: unknown) {
      lastError = error;
      if (error instanceof OwnedInstanceExitedError && error.code !== undefined) {
        return error;
      }
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, DEATH_REPORT_POLL_INTERVAL_IN_MILLISECONDS);
    });
  }

  throw new Error(`The instance's death was never reported with its exit code. Last error: ${String(lastError)}`);
}

describe('a harness-owned instance that dies mid-run', () => {
  it('should report the death by name and with its exit code, not as a refused connection', async () => {
    await expect(evalInObsidian({ callback: () => 'alive' })).resolves.toBe('alive');

    const inFlightError = await dieWithEvalInFlight();
    // Under load the instance can take longer to exit than one eval may run, and then the cap is what ended it.
    if (!(inFlightError instanceof EvalCapExceededError)) {
      expect(inFlightError).toBeInstanceOf(OwnedInstanceExitedError);
    }

    const error = await waitForReportedDeath();

    expect(error).toBeInstanceOf(OwnedInstanceExitedError);
    expect(error.message).toContain('is gone');
    expect(error.message).toContain('these failures are not test results');
    expect(error.message).not.toContain('ECONNREFUSED');

    // The exit marker is the cross-process channel: the worker never held the
    // child, so an exit code here can only have come from the process that did.
    const transportOptions = inject('obsidianTransport');
    const port = transportOptions?.type === 'obsidian-cdp' ? transportOptions.port : undefined;
    expect(port).toBeDefined();
    const marker = readOwnedInstanceExitMarker(port ?? 0);
    expect(marker).not.toBeNull();
    expect(marker?.pid).toBeGreaterThan(0);
    expect(error.code).toBe(marker?.code);

    // Who asked: the page's quit trail was armed with the vault and recorded no
    // close of its own, since the window was destroyed from the main process.
    expect(marker?.quitTrail).toContain(' armed in ');
    expect(marker?.quitTrail).toContain('Nothing in the page closed its window');
    expect(error.message).toContain('Quit trail: Nothing in the page closed its window');
  }, TEST_TIMEOUT_IN_MILLISECONDS);
});
