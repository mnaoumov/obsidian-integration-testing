/**
 * @file
 *
 * Per-worker setup for this repo's own integration projects that do not load `src/vitest/setup.ts`: it registers only
 * the after-each hook that empties the fixture record (L104), so those projects get the same per-test record a
 * consumer's `obsidian-integration-testing/vitest-setup` gives, without the resolvers and failure hooks that file
 * wires for a project with a global setup.
 *
 * The cleanup module is imported inside the hook, not at the top: a setup file's static imports load before a test
 * file's `vi.mock` applies, so importing the transport factory here would hand a suite that mocks the owned-instance
 * launcher the real one.
 */
/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import { afterEach } from 'vitest';

const FIXTURE_CLEANUP_HOOK_TIMEOUT_IN_MILLISECONDS = 60_000;

afterEach(async () => {
  // eslint-disable-next-line no-restricted-syntax -- Deferred on purpose: a static import would load the transport factory ahead of a test file's `vi.mock`.
  const { clearWorkerFixtures } = await import('../../src/namespace/fixture-cleanup.ts');
  await clearWorkerFixtures();
}, FIXTURE_CLEANUP_HOOK_TIMEOUT_IN_MILLISECONDS);

/* v8 ignore stop */
