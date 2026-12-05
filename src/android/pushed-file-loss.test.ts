import { join } from 'node:path';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  buildEmptyDeviceFileQuery,
  buildPushedFilesStillEmptyMessage,
  getDeviceFilePath,
  getHostVaultFileSize,
  parseEmptyDeviceFiles,
  selectLostPushedFiles
} from './pushed-file-loss.ts';

interface FakeStats {
  readonly isFile: () => boolean;
  readonly size: number;
}

const mockStat = vi.hoisted(() => vi.fn<(path: string) => Promise<FakeStats>>());

vi.mock('node:fs/promises', () => ({
  stat: mockStat
}));

describe('buildEmptyDeviceFileQuery', () => {
  it('should list the empty regular files under the vault', () => {
    expect(buildEmptyDeviceFileQuery({ deviceVaultPath: '/sdcard/Documents/v' })).toEqual(['find', '/sdcard/Documents/v', '-type', 'f', '-size', '0']);
  });
});

describe('parseEmptyDeviceFiles', () => {
  it('should keep only paths under the vault, relative, deduplicated, CR stripped', () => {
    const output = '/sdcard/Documents/v/a.md\r\n/sdcard/Documents/v/dir/b c.md\nfind: permission denied\n/sdcard/Documents/v/\n/sdcard/Documents/other/c.md\n/sdcard/Documents/v/a.md\n';
    expect(parseEmptyDeviceFiles({ deviceVaultPath: '/sdcard/Documents/v/', output })).toEqual(['a.md', 'dir/b c.md']);
  });

  it('should read empty output as no files', () => {
    expect(parseEmptyDeviceFiles({ deviceVaultPath: '/sdcard/Documents/v', output: '' })).toEqual([]);
  });
});

describe('selectLostPushedFiles', () => {
  it('should pick only files whose host copy is not empty', async () => {
    const sizes: Record<string, null | number> = { 'empty.md': 0, 'lost.md': 41, 'obsidian-only.md': null };
    const lost = await selectLostPushedFiles({
      emptyDeviceRelativePaths: ['empty.md', 'lost.md', 'obsidian-only.md'],
      getHostFileSize: (relativePath) => Promise.resolve(sizes[relativePath] ?? null)
    });
    expect(lost).toEqual(['lost.md']);
  });
});

describe('getDeviceFilePath', () => {
  it('should join with one slash', () => {
    expect(getDeviceFilePath('/sdcard/Documents/v/', 'a/b.md')).toBe('/sdcard/Documents/v/a/b.md');
    expect(getDeviceFilePath('/sdcard/Documents/v', 'b.md')).toBe('/sdcard/Documents/v/b.md');
  });
});

describe('getHostVaultFileSize', () => {
  beforeEach(() => {
    mockStat.mockReset();
  });

  it('should return the size of a file', async () => {
    mockStat.mockResolvedValue({ isFile: () => true, size: 41 });
    await expect(getHostVaultFileSize('/host/v', 'a/b.md')).resolves.toBe(41);
    expect(mockStat).toHaveBeenCalledWith(join('/host/v', 'a', 'b.md'));
  });

  it('should return null for a directory', async () => {
    mockStat.mockResolvedValue({ isFile: () => false, size: 0 });
    await expect(getHostVaultFileSize('/host/v', 'a')).resolves.toBeNull();
  });

  it('should return null for a missing file', async () => {
    mockStat.mockRejectedValue(new Error('ENOENT'));
    await expect(getHostVaultFileSize('/host/v', 'gone.md')).resolves.toBeNull();
  });
});

describe('buildPushedFilesStillEmptyMessage', () => {
  it('should name the device, the vault, the attempts and the files', () => {
    expect(buildPushedFilesStillEmptyMessage({
      attemptCount: 2,
      deviceId: 'emulator-5554',
      deviceVaultPath: '/sdcard/Documents/v',
      relativePaths: ['a.md', 'b.md']
    })).toBe(
      'The vault push left 2 file(s) empty on device emulator-5554 under /sdcard/Documents/v, and they were still empty after 2 more push(es) each: a.md, b.md. The host copies are not empty, so a test reading these files would read nothing.'
    );
  });
});
