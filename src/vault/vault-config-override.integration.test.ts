/**
 * @file
 *
 * Proves `lib.useVaultConfig` / `lib.withVaultConfig` keep a vault config value from being undone by a late
 * `vault.reloadConfig`, and put the vault back exactly as they found it (AGENTS.md L101).
 *
 * The race is forced rather than waited for. Obsidian's `reloadConfig` is a 500 ms debouncer that skips a
 * reload whose `app.json` is not newer than `vault.configTs`, and sets `configTs` when it does reload. So
 * setting `configTs = 0` and calling `reloadConfig` is the late reload a slow device produces, run on
 * demand. The reload sets `configTs` when it starts, before it reads `app.json`, so `configTs` turning
 * non-zero proves a reload started, and a value is read only once the read has had time to finish. A reload
 * that should run is flushed with the debouncer's `run()`, so it starts at once. The control shows a bare
 * `setConfig`
 * losing its value to it; its debounced save is cancelled first, which is the state of a save that has not
 * reached the disk yet.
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

/**
 * The part of Obsidian's `Debouncer` the tests call.
 */
interface DebouncerLike {
  readonly run: (this: void) => void;
}

interface OverrideContext {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Written by one evaluation, read by the next.
  override?: VaultConfigOverride;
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

  it('should lose a bare setConfig to a late reload (control)', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { waitUntil }, reloadTimeoutInMilliseconds }) {
        // TODO: call `app.vault.reloadConfig.run()` directly once obsidian-typings declares `reloadConfig` as the `Debouncer` it is.
        function flushReload(): void {
          function isDebouncer(value: unknown): value is DebouncerLike {
            return typeof value === 'function' && typeof Reflect.get(value, 'run') === 'function';
          }

          const reloader: unknown = Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value;
          if (!isDebouncer(reloader)) {
            throw new TypeError('`vault.reloadConfig` has no `run()`: it is not the debouncer this suite expects.');
          }
          reloader.run();
        }
        const original = app.vault.getConfig('showLineNumber');
        app.vault.setConfig('showLineNumber', !original);
        app.vault.requestSaveConfig.cancel();
        const afterSet = app.vault.getConfig('showLineNumber');

        // Run at once rather than after the debounce.
        app.vault.configTs = 0;
        app.vault.reloadConfig();
        flushReload();
        // Not `configTs !== 0`: the reload sets `configTs` before it reads `app.json`, so that would pass
        // Before the value is copied. A control that never reverts times out here, which fails it.
        await waitUntil({
          message: 'the late reload to put the value saved on disk back',
          predicate: () => app.vault.getConfig('showLineNumber') === original,
          timeoutInMilliseconds: reloadTimeoutInMilliseconds
        });
        const afterReload = app.vault.getConfig('showLineNumber');
        if (afterReload !== original) {
          app.vault.setConfig('showLineNumber', original);
          await app.vault.saveConfig();
        }
        return { afterReload, afterSet, original };
      },
      input: { reloadTimeoutInMilliseconds: RELOAD_TIMEOUT_IN_MILLISECONDS },
      vaultPath: vault.path
    });

    expect(result.afterSet).toBe(!result.original);
    expect(result.afterReload).toBe(result.original);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should keep the value through a late reload, save it, and restore the vault exactly', async () => {
    const result = await evalInObsidian({
      async callback({ app, heldReloadWaitInMilliseconds, lib: { useVaultConfig, waitUntil }, reloadTimeoutInMilliseconds }) {
        // Not inline: an assignment after an `await` reads as a race to `require-atomic-updates`.
        function requestLateReload(): void {
          app.vault.configTs = 0;
          app.vault.reloadConfig();
        }

        // TODO: call `app.vault.reloadConfig.run()` directly once obsidian-typings declares `reloadConfig` as the `Debouncer` it is.
        function flushReload(): void {
          function isDebouncer(value: unknown): value is DebouncerLike {
            return typeof value === 'function' && typeof Reflect.get(value, 'run') === 'function';
          }

          const reloader: unknown = Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value;
          if (!isDebouncer(reloader)) {
            throw new TypeError('`vault.reloadConfig` has no `run()`: it is not the debouncer this suite expects.');
          }
          reloader.run();
        }

        function runLateReload(): void {
          requestLateReload();
          flushReload();
        }

        const reloadConfigBefore: unknown = Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value;
        const wasPresent = Object.hasOwn(app.vault.config, 'showLineNumber');
        const original = app.vault.getConfig('showLineNumber');

        const override = await useVaultConfig({ values: { showLineNumber: !original } });
        const appJson = await app.vault.adapter.read(`${app.vault.configDir}/app.json`);
        const onDisk = JSON.parse(appJson) as Record<string, unknown>;

        requestLateReload();
        await sleep(heldReloadWaitInMilliseconds);
        const hasHeldReloadRun = app.vault.configTs !== 0;
        const afterHeldReload = app.vault.getConfig('showLineNumber');
        const { heldReloadCount } = override;

        await override.restore();
        const afterRestore = app.vault.getConfig('showLineNumber');
        const isPresentAfterRestore = Object.hasOwn(app.vault.config, 'showLineNumber');
        const isReloadConfigBack = Object.getOwnPropertyDescriptor(app.vault, 'reloadConfig')?.value === reloadConfigBefore;

        runLateReload();
        await waitUntil({
          message: 'the reload let through after restore to run',
          predicate: () => app.vault.configTs !== 0,
          timeoutInMilliseconds: reloadTimeoutInMilliseconds
        });
        // `configTs` is set before the reload reads `app.json`, so give the read time to finish.
        await sleep(heldReloadWaitInMilliseconds);
        const afterRealReload = app.vault.getConfig('showLineNumber');

        return {
          afterHeldReload,
          afterRealReload,
          afterRestore,
          hasHeldReloadRun,
          heldReloadCount,
          isPresentAfterRestore,
          isReloadConfigBack,
          onDiskValue: onDisk['showLineNumber'],
          original,
          wasPresent
        };
      },
      input: {
        heldReloadWaitInMilliseconds: HELD_RELOAD_WAIT_IN_MILLISECONDS,
        reloadTimeoutInMilliseconds: RELOAD_TIMEOUT_IN_MILLISECONDS
      },
      vaultPath: vault.path
    });

    expect(result.onDiskValue).toBe(!result.original);
    expect(result.hasHeldReloadRun).toBe(false);
    expect(result.afterHeldReload).toBe(!result.original);
    expect(result.heldReloadCount).toBeGreaterThan(0);
    expect(result.afterRestore).toBe(result.original);
    expect(result.isPresentAfterRestore).toBe(result.wasPresent);
    expect(result.isReloadConfigBack).toBe(true);
    expect(result.afterRealReload).toBe(result.original);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should hold the value across evaluations when kept on a ContextId', async () => {
    const contextId = new ContextId<OverrideContext>();
    try {
      const original = await evalInObsidian({
        async callback({ app, context, lib: { useVaultConfig } }): Promise<unknown> {
          const value = app.vault.getConfig('showLineNumber');
          context.override = await useVaultConfig({ values: { showLineNumber: !value } });
          return value;
        },
        contextId,
        vaultPath: vault.path
      });

      const between = await evalInObsidian({
        async callback({ app, context, heldReloadWaitInMilliseconds, lib: { getVaultConfigOverride } }) {
          app.vault.configTs = 0;
          app.vault.reloadConfig();
          await sleep(heldReloadWaitInMilliseconds);
          return {
            hasHeldReloadRun: app.vault.configTs !== 0,
            isSameOverride: getVaultConfigOverride() === context.override,
            value: app.vault.getConfig('showLineNumber')
          };
        },
        contextId,
        input: { heldReloadWaitInMilliseconds: HELD_RELOAD_WAIT_IN_MILLISECONDS },
        vaultPath: vault.path
      });

      const afterRestore = await evalInObsidian({
        async callback({ app, context, lib: { getVaultConfigOverride } }) {
          await context.override?.restore();
          return {
            hasOverride: getVaultConfigOverride() !== null,
            value: app.vault.getConfig('showLineNumber')
          };
        },
        contextId,
        vaultPath: vault.path
      });

      expect(between).toEqual({ hasHeldReloadRun: false, isSameOverride: true, value: !original });
      expect(afterRestore).toEqual({ hasOverride: false, value: original });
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
});
