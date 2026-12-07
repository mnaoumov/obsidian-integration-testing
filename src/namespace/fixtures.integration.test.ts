import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { ObsidianTransport } from '../transport/transport.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { getMostRecentRegisteredVault } from '../vault/registered-vaults.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import {
  clearFixtures,
  getFixture
} from './fixtures.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;

const temporaryVault = new TemporaryVault();

function getTransport(): ObsidianTransport {
  const registered = getMostRecentRegisteredVault();
  if (registered?.path !== temporaryVault.path) {
    throw new Error('The suite vault is not the most recently registered one.');
  }
  return registered.transport;
}

beforeAll(async () => {
  await temporaryVault.register();
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
});

// The order matters: the second case checks what the per-worker setup left after the first.
describe('fixture record', () => {
  it('should hand a closure the record, and read a fixture back to Node', async () => {
    await evalInObsidian({
      callback({ fixtures }): void {
        fixtures['answer'] = { value: 42 };
      },
      vaultPath: temporaryVault.path
    });

    expect(await getFixture({ key: 'answer', vaultPath: temporaryVault.path })).toStrictEqual({ value: 42 });
    expect(await getFixture({ key: 'missing', vaultPath: temporaryVault.path })).toBeNull();
    const isNamespaceRecord = await evalInObsidian({
      callback({ fixtures }): boolean {
        const namespace = Reflect.get(globalThis, '__obsidianIntegrationTesting') as object;
        return Reflect.get(namespace, 'fixtures') === fixtures;
      },
      vaultPath: temporaryVault.path
    });
    expect(isNamespaceRecord).toBe(true);
  });

  it('should find the record empty after the previous test', async () => {
    expect(await getFixture({ key: 'answer', vaultPath: temporaryVault.path })).toBeNull();
  });

  it('should keep a fixture a plugin wrote before the harness bootstrapped its namespace', async () => {
    // What a probe plugin's startup `onload` leaves: a namespace holding only the record, with no `version`.
    await getTransport().evaluate(
      'window.__obsidianIntegrationTesting = { fixtures: { early: "kept" } }',
      { cwd: temporaryVault.path }
    );

    expect(await getFixture({ key: 'early', vaultPath: temporaryVault.path })).toBe('kept');
  });

  it('should empty the record on request', async () => {
    await evalInObsidian({
      callback({ fixtures }): void {
        fixtures['transient'] = true;
      },
      vaultPath: temporaryVault.path
    });
    await clearFixtures({ vaultPath: temporaryVault.path });

    expect(await getFixture({ key: 'transient', vaultPath: temporaryVault.path })).toBeNull();
  });
});
