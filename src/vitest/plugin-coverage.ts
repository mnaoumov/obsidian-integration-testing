/**
 * @file
 *
 * Takes the plugin coverage of a Vitest worker's windows when its test file ends.
 *
 * Vitest ends a worker without awaiting anything, so a take this worker's transport would have made at its own
 * dispose never happens, and the session it opened goes with the worker. The take here, in `afterAll`, is what
 * gets the counts of the file's last tests on disk. Registered by the per-worker `vitest-setup`; it does nothing
 * unless the run collects plugin coverage, and only uses a transport the worker already has.
 */

/* v8 ignore start -- Integration-time glue (a Vitest hook over a live Obsidian) covered by integration tests, not unit tests. */

import { afterAll } from 'vitest';

import { errorToString } from '../error-to-string.ts';
import { log } from '../log.ts';
import { getVaultPath } from '../transport/context-provider.ts';
import { getCachedTransport } from '../transport/transport-factory.ts';
import { getRegisteredVaults } from '../vault/registered-vaults.ts';

const PLUGIN_COVERAGE_HOOK_TIMEOUT_IN_MILLISECONDS = 60_000;

/**
 * Registers the end-of-file plugin coverage take for the worker.
 */
export function registerPluginCoverageHooks(): void {
  afterAll(async () => {
    const targets = new Map<string, NonNullable<ReturnType<typeof getCachedTransport>>>();
    const sharedTransport = getCachedTransport();
    const sharedVaultPath = getVaultPath();
    if (sharedTransport && sharedVaultPath !== null) {
      targets.set(sharedVaultPath, sharedTransport);
    }
    for (const vault of getRegisteredVaults()) {
      targets.set(vault.path, vault.transport);
    }
    for (const [vaultPath, transport] of targets) {
      if (!transport.takePluginCoverage) {
        continue;
      }
      try {
        await transport.takePluginCoverage(vaultPath);
      } catch (error: unknown) {
        log(`[plugin-coverage] Could not take the plugin coverage of ${vaultPath} at the end of the test file (non-fatal): ${errorToString(error)}`);
      }
    }
  }, PLUGIN_COVERAGE_HOOK_TIMEOUT_IN_MILLISECONDS);
}

/* v8 ignore stop */
