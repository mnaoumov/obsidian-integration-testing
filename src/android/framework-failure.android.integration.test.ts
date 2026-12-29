/**
 * @file
 *
 * Proves the harness survives an Android framework restart during the setup, and names one that breaks a test
 * (AGENTS.md L112).
 *
 * `am hang` holds ActivityManager's own lock until Android's watchdog kills `system_server`, which is the failure two
 * CI runs of a consumer met. The kill comes about 100 s later, so each test takes several minutes.
 *
 * Runs in its own Vitest project (`integration-tests:android`) against a real emulator via Appium.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { errorToString } from '../error-to-string.ts';
import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { log } from '../log.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { runAdbText } from './adb/adb.ts';
import { resolveEmulatorDeviceId } from './avd/resolve-emulator-device-id.ts';

// The same budget the other Android suites carry: emulator boot, Appium session and the network-ready gate (L19).
const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 840_000;
const AVD_NAME = 'obsidian_test';
const EVAL_INTERVAL_IN_MILLISECONDS = 5000;

describe('Android framework failure', () => {
  const vault = new TemporaryVault();
  const secondVault = new TemporaryVault();
  let deviceId = '';

  beforeAll(async () => {
    vault.populate({ 'note.md': '# note\n' });
    await vault.register();
    deviceId = await resolveEmulatorDeviceId({ avdName: AVD_NAME });
  }, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

  afterAll(async () => {
    await secondVault.dispose();
    await vault.dispose();
  });

  it('should register a vault although the framework restarts on the way', async () => {
    secondVault.populate({ 'second.md': '# second\n' });
    hangActivityManager();
    await secondVault.register();

    await expect(evalInObsidian({
      callback: ({ app }): string[] => app.vault.getMarkdownFiles().map((file) => file.path),
      vaultPath: secondVault.path
    })).resolves.toEqual(['second.md']);
    // The hang must have ended in a restart, or the registration proved nothing.
    await expect(runAdbText({ commandArguments: ['shell', 'getprop', 'sys.system_server.start_count'], deviceId })).resolves.not.toBe('1');
  });

  // Last on purpose: it leaves the session dead.
  it('should name the restart in the error of an eval it breaks', async () => {
    hangActivityManager();

    let message = '';
    while (!message.includes('restarted while the run was using it')) {
      try {
        await evalInObsidian({ callback: ({ app }): string => app.vault.getName(), vaultPath: secondVault.path });
        await sleep(EVAL_INTERVAL_IN_MILLISECONDS);
      } catch (error: unknown) {
        message = errorToString(error);
        expect(message).toContain('AndroidFrameworkFailureError');
      }
    }

    expect(message).toContain('WATCHDOG KILLING SYSTEM PROCESS');
  });

  /**
   * Blocks ActivityManager. The command itself returns only when `system_server` dies, so it is not awaited.
   */
  function hangActivityManager(): void {
    runAdbText({ commandArguments: ['shell', 'am', 'hang', '--allow-restart'], deviceId }).catch((error: unknown) => {
      log(`[framework-failure] am hang ended: ${errorToString(error)}`);
    });
  }
});
