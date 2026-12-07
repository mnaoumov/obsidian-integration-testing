/**
 * @file
 *
 * Empties the fixture record (**L104**) in every window this worker drives, for the after-each hook of the per-worker
 * setup: the vaults it registered and the shared vault. It reaches them only through a transport the worker already has, and evaluates a bare
 * expression rather than an `evalInObsidian` call, so a test that never reached Obsidian provisions nothing and a page
 * the harness has not bootstrapped is left without a namespace.
 */
/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import type { ObsidianTransport } from '../transport/transport.ts';

import { errorToString } from '../error-to-string.ts';
import { log } from '../log.ts';
import { getVaultPath } from '../transport/context-provider.ts';
import { getCachedTransport } from '../transport/transport-factory.ts';
import { getRegisteredVaults } from '../vault/registered-vaults.ts';
import { CLEAR_FIXTURES_EXPRESSION } from './fixtures.ts';

/**
 * How long one window's clear may take before the hook gives up on it.
 */
const FIXTURE_CLEAR_TIMEOUT_IN_MILLISECONDS = 10_000;

interface ClearTarget {
  readonly transport: ObsidianTransport;
  readonly vaultPath: string;
}

/**
 * How long the after-each hook that calls {@link clearWorkerFixtures} may run.
 */
export const FIXTURE_CLEANUP_HOOK_TIMEOUT_IN_MILLISECONDS = 60_000;

/**
 * Empties the fixture record in every window this worker drives. Never throws: a window it cannot reach is logged.
 */
export async function clearWorkerFixtures(): Promise<void> {
  for (const target of resolveClearTargets()) {
    await clearFixturesInWindow(target);
  }
}

async function clearFixturesInWindow(target: ClearTarget): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the clear did not finish within ${String(FIXTURE_CLEAR_TIMEOUT_IN_MILLISECONDS)}ms`));
    }, FIXTURE_CLEAR_TIMEOUT_IN_MILLISECONDS);
  });
  try {
    await Promise.race([target.transport.evaluate(CLEAR_FIXTURES_EXPRESSION, { cwd: target.vaultPath }), timeout]);
  } catch (error: unknown) {
    log(`[fixtures] Could not clear the fixture record of ${target.vaultPath} (non-fatal): ${errorToString(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

function resolveClearTargets(): ClearTarget[] {
  const targets: ClearTarget[] = [...getRegisteredVaults()].map((vault) => ({ transport: vault.transport, vaultPath: vault.path }));
  const sharedVaultPath = getVaultPath();
  const cachedTransport = getCachedTransport();
  if (sharedVaultPath !== null && cachedTransport !== null && targets.every((target) => target.vaultPath !== sharedVaultPath)) {
    targets.push({ transport: cachedTransport, vaultPath: sharedVaultPath });
  }
  return targets;
}

/* v8 ignore stop */
