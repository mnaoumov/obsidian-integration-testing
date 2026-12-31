import type { App } from 'obsidian';

import { noopAsync } from '@mnaoumov/typescript-lib/function';
import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { strictProxy } from '../strict-proxy.ts';
import {
  buildPushedFilesNotIndexedMessage,
  indexPushedFilesInVault,
  selectIndexablePushedFiles
} from './pushed-file-index.ts';

const DEVICE_VAULT_PATH = '/sdcard/Documents/vault';
const COMBINING_ACUTE_ACCENT = '\u{301}';
const E_WITH_ACUTE_ACCENT = '\u{E9}';
const NARROW_NO_BREAK_SPACE = '\u{202F}';
const NO_BREAK_SPACE = '\u{A0}';

interface FakeFile {
  readonly stat?: FakeStat;
}

interface FakeStat {
  readonly mtime: number;
  readonly size: number;
}

interface StubVaultParams {
  readonly basePath?: string;
  readonly deviceFiles: Record<string, FakeStat>;
  readonly unreconcilablePaths?: readonly string[];
  readonly vaultFiles?: Record<string, FakeFile>;
}

interface StubVaultResult {
  readonly reconcileFile: ReturnType<typeof vi.fn>;
}

/**
 * Puts an `app` on the global object whose adapter reconciles from the given device files.
 *
 * @param params - The params.
 * @returns The adapter's `reconcileFile` mock.
 */
