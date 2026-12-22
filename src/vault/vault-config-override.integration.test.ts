/**
 * @file
 *
 * Proves `lib.useVaultConfig` / `lib.withVaultConfig` keep a vault config value from being undone by a late
 * `vault.reloadConfig`, and put the vault back exactly as they found it (AGENTS.md L101).
 *
 * The reload is forced rather than waited for: `runLateReload` calls `reloadConfig`, a 500 ms debouncer, and
 * counts the `appearance.json` reads that complete, the last thing a reload awaits before it copies values.
 *
 * Two implementations of the reload are covered. Up to Obsidian 1.16.1 a reload skips files not newer than
 * `vault.configTs` (so that is set to 0 where it exists), and drops every value the disk does not have, a
 * value not saved yet included. From 1.16.2 there is no `configTs`, and a reload leaves the keys in
 * `vault.unsavedConfig` alone. A saved value that `app.json` then loses to another program is dropped by
 * both, so that is the loss the override is tested against, and it has a control of its own.
 *
 * Every closure uses the key `showLineNumber`: a boolean every Obsidian version has, harmless to flip, and
 * absent from a fresh vault's `app.json`, so the restore-by-delete path is the one exercised.
 *
 * Runs on desktop (`integration-tests`) and on Android (`integration-tests:android`).
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { VaultConfigOverride } from '../eval/eval-in-obsidian.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { ContextId } from '../transport/context-id.ts';
import { TemporaryVault } from './temporary-vault.ts';

// Raised for a one-core emulator boot on Android (L19); desktop registers in seconds.
const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 840_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;

/**
 * How long a held reload is given to run anyway: three times the debouncer's 500 ms.
 */
const HELD_RELOAD_WAIT_IN_MILLISECONDS = 1500;

/**
 * How long a reload that is let through is given to finish. A slow emulator reads `app.json` in seconds.
 */
const RELOAD_TIMEOUT_IN_MILLISECONDS = 15_000;

interface LateReloadResult {
  readonly completedReadCount: number;
  readonly value: unknown;
}

interface OverrideContext {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Written by one evaluation, read by the next.
  override?: VaultConfigOverride;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Written by one evaluation, read by the next.
  reloadConfigBefore?: unknown;
}

interface RunLateReloadParams {
  /**
   * Whether the reload is expected to be held off, so its absence is waited out instead of its end.
   */
  readonly isHeld: boolean;
}

