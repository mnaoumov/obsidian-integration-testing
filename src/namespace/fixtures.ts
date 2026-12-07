/**
 * @file
 *
 * The fixture record, `window.__obsidianIntegrationTesting.fixtures` (**L104**): the one place an integration test, or
 * a probe plugin it installs, keeps a value on the page to read back later. A closure reaches it as its `fixtures`
 * argument, plugin code through the namespace, and Node through {@link getFixture}. The Vitest per-worker setup
 * empties it after every test, so a test needs no cleanup of its own.
 */

import type {
  EvalInObsidianParams,
  GenericObject,
  IntegrationTestingFixtures
} from '../eval/eval-in-obsidian.ts';
import type { ObsidianTransport } from '../transport/transport.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { normalizeOptionalProperties } from '../normalize-optional-properties.ts';

/**
 * The expression that empties the fixture record of the window it runs in, keeping the object so a reference a probe
 * kept still reaches it. It never creates the namespace or the record.
 */
export const CLEAR_FIXTURES_EXPRESSION = '(() => {'
  + ' const fixtures = window.__obsidianIntegrationTesting && window.__obsidianIntegrationTesting.fixtures;'
  + ' if (fixtures && typeof fixtures === "object") {'
  + ' for (const key of Object.keys(fixtures)) { delete fixtures[key]; }'
  + ' }'
  + ' })()';

/**
 * Parameters for {@link clearFixtures}.
 */
export interface ClearFixturesOptions {
  /**
   * Override the transport. When omitted, the transport the current test context is driving is used.
   */
  readonly transport?: ObsidianTransport;

  /**
   * The vault whose window holds the record. When omitted, the current test context's vault is used.
   */
  readonly vaultPath?: string;
}

/**
 * A key of the fixture record.
 */
export type FixtureKey = keyof IntegrationTestingFixtures & string;

/**
 * Parameters for {@link getFixture}.
 *
 * @typeParam Key - The fixture key.
 */
export interface GetFixtureParams<Key extends FixtureKey> extends ClearFixturesOptions {
  /**
   * The fixture key.
   */
  readonly key: Key;
}

/* v8 ignore start -- Integration-time code (drives a live Obsidian via evalInObsidian) covered by integration tests, not unit tests. */

/**
 * Empties the fixture record of a vault's window. The harness does this after every Vitest test by itself; call it
 * where no per-worker setup runs, such as a Jest `afterEach`.
 *
 * @param options - Transport / vault overrides.
 * @returns A {@link Promise} that resolves once the record is empty.
 */
export async function clearFixtures(options: ClearFixturesOptions = {}): Promise<void> {
  await evalInObsidian(normalizeOptionalProperties<EvalInObsidianParams<GenericObject, null>>({
    callback({ fixtures }): null {
      for (const key of Object.keys(fixtures)) {
        Reflect.deleteProperty(fixtures, key);
      }
      return null;
    },
    transport: options.transport,
    vaultPath: options.vaultPath
  }));
}

/**
 * Reads a fixture back to Node. The value travels as JSON, so keep fixtures JSON-serializable.
 *
 * @typeParam Key - The fixture key.
 * @param params - The key, and transport / vault overrides.
 * @returns A {@link Promise} resolving to the value, or `null` when the record has no such key.
 */
export async function getFixture<Key extends FixtureKey>(params: GetFixtureParams<Key>): Promise<IntegrationTestingFixtures[Key] | null> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
  type ReadInput = {
    readonly key: string;
  };

  const value = await evalInObsidian(normalizeOptionalProperties<EvalInObsidianParams<ReadInput, unknown>>({
    callback({ fixtures, key }): unknown {
      return Object.hasOwn(fixtures, key) ? fixtures[key] : null;
    },
    input: { key: params.key },
    transport: params.transport,
    vaultPath: params.vaultPath
  }));
  return value;
}

/* v8 ignore stop */
