/**
 * @file
 *
 * Regression test for the **plugin-less** global-setup → test-worker attach path
 * of the harness-owned desktop CDP instance.
 *
 * The global setup (`bare-attach-regression-global-setup.ts`) runs
 * `createSetup({ installPlugin: false })`: it owns the instance and registers an
 * **empty** vault (no plugin copied or enabled), then publishes the owned CDP
 * endpoint to workers via `provide`. Like the plugin variant
 * (`owned-instance-worker-attach.integration.test.ts`), this suite evals from a
 * worker WITHOUT registering a vault in-worker, so it passes only if the worker
 * reads the provided options (through the `vitest-setup` resolvers) and
 * **attaches** to the owned instance rather than rebuilding an owned transport
 * that never launches (which threw `Failed to parse URL from /json`).
 *
 * It additionally asserts the plugin-less contract: the registered vault has no
 * enabled community plugins.
 *
 * It also covers a reload made by an attached worker. The parent-liveness
 * watchdog of the next document is registered by the global setup's own
 * connection, which has to stay open for that.
 */

import type { FileSystemAdapter } from 'obsidian';

import {
  describe,
  expect,
  inject,
  it,
  vi
} from 'vitest';

import type { OptionalPageStateHolder } from '../namespace/page-state.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';

const RELOAD_TEST_TIMEOUT_IN_MILLISECONDS = 60_000;
const RELOAD_WAIT_TIMEOUT_IN_MILLISECONDS = 30_000;
const RELOAD_POLL_INTERVAL_IN_MILLISECONDS = 250;

interface ParentLivenessPageState {
  readonly parentLiveness?: ParentLivenessSocket;
}

interface ParentLivenessSocket {
  readonly readyState?: string;
}

// The marker lives in the harness's per-test fixture record, which a reload drops with its document.
declare module '../eval/eval-in-obsidian.ts' {
  interface IntegrationTestingFixtures {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The test sets its marker.
    attachedReloadSentinel?: boolean;
  }
}

describe('bare (plugin-less) instance worker attach', () => {
  it('evals from a worker by attaching to the global-setup-owned instance', async () => {
    // No `transport` and no `vaultPath`: the worker resolves both from the
    // context the plugin-less global setup published (transport options incl. the
    // owned CDP port, and the temp vault path).
    const basePath = await evalInObsidian({
      callback({ app }): string {
        return (app.vault.adapter as FileSystemAdapter).getBasePath();
      }
    });

    expect(basePath).toBe(inject('temporaryVaultPath'));
  });

  it('registers an empty vault with no enabled community plugins', async () => {
    const enabledPluginCount = await evalInObsidian({
      callback({ app }): number {
        return app.plugins.enabledPlugins.size;
      }
    });

    expect(enabledPluginCount).toBe(0);
  });

  it('keeps the parent-liveness watchdog armed after an attached worker reloads the page', async () => {
    await evalInObsidian({
      callback({ fixtures }): void {
        fixtures.attachedReloadSentinel = true;
        // From a timer, because the eval that reloads the page cannot answer.
        setTimeout(() => {
          location.reload();
        }, 0);
      }
    });

    await vi.waitFor(async () => {
      const socketState = await evalInObsidian({
        callback({ fixtures }): string {
          // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the watchdog's page state is internal to the harness and deliberately not declared globally.
          const holder = globalThis as unknown as OptionalPageStateHolder<ParentLivenessPageState>;
          return fixtures.attachedReloadSentinel
            ? 'not reloaded yet'
            : holder.__obsidianIntegrationTesting?.state?.parentLiveness?.readyState ?? 'not armed';
        }
      });
      expect(socketState).toBe('open');
    }, { interval: RELOAD_POLL_INTERVAL_IN_MILLISECONDS, timeout: RELOAD_WAIT_TIMEOUT_IN_MILLISECONDS });
  }, RELOAD_TEST_TIMEOUT_IN_MILLISECONDS);
});
