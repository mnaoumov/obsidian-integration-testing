/**
 * @file
 *
 * Tests on **Android** that `TemporaryVault.syncToDevice` leaves the pushed files in `app.vault` when Obsidian has the
 * vault open (**L53**).
 *
 * Obsidian's file watcher sometimes misses a file pushed into a new folder. That is too rare to wait for, so the
 * suite turns the watcher's handler off, which makes it miss every file: the first test shows that a bare push then
 * reaches the device and not the vault, and the others that `syncToDevice` does not depend on the watcher.
 *
 * Runs in the `integration-tests:android` project, against a real emulator via Appium.
 */

import type { CapacitorAdapter } from 'obsidian';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { getTransportOptions } from '../transport/context-provider.ts';
import { getOrCreateTransport } from '../transport/transport-factory.ts';
import { TemporaryVault } from './temporary-vault.ts';

// The budget the other Android suites carry for the emulator boot, the Appium session and the network gate (L19).
const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 840_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;

const E_WITH_ACUTE_ACCENT = '\u{E9}';
const ACCENTED_PATH = `new/caf${E_WITH_ACUTE_ACCENT} note.md`;

interface FileState {
  readonly content: null | string;
  readonly isInVault: boolean;
  readonly isOnDevice: boolean;
}

describe('TemporaryVault.syncToDevice on Android', () => {
  const vault = new TemporaryVault();

  async function readFileState(path: string): Promise<FileState> {
    return evalInObsidian({
      async callback({ app, filePath }): Promise<FileState> {
        const file = app.vault.getFileByPath(filePath);
        return {
          content: file ? await app.vault.cachedRead(file) : null,
          isInVault: file !== null,
          isOnDevice: await app.vault.adapter.exists(filePath)
        };
      },
      input: { filePath: path },
      vaultPath: vault.path
    });
  }

  beforeAll(async () => {
    vault.populate({ 'note.md': '# note\n' });
    await vault.register();
    await evalInObsidian({
      callback({ app }): void {
        (app.vault.adapter as CapacitorAdapter).onFileChange = (): void => {
          // The watcher reports nothing in this suite.
        };
      },
      vaultPath: vault.path
    });
  }, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

  afterAll(async () => {
    await vault.dispose();
  });

  it('should have a bare push leave the file out of the vault, so the next tests prove something', async () => {
    vault.populate({ 'bare/pushed.md': 'pushed\n' });
    const transport = await getOrCreateTransport(getTransportOptions());
    await transport.pushFiles?.(vault.path, {});

    expect(await readFileState('bare/pushed.md')).toEqual({ content: null, isInVault: false, isOnDevice: true });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should put new files of new nested folders in the vault', async () => {
    vault.populate({
      [ACCENTED_PATH]: 'new\n',
      'new/assets/deep.js': '// deep\n',
      'new/empty/': undefined
    });
    await vault.syncToDevice();

    expect(await readFileState('new/assets/deep.js')).toEqual({ content: '// deep\n', isInVault: true, isOnDevice: true });
    expect(await readFileState(ACCENTED_PATH)).toEqual({ content: 'new\n', isInVault: true, isOnDevice: true });
    const hasEmptyFolder = await evalInObsidian({
      callback({ app }): boolean {
        return app.vault.getFolderByPath('new/empty') !== null;
      },
      vaultPath: vault.path
    });
    expect(hasEmptyFolder).toBe(true);
    // The file the bare push left out is still in the host vault, so this push carries it again.
    expect(await readFileState('bare/pushed.md')).toEqual({ content: 'pushed\n', isInVault: true, isOnDevice: true });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should have Obsidian read a changed file again', async () => {
    const before = await readFileState('note.md');
    expect(before.content).toBe('# note\n');

    vault.populate({ 'note.md': '# note with more text\n' });
    await vault.syncToDevice();

    const after = await readFileState('note.md');
    expect(after.content).toBe('# note with more text\n');
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should push a vault Obsidian does not have open without an error', async () => {
    const other = new TemporaryVault();
    try {
      other.populate({ 'other.md': 'other\n' });

      await expect(other.syncToDevice()).resolves.toBeUndefined();
    } finally {
      await other.dispose();
    }
  }, TEST_TIMEOUT_IN_MILLISECONDS);
});
