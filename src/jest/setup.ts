/**
 * @file
 *
 * Jest **per-worker** setup file.
 *
 * Jest runs `globalSetup` only in the main process, so the transport-options and
 * vault-path resolvers registered there never exist in the test workers that
 * actually call {@link evalInObsidian}. Add this module to the integration
 * config's `setupFilesAfterEnv` so each worker registers the resolvers and reads the
 * context from `globalThis.__obsidianIntegrationTesting` (the transport options
 * a consumer sets via Jest `globals`, plus the vault path). From `setupFiles`, which
 * runs before Jest installs its framework, the resolvers work too, but a poll does not
 * end with its test and the fixture record is not emptied after each test.
 *
 * Note: unlike Vitest's `provide`/`inject`, Jest has no channel from
 * `globalSetup` to worker sandboxes for *dynamically* computed values, so the
 * owned-CDP default's auto-chosen port cannot reach Jest workers — under Jest,
 * attach to a fixed `port` via the transport options in `globals`.
 */
/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import type { ObsidianTransportOptions } from '../transport/transport-options.ts';

import {
  clearWorkerFixtures,
  FIXTURE_CLEANUP_HOOK_TIMEOUT_IN_MILLISECONDS
} from '../namespace/fixture-cleanup.ts';
import {
  setTransportOptionsResolver,
  setVaultPathResolver
} from '../transport/context-provider.ts';
import { registerTestSignalHandler } from './test-signal.ts';

interface ObsidianIntegrationTestingGlobal {
  readonly temporaryVaultPath?: string | undefined;
  readonly transportOptions?: ObsidianTransportOptions | undefined;
}

/* eslint-disable vars-on-top -- Required for `declare global` augmentation. */
declare global {
  var __obsidianIntegrationTesting: ObsidianIntegrationTestingGlobal | undefined;
}
/* eslint-enable vars-on-top -- End of `declare global` block. */

setTransportOptionsResolver(() => globalThis.__obsidianIntegrationTesting?.transportOptions ?? null);
setVaultPathResolver(() => globalThis.__obsidianIntegrationTesting?.temporaryVaultPath ?? null);

registerTestSignalHandler();

// Jest defines `afterEach` only once its framework is installed: from `setupFilesAfterEnv`, not from `setupFiles`.
// Listed in `setupFilesAfterEnv`, this file empties the fixture record after every test (L104).
if (typeof globalThis.afterEach === 'function') {
  globalThis.afterEach(clearWorkerFixtures, FIXTURE_CLEANUP_HOOK_TIMEOUT_IN_MILLISECONDS);
}

/* v8 ignore stop */