describe('useVaultConfig', () => {
  const vault = new TemporaryVault();

  beforeAll(async () => {
    vault.populate({ 'note.md': '# note\n' });
    await vault.register();
  }, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

  afterAll(async () => {
    await vault.dispose();
  }, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

  afterEach(async () => {
    await evalInObsidian({
      async callback({ lib: { getVaultConfigOverride } }): Promise<void> {
        await getVaultConfigOverride()?.restore();
      },
      vaultPath: vault.path
    });
  });

  it('should lose a bare setConfig to a late reload, unless Obsidian keeps unsaved keys (control)', async () => {
    const before = await evalInObsidian({
      callback({ app }) {
        const original = app.vault.getConfig('showLineNumber');
        app.vault.setConfig('showLineNumber', !original);
        // The state of a save that has not reached the disk yet.
        app.vault.requestSaveConfig.cancel();
        return {
          afterSet: app.vault.getConfig('showLineNumber'),
          areUnsavedKeysKept: 'unsavedConfig' in app.vault,
          original
        };
      },
      vaultPath: vault.path
    });

    const reload = await runLateReload({ isHeld: false });
    await resetValue();

    expect(before.afterSet).toBe(!before.original);
    expect(reload.completedReadCount).toBeGreaterThan(0);
    expect(reload.value).toBe(before.areUnsavedKeysKept ? !before.original : before.original);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should lose a saved value to a reload once another program drops it from app.json (control)', async () => {
    const original = await evalInObsidian({
      async callback({ app }): Promise<unknown> {
        const value = app.vault.getConfig('showLineNumber');
        app.vault.setConfig('showLineNumber', !value);
        await app.vault.saveConfig();
        app.vault.requestSaveConfig.cancel();
        return value;
      },
      vaultPath: vault.path
    });

    await dropValueFromAppJson();
    const reload = await runLateReload({ isHeld: false });
    await resetValue();

    expect(reload.completedReadCount).toBeGreaterThan(0);
    expect(reload.value).toBe(original);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should keep the value through a late reload, across evaluations, and restore the vault exactly', async () => {
    const contextId = new ContextId<OverrideContext>();
    try {
      const before = await evalInObsidian({
        async callback({ app, context, lib: { useVaultConfig } }) {
          context.reloadConfigBefore = Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value;
          const wasPresent = Object.hasOwn(app.vault.config, 'showLineNumber');
          const original = app.vault.getConfig('showLineNumber');
          context.override = await useVaultConfig({ values: { showLineNumber: !original } });
          const appJson = await app.vault.adapter.read(`${app.vault.configDir}/app.json`);
          return {
            onDiskValue: (JSON.parse(appJson) as Record<string, unknown>)['showLineNumber'],
            original,
            wasPresent
          };
        },
        contextId,
        vaultPath: vault.path
      });

      await dropValueFromAppJson();
      const heldReload = await runLateReload({ isHeld: true });

      const afterRestore = await evalInObsidian({
        async callback({ app, context, lib: { getVaultConfigOverride } }) {
          const isSameOverride = getVaultConfigOverride() === context.override;
          await context.override?.restore();
          return {
            hasOverride: getVaultConfigOverride() !== null,
            heldReloadCount: context.override?.heldReloadCount ?? 0,
            isPresent: Object.hasOwn(app.vault.config, 'showLineNumber'),
            isReloadConfigBack: Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value === context.reloadConfigBefore,
            isSameOverride,
            value: app.vault.getConfig('showLineNumber')
          };
        },
        contextId,
        vaultPath: vault.path
      });

      const realReload = await runLateReload({ isHeld: false });

      expect(before.onDiskValue).toBe(!before.original);
      expect(heldReload).toEqual({ completedReadCount: 0, value: !before.original });
      expect(afterRestore.heldReloadCount).toBeGreaterThan(0);
      expect(afterRestore).toMatchObject({
        hasOverride: false,
        isPresent: before.wasPresent,
        isReloadConfigBack: true,
        isSameOverride: true,
        value: before.original
      });
      expect(realReload.completedReadCount).toBeGreaterThan(0);
      expect(realReload.value).toBe(before.original);
    } finally {
      await contextId.dispose(vault.path);
    }
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should restore after withVaultConfig, even when its callback throws', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { getVaultConfigOverride, withVaultConfig } }) {
        const original = app.vault.getConfig('showLineNumber');
        const inside = await withVaultConfig({
          callback: () => app.vault.getConfig('showLineNumber'),
          values: { showLineNumber: !original }
        });
        let errorMessage = '';
        try {
          await withVaultConfig({
            callback: () => {
              throw new Error('callback failed');
            },
            values: { showLineNumber: !original }
          });
        } catch (error) {
          errorMessage = error instanceof Error ? error.message : String(error);
        }
        return {
          afterThrow: app.vault.getConfig('showLineNumber'),
          errorMessage,
          hasOverride: getVaultConfigOverride() !== null,
          inside,
          original
        };
      },
      vaultPath: vault.path
    });

    expect(result.inside).toBe(!result.original);
    expect(result.errorMessage).toBe('callback failed');
    expect(result.afterThrow).toBe(result.original);
    expect(result.hasOverride).toBe(false);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  /**
   * Rewrites `app.json` without the value, as another program would, so the disk no longer has it.
   */
  async function dropValueFromAppJson(): Promise<void> {
    await evalInObsidian({
      async callback({ app }): Promise<void> {
        const appJsonPath = `${app.vault.configDir}/app.json`;
        const config = JSON.parse(await app.vault.adapter.read(appJsonPath)) as Record<string, unknown>;
        delete config['showLineNumber'];
        await app.vault.adapter.write(appJsonPath, JSON.stringify(config));
      },
      vaultPath: vault.path
    });
  }

  /**
   * Takes the key out of the config again, so every case starts from a vault that does not carry it.
   */
  async function resetValue(): Promise<void> {
    await evalInObsidian({
      async callback({ app }): Promise<void> {
        app.vault.setConfig('showLineNumber', undefined);
        await app.vault.saveConfig();
      },
      vaultPath: vault.path
    });
  }

  async function runLateReload(params: RunLateReloadParams): Promise<LateReloadResult> {
    return await evalInObsidian({
      async callback({ app, heldReloadWaitInMilliseconds, isHeld, lib: { waitUntil }, reloadTimeoutInMilliseconds }): Promise<LateReloadResult> {
        const originalReadConfigJson = app.vault.readConfigJson.bind(app.vault);
        let completedReadCount = 0;
        app.vault.readConfigJson = async (config: string): Promise<null | object> => {
          const result = await originalReadConfigJson(config);
          if (config === 'appearance') {
            completedReadCount++;
          }
          return result;
        };
        try {
          if ('configTs' in app.vault) {
            app.vault.configTs = 0;
          }
          app.vault.reloadConfig();
          if (isHeld) {
            await sleep(heldReloadWaitInMilliseconds);
          } else {
            await waitUntil({
              message: 'the late reload to read the config files',
              predicate: () => completedReadCount > 0,
              timeoutInMilliseconds: reloadTimeoutInMilliseconds
            });
          }
          return { completedReadCount, value: app.vault.getConfig('showLineNumber') };
        } finally {
          app.vault.readConfigJson = originalReadConfigJson;
        }
      },
      input: {
        heldReloadWaitInMilliseconds: HELD_RELOAD_WAIT_IN_MILLISECONDS,
        isHeld: params.isHeld,
        reloadTimeoutInMilliseconds: RELOAD_TIMEOUT_IN_MILLISECONDS
      },
      vaultPath: vault.path
    });
  }
});