function stubVault(params: StubVaultParams): StubVaultResult {
  const vaultFiles = new Map(Object.entries(params.vaultFiles ?? {}));
  const reconcileFile = vi.fn((relativePath: string, vaultPath: string): Promise<void> => {
    const stat = params.deviceFiles[relativePath];
    if (stat && !params.unreconcilablePaths?.includes(relativePath)) {
      vaultFiles.set(vaultPath, { stat });
    }
    return noopAsync();
  });

  function getDeviceStat(fullPath: string): FakeStat | null {
    return params.deviceFiles[fullPath.slice(DEVICE_VAULT_PATH.length + 1)] ?? null;
  }

  vi.stubGlobal('app', {
    vault: {
      adapter: {
        _exists: (fullPath: string, isCaseSensitive?: boolean) => Promise.resolve(isCaseSensitive === true && getDeviceStat(fullPath) !== null),
        basePath: params.basePath ?? DEVICE_VAULT_PATH,
        fs: {
          stat: (fullPath: string) => {
            const stat = getDeviceStat(fullPath);
            return stat ? Promise.resolve(stat) : Promise.reject(new Error('ENOENT'));
          }
        },
        getFullRealPath: (path: string) => `${DEVICE_VAULT_PATH}/${path}`,
        reconcileFile
      },
      getAbstractFileByPath: (path: string) => vaultFiles.get(path) ?? null
    }
  });
  return { reconcileFile };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('indexPushedFilesInVault', () => {
  it('should look at nothing when no vault is open', async () => {
    vi.stubGlobal('app', undefined);

    expect(await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md'] }))
      .toEqual({ goneRelativePaths: [], isVaultOpen: false, notIndexedRelativePaths: [], remainingRelativePaths: [] });
  });

  it('should look at nothing while the app has no vault yet', async () => {
    vi.stubGlobal('app', strictProxy<App>({ vault: undefined }));

    const result = await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md'] });

    expect(result.isVaultOpen).toBe(false);
  });

  it('should look at nothing when another vault is open', async () => {
    const { reconcileFile } = stubVault({ basePath: '/sdcard/Documents/other', deviceFiles: { 'a.md': { mtime: 1, size: 1 } } });

    const result = await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md'] });

    expect(result.isVaultOpen).toBe(false);
    expect(reconcileFile).not.toHaveBeenCalled();
  });

  it('should reconcile a new file and a changed one, and leave an unchanged one alone', async () => {
    const { reconcileFile } = stubVault({
      deviceFiles: {
        'new/a.md': { mtime: 1, size: 1 },
        'resized.md': { mtime: 1, size: 9 },
        'touched.md': { mtime: 9, size: 1 },
        'unchanged.md': { mtime: 1.4, size: 1 }
      },
      vaultFiles: {
        'resized.md': { stat: { mtime: 1, size: 1 } },
        'touched.md': { stat: { mtime: 1, size: 1 } },
        'unchanged.md': { stat: { mtime: 1, size: 1 } }
      }
    });

    const result = await indexPushedFilesInVault({
      budgetInMilliseconds: 1000,
      deviceVaultPath: DEVICE_VAULT_PATH,
      relativePaths: ['new/a.md', 'resized.md', 'touched.md', 'unchanged.md']
    });

    expect(result).toEqual({ goneRelativePaths: [], isVaultOpen: true, notIndexedRelativePaths: [], remainingRelativePaths: [] });
    expect(reconcileFile.mock.calls).toEqual([['new/a.md', 'new/a.md'], ['resized.md', 'resized.md'], ['touched.md', 'touched.md']]);
  });

  it('should tell a file Obsidian does not take from one that left the device', async () => {
    stubVault({ deviceFiles: { 'stuck.md': { mtime: 1, size: 1 } }, unreconcilablePaths: ['stuck.md'] });

    const result = await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['stuck.md', 'moved.md'] });

    expect(result).toEqual({ goneRelativePaths: ['moved.md'], isVaultOpen: true, notIndexedRelativePaths: ['stuck.md'], remainingRelativePaths: [] });
  });

  it('should reconcile a path whose vault entry carries no stat', async () => {
    const { reconcileFile } = stubVault({ deviceFiles: { a: { mtime: 1, size: 1 } }, vaultFiles: { a: {} } });

    await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a'] });

    expect(reconcileFile).toHaveBeenCalledTimes(1);
  });

  it('should reconcile a file the vault has and the device does not', async () => {
    const { reconcileFile } = stubVault({ deviceFiles: {}, vaultFiles: { 'a.md': { stat: { mtime: 1, size: 1 } } } });

    await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md'] });

    expect(reconcileFile).toHaveBeenCalledTimes(1);
  });

  it('should take one file however short the time is, and return the rest', async () => {
    const { reconcileFile } = stubVault({ deviceFiles: { 'a.md': { mtime: 1, size: 1 }, 'b.md': { mtime: 1, size: 1 }, 'c.md': { mtime: 1, size: 1 } } });

    const result = await indexPushedFilesInVault({ budgetInMilliseconds: 0, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md', 'b.md', 'c.md'] });

    expect(reconcileFile).toHaveBeenCalledTimes(1);
    expect(result.remainingRelativePaths).toEqual(['b.md', 'c.md']);
  });

  it('should look a file up under the path Obsidian gives it', async () => {
    const devicePath = `cafe${COMBINING_ACUTE_ACCENT}${NO_BREAK_SPACE}x${NARROW_NO_BREAK_SPACE}y.md`;
    const { reconcileFile } = stubVault({ deviceFiles: { [devicePath]: { mtime: 1, size: 1 } } });

    const result = await indexPushedFilesInVault({ budgetInMilliseconds: 1000, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: [devicePath] });

    expect(reconcileFile).toHaveBeenCalledWith(devicePath, `caf${E_WITH_ACUTE_ACCENT} x y.md`);
    expect(result.notIndexedRelativePaths).toEqual([]);
  });

  it('should reach nothing outside itself, because it runs in the page', () => {
    const source = indexPushedFilesInVault.toString();

    expect(source).not.toMatch(/PUSHED_FILE_INDEX|selectIndexablePushedFiles|buildPushedFilesNotIndexedMessage/);
  });
});

describe('selectIndexablePushedFiles', () => {
  it('should leave out every path with a hidden file or folder in it', () => {
    expect(selectIndexablePushedFiles(['a.md', '.obsidian/app.json', 'b/.hidden/c.md', 'b/.d.md', 'b/e.f.md'])).toEqual(['a.md', 'b/e.f.md']);
  });
});

describe('buildPushedFilesNotIndexedMessage', () => {
  it('should name the vault, the attempts and the files', () => {
    expect(buildPushedFilesNotIndexedMessage({ attemptCount: 3, deviceVaultPath: DEVICE_VAULT_PATH, relativePaths: ['a.md', 'b/c.md'] })).toBe(
      'Obsidian has the vault /sdcard/Documents/vault open, and 2 pushed file(s) are on the device but not in `app.vault` after 3 attempts: a.md, b/c.md.'
    );
  });
});
