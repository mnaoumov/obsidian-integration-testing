/**
 * @file
 *
 * Registers the vault matchers with Vitest's `expect` (`expect(vault).toHaveFile(path)` and the rest) and declares
 * them on Vitest's `Matchers` interface. Opt-in: add `obsidian-integration-testing/vitest-matchers` to the
 * integration project's `setupFiles`, or import it from a test file.
 */

/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import { expect } from 'vitest';

import type { ObsidianVaultMatchers } from '../matchers/vault-matchers.ts';

import { obsidianVaultMatchers } from '../matchers/vault-matchers.ts';

declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars -- A declaration merge must repeat Vitest's type parameters, and adds the matchers through `extends`.
  interface Matchers<R extends Promise<void> | void = Promise<void> | void, T = unknown> extends ObsidianVaultMatchers {}
}

expect.extend(obsidianVaultMatchers);

/* v8 ignore stop */
