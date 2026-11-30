/**
 * @file
 *
 * Registers the vault matchers with Jest's `expect` (`expect(vault).toHaveFile(path)` and the rest) and declares
 * them on Jest's `Matchers` interfaces: the `expect` package's, which `@jest/globals` uses, and `@types/jest`'s global
 * `jest.Matchers`. Opt-in: add `obsidian-integration-testing/jest-matchers` to the Jest config's
 * `setupFilesAfterEnv` (not `setupFiles`, which runs before `expect` exists), or import it from a test file.
 *
 * It registers on the global `expect` Jest injects, so this package takes no dependency on `@jest/globals`; a config
 * with `injectGlobals: false` gets an error saying so.
 */

/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import type { ObsidianVaultMatchers } from '../matchers/vault-matchers.ts';

import { obsidianVaultMatchers } from '../matchers/vault-matchers.ts';

declare module 'expect' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars -- A declaration merge must repeat Jest's type parameters, and adds the matchers through `extends`.
  interface Matchers<R extends Promise<void> | void, T = unknown> extends ObsidianVaultMatchers {}
}

/* eslint-disable @typescript-eslint/no-namespace -- Required for the `@types/jest` global augmentation. */
declare global {
  namespace jest {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars -- A declaration merge must repeat the type parameters of `@types/jest`, and adds the matchers through `extends`.
    interface Matchers<R, T> extends ObsidianVaultMatchers {}
  }
}
/* eslint-enable @typescript-eslint/no-namespace -- End of `declare global` block. */

interface JestExpectHolder {
  readonly expect?: JestExpectLike;
}

interface JestExpectLike {
  readonly extend: (matchers: typeof obsidianVaultMatchers) => void;
}

// eslint-disable-next-line no-restricted-syntax -- Approved double cast: Jest's injected `expect` global, typed locally so this package needs no Jest type dependency.
const jestExpect = (globalThis as unknown as JestExpectHolder).expect;
if (!jestExpect) {
  throw new Error('obsidian-integration-testing/jest-matchers found no global `expect`: load it from `setupFilesAfterEnv` (not `setupFiles`), and keep `injectGlobals` on.');
}
jestExpect.extend(obsidianVaultMatchers);

/* v8 ignore stop */
