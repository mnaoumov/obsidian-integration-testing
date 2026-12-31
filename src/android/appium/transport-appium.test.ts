import type { Browser } from 'webdriverio';

import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { RunAdbParams } from '../adb/adb.ts';
import type { AppReadyAfterWindowRecoveryProbe } from '../app-ready-after-window-recovery.ts';
import type { StartupProbeResult } from '../app-startup-progress.ts';
import type { SystemServerIdentity } from '../framework-readiness.ts';
import type { ProbeMobileVaultStartupParams } from '../mobile-vault-startup.ts';
import type { GzipTarForToyboxParams } from '../tar-checksum.ts';
import type { AppiumTransportConfig } from './transport-appium.ts';

import { EvalCapExceededError } from '../../eval/eval-cap-exceeded-error.ts';
import { log } from '../../log.ts';
import { noopAsync } from '../../noop.ts';
import { strictProxy } from '../../strict-proxy.ts';
import { ensureNonNullable } from '../../type-guards.ts';
import {
  drainAndroidWriteLossRewrites,
  installAndroidWriteLossGuard
} from '../android-write-loss-guard.ts';
import { probeAppReadyAfterWindowRecovery } from '../app-ready-after-window-recovery.ts';
import {
  ACTIVITY_MANAGER_PROBE_SCRIPT,
  AndroidFrameworkFailureError,
  SYSTEM_SERVER_DEATH_QUERY
} from '../framework-failure.ts';
import {
  buildFrameworkProbeScript,
  FRAMEWORK_SERVICE_NAMES
} from '../framework-readiness.ts';
import { snapshotMobileVaultPicker } from '../mobile-vault-picker-snapshot.ts';
import { probeMobileVaultStartup } from '../mobile-vault-startup.ts';
import {
  PACKAGE_UPDATE_KILL_QUERY,
  PackageUpdateKillError
} from '../package-update-kill.ts';
import { PUSHED_FILE_INDEX_BATCH_SIZE } from '../pushed-file-index.ts';
import { checkHasLocalStorage } from '../webview-main-window.ts';
import { AppiumTransport } from './transport-appium.ts';

const mockExec = vi.hoisted(() => vi.fn<(command: string | string[], options?: Record<string, unknown>) => Promise<string>>().mockResolvedValue(''));

vi.mock('../../process/exec.ts', () => ({
  exec: mockExec
}));

const mockRunAdbText = vi.hoisted(() => vi.fn<(params: RunAdbParams) => Promise<string>>().mockResolvedValue(''));

vi.mock('../adb/adb.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../adb/adb.ts')>()),
  runAdbText: mockRunAdbText
}));

interface FakeStats {
  readonly isFile: () => boolean;
  readonly size: number;
}

const mockStat = vi.hoisted(() => vi.fn<(path: string) => Promise<FakeStats>>());

vi.mock('node:fs/promises', () => ({
  rm: vi.fn().mockResolvedValue(undefined),
  stat: mockStat,
  writeFile: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('../../log.ts', () => ({
  log: vi.fn()
}));

const mockGzipTarForToybox = vi.hoisted(() => vi.fn<(params: GzipTarForToyboxParams) => Promise<void>>().mockResolvedValue(undefined));

vi.mock('../tar-checksum.ts', () => ({
  gzipTarForToybox: mockGzipTarForToybox
}));

// The exec mock answers every command with '', which the system-theme gate reads as an unreadable overlay list
// and polls for its whole budget; every test but the gate's own sees a settled theme.
const mockResolveSystemThemeVerdict = vi.hoisted(() => vi.fn());

vi.mock('../system-theme-readiness.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../system-theme-readiness.ts')>();
  mockResolveSystemThemeVerdict.mockImplementation(() => ({ kind: 'settled', overlayCount: 3 }));
  return { ...original, resolveSystemThemeVerdict: mockResolveSystemThemeVerdict, SYSTEM_THEME_POLL_INTERVAL_IN_MILLISECONDS: 1 };
});

interface ExecOptions extends Record<string, unknown> {
  readonly cwd: string;
}

/**
 * What the WebView startup probe reports once Obsidian is fully up.
 */
const STARTED_PROBE: StartupProbeResult = {
  hasApp: true,
  hasWorkspace: true,
  isLayoutReady: true
};

/**
 * What the post-recovery readiness probe reports once Obsidian is fully up in the recovered window.
 */
const READY_AFTER_RECOVERY: AppReadyAfterWindowRecoveryProbe = {
  hasApp: true,
  hasPlugins: true,
  isLayoutReady: true
};

interface ExtractionGate {
  readonly hold: () => Promise<void>;
  readonly release: () => void;
}

interface MockBrowser {
  readonly activateApp: ReturnType<typeof vi.fn>;
  readonly deleteSession: ReturnType<typeof vi.fn>;
  readonly execute: ReturnType<typeof vi.fn>;
  readonly getAppiumContext: ReturnType<typeof vi.fn>;
  readonly getContexts: ReturnType<typeof vi.fn>;
  readonly getWindowHandles: ReturnType<typeof vi.fn>;
  readonly pushFile: ReturnType<typeof vi.fn>;
  readonly queryAppState: ReturnType<typeof vi.fn>;
  readonly switchContext: ReturnType<typeof vi.fn>;
  readonly switchToWindow: ReturnType<typeof vi.fn>;
}

/**
 * Holds the device-side extraction open until released, as a long push does.
 *
 * @returns The gate.
 */
function createExtractionGate(): ExtractionGate {
  const waiters: (() => void)[] = [];
  return {
    hold: async () =>
      new Promise<void>((resolve) => {
        waiters.push(resolve);
      }),
    release: (): void => {
      for (const resolve of waiters) {
        resolve();
      }
    }
  };
}

function createMockBrowser(): MockBrowser {
  return {
    activateApp: vi.fn().mockResolvedValue(undefined),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    execute: vi.fn().mockResolvedValue(null),
    getAppiumContext: vi.fn().mockResolvedValue('WEBVIEW_md.obsidian'),
    getContexts: vi.fn().mockResolvedValue(['WEBVIEW_md.obsidian']),
    getWindowHandles: vi.fn().mockResolvedValue(['CDwindow-new']),
    pushFile: vi.fn().mockResolvedValue(undefined),
    queryAppState: vi.fn().mockResolvedValue(4),
    switchContext: vi.fn().mockResolvedValue(undefined),
    switchToWindow: vi.fn().mockResolvedValue(undefined)
  };
}

describe('AppiumTransport.pushFiles', () => {
  let transport: AppiumTransport;
  let mockBrowser: MockBrowser;

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });
    mockExec.mockReset().mockResolvedValue('');
  });

  it('should use tmpdir() as cwd for tar to avoid drive-letter path issues', async () => {
    await transport.pushFiles(String.raw`C:\Users\test\vault`, {});

    const tarCall = ensureNonNullable(mockExec.mock.calls[0]);
    const command = tarCall[0] as string[];
    const options = tarCall[1] as ExecOptions;

    expect(command[0]).toBe('tar');
    expect(command).toContain('cf');
    expect(options.cwd).toBe(tmpdir());
  });

  it('should use relative archive name in tar command to avoid drive-letter issues', async () => {
    await transport.pushFiles(String.raw`C:\Users\test\vault`, {});

    const tarCall = ensureNonNullable(mockExec.mock.calls[0]);
    const command = tarCall[0] as string[];

    // The archive name (2nd positional arg after 'cf') should be just a filename, not an absolute path.
    const archiveArgument = ensureNonNullable(command[2]);
    expect(archiveArgument).not.toContain('/');
    expect(archiveArgument).not.toContain('\\');
    expect(archiveArgument).toMatch(/^vault-.*\.tar$/);
  });

  it('should not include --force-local flag for cross-platform tar compatibility', async () => {
    await transport.pushFiles('/tmp/vault', {});

    const tarCall = ensureNonNullable(mockExec.mock.calls[0]);
    const command = tarCall[0] as string[];

    expect(command).not.toContain('--force-local');
  });

  it('should use -C with vaultPath to archive vault contents', async () => {
    const vaultPath = '/tmp/my-vault';
    await transport.pushFiles(vaultPath, {});

    const tarCall = ensureNonNullable(mockExec.mock.calls[0]);
    const command = tarCall[0] as string[];

    const cIndex = command.indexOf('-C');
    expect(cIndex).toBeGreaterThan(-1);
    expect(command[cIndex + 1]).toBe(vaultPath);
  });

  it('should push archive to device via adb', async () => {
    await transport.pushFiles('/tmp/vault', {});

    const adbPushCall = mockExec.mock.calls.find((call) => {
      const command = call[0] as string[];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('push');
    });

    expect(adbPushCall).toBeDefined();
    const command = ensureNonNullable(adbPushCall)[0] as string[];
    expect(command).toContain('-s');
    expect(command).toContain('emulator-5554');
  });

  it('should extract archive on device at correct vault path', async () => {
    await transport.pushFiles('/tmp/my-vault', {});

    const adbExtractCall = mockExec.mock.calls.find((call) => {
      const command = call[0] as string[];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('tar');
    });

    expect(adbExtractCall).toBeDefined();
    const command = ensureNonNullable(adbExtractCall)[0] as string[];
    // Should extract to /sdcard/Documents/<vault-name>/
    expect(command).toContain('-C');
    const cIndex = command.indexOf('-C');
    expect(command[cIndex + 1]).toBe('/sdcard/Documents/my-vault');
  });

  it('should gzip the host tar with its checksums rewritten before pushing it', async () => {
    const calls: string[] = [];
    mockExec.mockImplementation((command) => {
      calls.push(Array.isArray(command) ? command.slice(0, 3).join(' ') : command);
      return Promise.resolve('');
    });
    mockGzipTarForToybox.mockReset().mockImplementation(() => {
      calls.push('gzip');
      return noopAsync();
    });

    await transport.pushFiles('/tmp/vault', {});

    const { sourcePath, targetPath } = ensureNonNullable(mockGzipTarForToybox.mock.calls[0])[0];
    expect(sourcePath).toMatch(/vault-.*\.tar$/);
    expect(targetPath).toBe(`${sourcePath}.gz`);
    expect(calls.indexOf('gzip')).toBe(1);
    expect(calls[2]).toBe('adb -s emulator-5554');
  });

  it('should ping the session while a push outlasts the keep-alive interval, and stop afterwards', async () => {
    vi.useFakeTimers();
    try {
      const extraction = createExtractionGate();
      mockExec.mockImplementation(async (command) => {
        if (Array.isArray(command) && command.includes('xzf')) {
          await extraction.hold();
        }
        return '';
      });

      const push = transport.pushFiles('/tmp/vault', {});
      await vi.advanceTimersByTimeAsync(7.6 * 60_000);
      expect(mockBrowser.getAppiumContext).toHaveBeenCalledTimes(7);

      extraction.release();
      await push;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mockBrowser.getAppiumContext).toHaveBeenCalledTimes(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should carry on with the push when a keep-alive ping fails', async () => {
    vi.useFakeTimers();
    try {
      mockBrowser.getAppiumContext.mockRejectedValue(new Error('ping refused'));
      const extraction = createExtractionGate();
      mockExec.mockImplementation(async (command) => {
        if (Array.isArray(command) && command.includes('xzf')) {
          await extraction.hold();
        }
        return '';
      });

      const push = transport.pushFiles('/tmp/vault', {});
      await vi.advanceTimersByTimeAsync(60_000);
      extraction.release();

      await expect(push).resolves.toBeUndefined();
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Session keep-alive ping failed: Error: ping refused'));
    } finally {
      vi.useRealTimers();
    }
  });

  describe('files the unpack left empty', () => {
    const DEVICE_VAULT = '/sdcard/Documents/vault';

    function isEmptyFileQuery(command: string | string[]): boolean {
      return Array.isArray(command) && command.includes('find') && command.includes('-size');
    }

    function getSinglePushes(): string[][] {
      return mockExec.mock.calls
        .map((call) => call[0])
        .filter((command): command is string[] => Array.isArray(command) && command[3] === 'push' && !String(command[4]).endsWith('.tar.gz'));
    }

    beforeEach(() => {
      mockStat.mockReset().mockImplementation((path) => Promise.resolve({ isFile: (): boolean => true, size: path.endsWith('host-empty.md') ? 0 : 41 }));
    });

    it('should push a lost file again and stop once the device has it', async () => {
      const answers = [`${DEVICE_VAULT}/a/lost.md\n${DEVICE_VAULT}/host-empty.md\nfind: noise\n`, `${DEVICE_VAULT}/host-empty.md\n`];
      mockExec.mockImplementation((command) => Promise.resolve(isEmptyFileQuery(command) ? answers.shift() ?? '' : ''));

      await transport.pushFiles('/tmp/vault', {});

      const pushes = getSinglePushes();
      expect(pushes).toHaveLength(1);
      expect(ensureNonNullable(pushes[0])[5]).toBe(`${DEVICE_VAULT}/a/lost.md`);
      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('left 1 file(s) empty on the device; pushing them again (attempt 1 of 2): a/lost.md'));
    });

    it('should push nothing when no file is empty on the device', async () => {
      await transport.pushFiles('/tmp/vault', {});

      expect(getSinglePushes()).toHaveLength(0);
      expect(mockStat).not.toHaveBeenCalled();
    });

    it('should throw naming the file when it is still empty after two more pushes', async () => {
      mockExec.mockImplementation((command) => Promise.resolve(isEmptyFileQuery(command) ? `${DEVICE_VAULT}/stuck.md\n` : ''));

      await expect(transport.pushFiles('/tmp/vault', {})).rejects.toThrow(/left 1 file\(s\) empty on device emulator-5554 .*after 2 more push\(es\) each: stuck\.md/);
      expect(getSinglePushes()).toHaveLength(2);
    });
  });
});

describe('AppiumTransport.indexPushedFiles', () => {
  const NOTHING_MISSING = { goneRelativePaths: [], isVaultOpen: true, notIndexedRelativePaths: [], remainingRelativePaths: [] };
  let transport: AppiumTransport;
  let mockBrowser: MockBrowser;

  function getIndexScripts(): string[] {
    return mockBrowser.execute.mock.calls.map((call) => String(call[0])).filter((script) => script.includes('reconcileFile'));
  }

  function answerIndexEvals(...answers: (null | string)[]): void {
    mockBrowser.execute.mockImplementation((script: unknown): unknown => Promise.resolve(String(script).includes('reconcileFile') ? answers.shift() : null));
  }

  beforeEach(() => {
    vi.mocked(log).mockClear();
    mockExec.mockReset().mockResolvedValue('');
    mockBrowser = createMockBrowser();
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });
  });

  it('should offer the visible files of the device vault to Obsidian', async () => {
    answerIndexEvals(JSON.stringify(NOTHING_MISSING));

    await transport.indexPushedFiles('/tmp/vault', ['a.md', '.obsidian/app.json', 'b/c.md']);

    const scripts = getIndexScripts();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('"deviceVaultPath":"/sdcard/Documents/vault","relativePaths":["a.md","b/c.md"]}');
  });

  it('should not touch the app when every pushed file is hidden', async () => {
    await transport.indexPushedFiles('/tmp/vault', ['.obsidian/app.json']);

    expect(mockBrowser.execute).not.toHaveBeenCalled();
    expect(mockBrowser.queryAppState).not.toHaveBeenCalled();
  });

  it('should leave an app that is not running alone', async () => {
    mockBrowser.queryAppState.mockResolvedValue(1);

    await transport.indexPushedFiles('/tmp/vault', ['a.md']);

    // The next start lists the vault, and a push must not be what starts the app.
    expect(mockBrowser.activateApp).not.toHaveBeenCalled();
    expect(mockBrowser.execute).not.toHaveBeenCalled();
  });

  it('should hand the files an eval had no time for, and those past the batch, to the next evals', async () => {
    const paths = Array.from({ length: PUSHED_FILE_INDEX_BATCH_SIZE + 1 }, (_value, index) => `${String(index)}.md`);
    answerIndexEvals(JSON.stringify({ ...NOTHING_MISSING, remainingRelativePaths: ['198.md', '199.md'] }), JSON.stringify(NOTHING_MISSING));

    await transport.indexPushedFiles('/tmp/vault', paths);

    const scripts = getIndexScripts();
    expect(scripts).toHaveLength(2);
    expect(scripts[0]).not.toContain('"200.md"');
    expect(scripts[1]).toContain('"relativePaths":["198.md","199.md","200.md"]');
  });

  it('should stop at the first batch when the vault is not open', async () => {
    answerIndexEvals(JSON.stringify({ ...NOTHING_MISSING, isVaultOpen: false }));

    await transport.indexPushedFiles('/tmp/vault', Array.from({ length: PUSHED_FILE_INDEX_BATCH_SIZE + 1 }, (_value, index) => `${String(index)}.md`));

    expect(getIndexScripts()).toHaveLength(1);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('does not have /sdcard/Documents/vault open'));
  });

  it('should offer again only the files Obsidian did not take, and log a file that left the device', async () => {
    answerIndexEvals(
      JSON.stringify({ ...NOTHING_MISSING, goneRelativePaths: ['moved.md'], notIndexedRelativePaths: ['late.md'] }),
      JSON.stringify(NOTHING_MISSING)
    );

    await transport.indexPushedFiles('/tmp/vault', ['a.md', 'late.md', 'moved.md']);

    const scripts = getIndexScripts();
    expect(scripts).toHaveLength(2);
    expect(scripts[1]).toContain('"relativePaths":["late.md"]');
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('moved or deleted by the app: moved.md'));
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('did not take 1 pushed file(s) into the vault (attempt 1 of 3): late.md'));
  });

  it('should throw naming a file Obsidian never takes', async () => {
    const stuck = JSON.stringify({ ...NOTHING_MISSING, notIndexedRelativePaths: ['stuck.md'] });
    answerIndexEvals(stuck, stuck, stuck);

    await expect(transport.indexPushedFiles('/tmp/vault', ['a.md', 'stuck.md'])).rejects.toThrow(/not in `app\.vault` after 3 attempts: stuck\.md/);
    expect(getIndexScripts()).toHaveLength(3);
  });

  it('should say so when the page went away before it answered', async () => {
    answerIndexEvals(null);

    await expect(transport.indexPushedFiles('/tmp/vault', ['a.md'])).rejects.toThrow('Obsidian gave no answer when asked to index the files pushed to /sdcard/Documents/vault');
  });
});

describe('AppiumTransport.registerVault', () => {
  let transport: AppiumTransport;
  let mockBrowser: MockBrowser;

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    // Report a fully started, laid-out app so both startup phases resolve on the first probe.
    mockBrowser.execute.mockResolvedValue(STARTED_PROBE);
    mockExec.mockReset().mockResolvedValue('');
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });
  });

  it('should wait for SystemUI to apply its theme overlays before the reload that opens the vault', async () => {
    mockResolveSystemThemeVerdict
      .mockReturnValueOnce({ disabledOverlayNames: ['com.android.systemui:accent'], kind: 'pending' })
      .mockReturnValueOnce({ kind: 'unreadable', output: 'cmd: Can\'t find service: overlay' });

    await transport.registerVault('/tmp/my-vault');

    const overlayProbes = mockExec.mock.calls.filter((call) => Array.isArray(call[0]) && call[0].includes('cmd overlay list android'));
    expect(overlayProbes).toHaveLength(3);
    expect(ensureNonNullable(overlayProbes[0])[0]).toEqual(['adb', '-s', 'emulator-5554', 'shell', 'cmd overlay list android']);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('(disabled: com.android.systemui:accent; timeout: 240000ms)'));
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringMatching(/theme overlays on device emulator-5554 are applied after \d+ms/));
  });

  it('should warn and open the vault anyway when the theme is not applied within its budget', async () => {
    mockResolveSystemThemeVerdict.mockReturnValue({ disabledOverlayNames: ['com.android.systemui:accent'], kind: 'pending' });
    try {
      const shortTransport = new AppiumTransport({
        browser: strictProxy<Browser>(mockBrowser),
        deviceId: 'emulator-5554',
        platform: 'android',
        systemThemeReadyTimeoutInMilliseconds: 20
      });

      await shortTransport.registerVault('/tmp/my-vault');

      expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('were not applied within 20ms (still disabled: com.android.systemui:accent)'));
      expect(mockBrowser.execute).toHaveBeenCalled();
    } finally {
      mockResolveSystemThemeVerdict.mockImplementation(() => ({ kind: 'settled', overlayCount: 3 }));
    }
  });

  it('should skip the system-theme wait when its budget is 0', async () => {
    const noThemeTransport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android',
      systemThemeReadyTimeoutInMilliseconds: 0
    });

    await noThemeTransport.registerVault('/tmp/my-vault');

    expect(mockExec.mock.calls.some((call) => Array.isArray(call[0]) && call[0].includes('cmd overlay list android'))).toBe(false);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Skipping the system-theme wait on device emulator-5554'));
  });

  it('should push .obsidian/app.json marker to device vault path via adb', async () => {
    await transport.registerVault('/tmp/my-vault');

    const pushCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('push');
    });

    expect(pushCall).toBeDefined();
    const command = ensureNonNullable(pushCall)[0] as string[];
    expect(command).toContain('-s');
    expect(command).toContain('emulator-5554');
    expect(command.at(-1)).toBe('/sdcard/Documents/my-vault/.obsidian/app.json');
    expect(vi.mocked(writeFile)).toHaveBeenCalledWith(command.at(-2), '{"mobileNativeInterface":false}', 'utf-8');
  });

  it('should create the .obsidian directory on the device before pushing the marker', async () => {
    await transport.registerVault('/tmp/my-vault');

    const mkdirCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('mkdir');
    });

    expect(mkdirCall).toBeDefined();
    const command = ensureNonNullable(mkdirCall)[0] as string[];
    expect(command).toContain('-p');
    expect(command.at(-1)).toBe('/sdcard/Documents/my-vault/.obsidian');
  });

  // The defect this suite exists to keep fixed: `register` pushes the whole vault — the run's real
  // `app.json`, headless defaults and all — and then `registerVault` used to `adb push` the 2-byte
  // `{}` marker straight over it. `adb push` truncates, so `alwaysUpdateLinks: true` was destroyed one
  // call after it arrived, and every Android rename that touched links stopped on the interactive
  // "Update links?" sheet. Nothing here asserted it, on either side: the host-side write is proved
  // against a mocked `node:fs`, and the Android integration suites asserted nothing about `app.json`.
  it('should NOT push the marker over an app.json the device already has', async () => {
    mockExec.mockReset().mockImplementation((command: string | string[]) => {
      return Promise.resolve(Array.isArray(command) && command.includes('cat') ? '{"alwaysUpdateLinks":true,"settingsPopoutWindow":false}' : '');
    });

    await transport.registerVault('/tmp/my-vault');

    const pushCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('push');
    });

    expect(pushCall).toBeUndefined();
  });

  it('should read the device-side app.json before deciding whether to push the marker', async () => {
    await transport.registerVault('/tmp/my-vault');

    const catCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('cat');
    });

    expect(catCall).toBeDefined();
    const command = ensureNonNullable(catCall)[0] as string[];
    expect(command).toContain('emulator-5554');
    expect(command.at(-1)).toBe('/sdcard/Documents/my-vault/.obsidian/app.json');
  });

  // Why the probe reads the file instead of testing for it. `adb shell` merges the device's stderr
  // into stdout on a legacy shell protocol, and the failure message names the very path it was asked
  // about — so a `ls -d` + `includes(path)` probe reports a MISSING marker as present, skips the push
  // and leaves a vault Obsidian will not open. Output that does not parse has to mean "push".
  it('should still push the marker when the probe comes back as an error message naming the path', async () => {
    mockExec.mockReset().mockImplementation((command: string | string[]) => {
      return Promise.resolve(Array.isArray(command) && command.includes('cat') ? 'cat: /sdcard/Documents/my-vault/.obsidian/app.json: No such file or directory\n' : '');
    });

    await transport.registerVault('/tmp/my-vault');

    const pushCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('push');
    });

    expect(pushCall).toBeDefined();
  });

  it('should still push the marker when the probe throws outright', async () => {
    mockExec.mockReset().mockImplementation((command: string | string[]) => {
      return Array.isArray(command) && command.includes('cat') ? Promise.reject(new Error('Command timed out after 30000ms')) : Promise.resolve('');
    });

    await transport.registerVault('/tmp/my-vault');

    const pushCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('push');
    });

    expect(pushCall).toBeDefined();
  });

  it('should switch to WebView context before configuring localStorage', async () => {
    await transport.registerVault('/tmp/my-vault');

    expect(mockBrowser.switchContext).toHaveBeenCalledWith('WEBVIEW_md.obsidian');
  });

  it('should execute localStorage configuration with device vault path', async () => {
    await transport.registerVault('/tmp/my-vault');

    // The execute call sets localStorage entries, and prunes earlier runs' temp-vault registrations.
    expect(mockBrowser.execute).toHaveBeenCalledWith(
      expect.any(Function),
      '/sdcard/Documents/my-vault',
      '/sdcard/Documents/temp-vault-'
    );
  });

  it('should not pass a prune prefix when leftover sweeping is disabled', async () => {
    const noSweepTransport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android',
      shouldSweepLeftovers: false
    });

    await noSweepTransport.registerVault('/tmp/my-vault');

    expect(mockBrowser.execute).toHaveBeenCalledWith(
      expect.any(Function),
      '/sdcard/Documents/my-vault',
      ''
    );
  });

  it('should install the write-loss guard once the layout is ready', async () => {
    await transport.registerVault('/tmp/my-vault');

    expect(mockBrowser.execute).toHaveBeenLastCalledWith(installAndroidWriteLossGuard);
  });

  it('should report the rewrites the guard made before the reload discards them', async () => {
    vi.mocked(log).mockClear();
    mockBrowser.execute.mockResolvedValueOnce(['note.md (5 bytes, attempt 1)']);

    await transport.registerVault('/tmp/my-vault');

    expect(mockBrowser.execute).toHaveBeenNthCalledWith(1, drainAndroidWriteLossRewrites);
    expect(vi.mocked(log)).toHaveBeenCalledWith(
      '[android-write-loss-guard] Re-wrote 1 file(s) the emulator wrote empty: note.md (5 bytes, attempt 1)'
    );
  });

  it('should finish registering when the guard cannot be installed', async () => {
    vi.mocked(log).mockClear();
    mockBrowser.execute.mockImplementation((script: unknown): unknown => {
      return script === installAndroidWriteLossGuard ? Promise.reject(new Error('no such window')) : Promise.resolve(STARTED_PROBE);
    });

    await transport.registerVault('/tmp/my-vault');

    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Could not install the write-loss guard'));
  });
});

describe('AppiumTransport.unregisterVault', () => {
  let transport: AppiumTransport;
  let mockBrowser: MockBrowser;

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    mockBrowser.execute.mockResolvedValue(true);
    mockExec.mockReset().mockResolvedValue('');
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });
  });

  it('should remove the vault directory from the device', async () => {
    await transport.unregisterVault('/tmp/my-vault');

    const rmCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('rm');
    });

    expect(rmCall).toBeDefined();
    const command = ensureNonNullable(rmCall)[0] as string[];
    expect(command).toContain('-rf');
    expect(command.at(-1)).toBe('/sdcard/Documents/my-vault');
  });

  it('should still remove the vault directory when the WebView is gone', async () => {
    mockBrowser.execute.mockRejectedValue(new Error('no such window: target window already closed'));

    await transport.unregisterVault('/tmp/my-vault');

    const rmCall = mockExec.mock.calls.find((call) => {
      const command = call[0];
      return Array.isArray(command) && command[0] === 'adb' && command.includes('rm');
    });

    expect(rmCall).toBeDefined();
    const command = ensureNonNullable(rmCall)[0] as string[];
    expect(command.at(-1)).toBe('/sdcard/Documents/my-vault');
  });
});

describe('AppiumTransport startup budgets', () => {
  let mockBrowser: MockBrowser;

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    // Report a fully started, laid-out app so registerVault resolves without waiting.
    mockBrowser.execute.mockResolvedValue(STARTED_PROBE);
    vi.mocked(log).mockClear();
  });

  it('recovers the picker inside the startup budget and opens only once', async () => {
    const deviceVaultPath = '/sdcard/Documents/my-vault';
    const waiting = { hasApp: false, hasWorkspace: false, isLayoutReady: false, vaultPath: null };
    mockBrowser.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...waiting, pickerAction: 'selected-vault' })
      .mockResolvedValueOnce({ ...waiting, pickerAction: 'opened-vault' })
      .mockResolvedValue(STARTED_PROBE);
    const transport = new AppiumTransport({ browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await transport.registerVault('/tmp/my-vault');
    const probes = mockBrowser.execute.mock.calls.filter(([callback]) => callback === probeMobileVaultStartup);
    expect(probes.map(([, params]): unknown => params)).toEqual([
      { deviceVaultPath, shouldRecoverPicker: true, shouldRestoreRegistration: true },
      { deviceVaultPath, shouldRecoverPicker: true, shouldRestoreRegistration: true },
      { deviceVaultPath, shouldRecoverPicker: false, shouldRestoreRegistration: true },
      { deviceVaultPath, shouldRecoverPicker: false, shouldRestoreRegistration: true }
    ]);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Picker recovery: opened-vault'));
  });

  it('spaces registration restores and counts them in the timeout message', async () => {
    let now = 1_000_000;
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 1000;
      return now;
    });
    try {
      mockBrowser.execute.mockImplementation((callback: unknown, params?: ProbeMobileVaultStartupParams): unknown =>
        Promise.resolve(
          callback === probeMobileVaultStartup
            ? {
              hasApp: false,
              hasWorkspace: false,
              isLayoutReady: false,
              pickerAction: params?.shouldRestoreRegistration ? 'restored-registration' : 'waiting',
              vaultPath: null
            }
            : null
        )
      );
      const transport = new AppiumTransport({ appStartTimeoutInMilliseconds: 40_000, browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
      await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow('registration restores: 3.');
      const restoreFlags = mockBrowser.execute.mock.calls
        .filter(([callback]) => callback === probeMobileVaultStartup)
        .map(([, params]) => (params as ProbeMobileVaultStartupParams).shouldRestoreRegistration);
      expect(restoreFlags.filter(Boolean)).toHaveLength(3);
      expect(restoreFlags[1]).toBe(false);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('names the requested and live vault when startup never reaches the requested vault', async () => {
    mockBrowser.execute.mockResolvedValue({ hasApp: false, hasWorkspace: false, isLayoutReady: false, pickerAction: 'waiting', vaultPath: '/sdcard/Documents/old' });
    const transport = new AppiumTransport({ appStartTimeoutInMilliseconds: 1, browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow('Requested vault: /sdcard/Documents/my-vault; live vault: /sdcard/Documents/old');
  });

  it('adds what the page showed to an app-start timeout', async () => {
    const waiting = { hasApp: false, hasWorkspace: false, isLayoutReady: false, pickerAction: 'waiting', vaultPath: null };
    mockBrowser.execute.mockImplementation((callback: unknown): unknown =>
      Promise.resolve(
        callback === snapshotMobileVaultPicker
          ? {
            actionNames: ['other'],
            bodyClass: 'is-mobile',
            bodyText: 'Vaults',
            detailsPath: null,
            modalTitles: [],
            pickerLayout: 'onboarding',
            registeredVaults: ['/sdcard/Documents/my-vault'],
            screenClasses: ['mod-main'],
            selectedVault: '/sdcard/Documents/my-vault'
          }
          : waiting
      )
    );
    const transport = new AppiumTransport({ appStartTimeoutInMilliseconds: 1, browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow('Page snapshot: picker onboarding; screens ["mod-main"]; actions ["other"];');
  });

  it('says when the page could not be snapshot after an app-start timeout', async () => {
    const waiting = { hasApp: false, hasWorkspace: false, isLayoutReady: false, pickerAction: 'waiting', vaultPath: null };
    mockBrowser.execute.mockImplementation((callback: unknown): unknown => callback === snapshotMobileVaultPicker ? Promise.reject(new Error('no such window')) : Promise.resolve(waiting));
    const transport = new AppiumTransport({ appStartTimeoutInMilliseconds: 1, browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow('Page snapshot: unavailable.');
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Could not snapshot the page'));
  });

  it('should default the app-start timeout to 180000ms', async () => {
    const transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });

    await transport.registerVault('/tmp/my-vault');

    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Waiting for the app to start (timeout=180000ms)'));
  });

  it('should use the configured appStartTimeoutInMilliseconds', async () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 23_456;
    const transport = new AppiumTransport({
      appStartTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS,
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });

    await transport.registerVault('/tmp/my-vault');

    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Waiting for the app to start (timeout=23456ms)'));
  });

  it('should default the layout-ready timeout to 90000ms', async () => {
    const transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });

    await transport.registerVault('/tmp/my-vault');

    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Waiting for layout ready (timeout=90000ms)'));
  });

  it('should use the configured layoutReadyTimeoutInMilliseconds', async () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 12_345;
    const transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      layoutReadyTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS,
      platform: 'android'
    });

    await transport.registerVault('/tmp/my-vault');

    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('Waiting for layout ready (timeout=12345ms)'));
  });

  it('should not start the layout-ready clock until the app has started', async () => {
    mockBrowser.execute
      // The write-loss guard's rewrites, drained before the reload discards them.
      .mockResolvedValueOnce([])
      // The localStorage write that triggers the reload.
      .mockResolvedValueOnce(undefined)
      // The app is still cold-starting: the WebView answers, but there is no `app` yet.
      .mockResolvedValueOnce({ hasApp: false, hasWorkspace: false, isLayoutReady: false })
      .mockResolvedValue(STARTED_PROBE);

    const transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });

    await transport.registerVault('/tmp/my-vault');

    const messages = vi.mocked(log).mock.calls.map(([message]) => message);
    const appStartNotSatisfiedIndex = messages.findIndex((message) => message.includes('Phase "app-start" not satisfied yet: no-app'));
    const layoutClockStartedIndex = messages.findIndex((message) => message.includes('Waiting for layout ready'));

    expect(appStartNotSatisfiedIndex).toBeGreaterThanOrEqual(0);
    // The tight budget's clock is announced only after the generous one is satisfied.
    expect(layoutClockStartedIndex).toBeGreaterThan(appStartNotSatisfiedIndex);
  });

  it('should report the furthest milestone and the probe timings when a budget runs out', async () => {
    const SHORT_TIMEOUT_IN_MILLISECONDS = 600;
    mockBrowser.execute
      // The write-loss guard's rewrites, drained before the reload discards them.
      .mockResolvedValueOnce([])
      // The localStorage write that triggers the reload.
      .mockResolvedValueOnce(undefined)
      // The WebView never comes back.
      .mockRejectedValue(new Error('no such window: target window already closed'));

    const transport = new AppiumTransport({
      appStartTimeoutInMilliseconds: SHORT_TIMEOUT_IN_MILLISECONDS,
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });

    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow(
      /Obsidian Mobile did not finish starting within 600ms[\s\S]*never answered a single probe[\s\S]*slowest round-trip/
    );
  });

  it('brings the app to the foreground when only its process is running', async () => {
    mockBrowser.queryAppState.mockResolvedValue(3);
    mockBrowser.execute.mockResolvedValue(STARTED_PROBE);

    const transport = new AppiumTransport({ browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await transport.registerVault('/tmp/my-vault');

    expect(mockBrowser.activateApp).toHaveBeenCalledBefore(mockBrowser.switchContext);
  });

  // C468: every probe after the session ended answered "A session is either terminated or not started",
  // And the poll spent the whole 180s app-start budget on it before reporting "no-webview".
  it('fails at once, naming the session, when the session has ended', async () => {
    mockBrowser.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('WebDriverError: A session is either terminated or not started when running "execute/sync" with method "POST"'));

    const transport = new AppiumTransport({ browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    const start = Date.now();

    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow(/The Appium session ended while waiting for phase "app-start"/);
    expect(Date.now() - start).toBeLessThan(5000);
    expect(mockBrowser.execute.mock.calls.filter(([callback]) => callback === probeMobileVaultStartup)).toHaveLength(1);
  });

  // C468 retry / C512 / C520 / C531: after the window closed, re-selecting the same context "succeeded"
  // While ChromeDriver kept the dead handle, so every probe answered "no such window" until the budget ran out.
  it('re-attaches ChromeDriver to a live window when its window closed, and carries on', async () => {
    mockBrowser.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('no such window: target window already closed\nfrom unknown error: web view not found'))
      .mockResolvedValue(STARTED_PROBE);

    const transport = new AppiumTransport({ browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await transport.registerVault('/tmp/my-vault');

    expect(mockBrowser.switchToWindow).toHaveBeenCalledWith('CDwindow-new');
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('recovering (attempt 1)'));
  });

  it('re-selects the context through NATIVE_APP when ChromeDriver lists no window', async () => {
    // One for the context switch the registration makes, then none for the recovery.
    mockBrowser.getWindowHandles.mockResolvedValueOnce(['CDwindow-old']).mockResolvedValueOnce([]);
    mockBrowser.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('no such window: target window already closed'))
      .mockResolvedValue(STARTED_PROBE);

    const transport = new AppiumTransport({ browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });
    await transport.registerVault('/tmp/my-vault');

    const switches = mockBrowser.switchContext.mock.calls.map(([context]): unknown => context);
    expect(switches.slice(-2)).toEqual(['NATIVE_APP', 'WEBVIEW_md.obsidian']);
  });

  it('counts the window recoveries in the timeout message', async () => {
    mockBrowser.execute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('no such window: target window already closed'));

    const transport = new AppiumTransport({ appStartTimeoutInMilliseconds: 600, browser: strictProxy<Browser>(mockBrowser), deviceId: 'emulator-5554', platform: 'android' });

    await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow('WebView window recoveries: 1;');
  });
});

describe('AppiumTransport.evaluate', () => {
  let transport: AppiumTransport;
  let mockBrowser: MockBrowser;

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android'
    });
  });

  it('should not use cwd for targeting (mobile uses WebView context)', async () => {
    mockBrowser.execute.mockResolvedValue('"result"');

    // CWD is ignored on mobile — the test verifies it doesn't throw
    // regardless of what cwd is passed.
    const result = await transport.evaluate('"hello"', { cwd: '/nonexistent/path' });
    expect(result).toBe('"result"');
  });

  it('should return (no output) for null results', async () => {
    mockBrowser.execute.mockResolvedValue(null);

    const result = await transport.evaluate('"hello"', { cwd: '/tmp' });
    expect(result).toBe('(no output)');
  });

  it('should return (no output) for undefined results', async () => {
    mockBrowser.execute.mockResolvedValue(undefined);

    const result = await transport.evaluate('"hello"', { cwd: '/tmp' });
    expect(result).toBe('(no output)');
  });

  /**
   * Routes the readiness probe the transport sends after a window recovery to `probeResults` (one per call,
   * the last repeated), and every other script to `evalResults`.
   */
  function routeExecute(evalResults: readonly (Error | string)[], probeResults: readonly unknown[] = [READY_AFTER_RECOVERY]): void {
    let evalIndex = 0;
    let probeIndex = 0;
    mockBrowser.execute.mockImplementation((script: unknown): unknown => {
      if (script === probeAppReadyAfterWindowRecovery) {
        const result = probeResults[Math.min(probeIndex, probeResults.length - 1)];
        probeIndex++;
        return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
      }
      const result = evalResults[Math.min(evalIndex, evalResults.length - 1)];
      evalIndex++;
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    });
  }

  function countEvalCalls(): number {
    return mockBrowser.execute.mock.calls.filter(([script]) => script !== probeAppReadyAfterWindowRecovery).length;
  }

  it('re-attaches ChromeDriver and retries the same eval once when it found its window closed', async () => {
    routeExecute([new Error('no such window: target window already closed\nfrom unknown error: web view not found'), '"ok"']);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).resolves.toBe('"ok"');
    expect(mockBrowser.switchToWindow).toHaveBeenCalledWith('CDwindow-new');
    expect(countEvalCalls()).toBe(2);
  });

  it('retries a closed window only once, and re-attaches again on the next eval', async () => {
    routeExecute([new Error('no such window: target window already closed'), new Error('no such window: target window already closed'), '"ok"']);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow('no such window');
    expect(countEvalCalls()).toBe(2);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).resolves.toBe('"ok"');
    // The context switch before the first eval, then one recovery per failed eval.
    expect(mockBrowser.switchToWindow).toHaveBeenCalledTimes(3);
  });

  it('runs an eval in Obsidian\'s own window, not in a sidebar page', async () => {
    let currentHandle = '';
    mockBrowser.getWindowHandles.mockResolvedValue(['main', 'sidebar-left', 'sidebar-right']);
    mockBrowser.switchToWindow.mockImplementation((handle: string): unknown => {
      currentHandle = handle;
      return noopAsync();
    });
    mockBrowser.execute.mockImplementation((script: unknown): unknown => Promise.resolve(script === checkHasLocalStorage ? currentHandle === 'main' : `"${currentHandle}"`));

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).resolves.toBe('"main"');
  });

  it('names the windows it refused when none of them is Obsidian\'s', async () => {
    transport = new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android',
      webviewTimeoutInMilliseconds: 100
    });
    mockBrowser.getWindowHandles.mockResolvedValue(['sidebar-left', 'sidebar-right']);
    mockBrowser.execute.mockResolvedValue(false);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow(
      /Could not switch to Obsidian's page in the WEBVIEW_md\.obsidian context within 100ms: [\s\S]*sidebar-left: no localStorage/
    );
  });

  it('waits for Obsidian\'s app in the recovered window before retrying the eval', async () => {
    vi.useFakeTimers();
    try {
      const notReady: AppReadyAfterWindowRecoveryProbe = { hasApp: false, hasPlugins: false, isLayoutReady: false };
      const noPlugins: AppReadyAfterWindowRecoveryProbe = { hasApp: true, hasPlugins: false, isLayoutReady: false };
      routeExecute([new Error('no such window: target window already closed'), '"ok"'], [notReady, noPlugins, READY_AFTER_RECOVERY]);

      const result = transport.evaluate('"hello"', { cwd: '/tmp' });
      await vi.runAllTimersAsync();
      await expect(result).resolves.toBe('"ok"');

      const scripts = mockBrowser.execute.mock.calls.map(([script]) => script === probeAppReadyAfterWindowRecovery ? 'probe' : 'eval');
      expect(scripts).toEqual(['eval', 'probe', 'probe', 'probe', 'eval']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails with a named error when the recovered window never gets Obsidian\'s app', async () => {
    vi.useFakeTimers();
    try {
      transport = new AppiumTransport({
        appStartTimeoutInMilliseconds: 2000,
        browser: strictProxy<Browser>(mockBrowser),
        deviceId: 'emulator-5554',
        platform: 'android'
      });
      routeExecute([new Error('no such window: target window already closed'), '"ok"'], [{ hasApp: false, hasPlugins: false, isLayoutReady: false }]);

      const result = transport.evaluate('"hello"', { cwd: '/tmp' });
      const assertion = expect(result).rejects.toThrow('After a WebView window recovery, Obsidian Mobile was not ready within 2000ms');
      await vi.runAllTimersAsync();
      await assertion;
      expect(countEvalCalls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails at once when the session ends while waiting after a window recovery', async () => {
    routeExecute([new Error('no such window: target window already closed'), '"ok"'], [new Error('A session is either terminated or not started')]);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow('The Appium session ended while waiting for Obsidian');
    expect(countEvalCalls()).toBe(1);
  });

  describe('when Android stopped Obsidian for a package update', () => {
    const KILL_LOG = '1798266282\n1798266279.500  1034  1100 I ActivityManager: Killing 7013:md.obsidian/u0a212 (adj 0): stop com.google.android.webview due to installPackageLI';
    const SESSION_DELETED = new Error('invalid session id: session deleted as the browser has closed the connection');

    beforeEach(() => {
      mockExec.mockReset().mockImplementation(async (command) => noopAsync().then(() => command.includes(PACKAGE_UPDATE_KILL_QUERY) ? KILL_LOG : ''));
    });

    it('names the update when the eval finds the session ended', async () => {
      routeExecute([SESSION_DELETED]);

      const error = await transport.evaluate('"hello"', { cwd: '/tmp' }).catch((evalError) => evalError);
      expect(error).toBeInstanceOf(PackageUpdateKillError);
      expect((error as Error).cause).toBe(SESSION_DELETED);
      expect(countEvalCalls()).toBe(1);
    });

    it('fails at once when ChromeDriver no longer fits the WebView', async () => {
      mockBrowser.switchContext.mockRejectedValue(new Error('Can\'t restart when we\'re not online when running "context"'));

      await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow(PackageUpdateKillError);
      expect(mockBrowser.switchContext).toHaveBeenCalledTimes(1);
    });

    it('is not hidden by the window recovery', async () => {
      routeExecute([new Error('no such window: target window already closed')]);
      mockBrowser.getWindowHandles.mockResolvedValueOnce(['CDwindow-old']).mockRejectedValue(new Error('no such window'));
      mockBrowser.switchContext
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue(new Error('This version of ChromeDriver only supports Chrome version 155'));

      await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow(PackageUpdateKillError);
    });

    it('is named by the startup poll', async () => {
      mockBrowser.execute.mockResolvedValueOnce([]).mockResolvedValueOnce(undefined).mockRejectedValue(SESSION_DELETED);

      await expect(transport.registerVault('/tmp/my-vault')).rejects.toThrow(PackageUpdateKillError);
    });

    it('is named by the lost-eval diagnosis', async () => {
      routeExecute([SESSION_DELETED]);

      await expect(transport.describeLostEvalResult(Date.now())).resolves.toContain('`com.google.android.webview` was updated');
    });

    it('does not ask the device about an unrelated error', async () => {
      routeExecute([new Error('javascript error: boom')]);

      await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow('boom');
      expect(mockExec).not.toHaveBeenCalledWith(expect.arrayContaining([PACKAGE_UPDATE_KILL_QUERY]), expect.anything());
    });
  });

  it('reports the driver error itself when the device log cannot be read', async () => {
    mockExec.mockReset().mockRejectedValue(new Error('adb is gone'));
    routeExecute([new Error('invalid session id')]);

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow('invalid session id');
  });

  it('does not retry an error that is not a closed window', async () => {
    mockBrowser.execute.mockRejectedValueOnce(new Error('javascript error: boom'));

    await expect(transport.evaluate('"hello"', { cwd: '/tmp' })).rejects.toThrow('boom');
    expect(mockBrowser.execute).toHaveBeenCalledTimes(1);
    // The context switch only: no recovery.
    expect(mockBrowser.switchToWindow).toHaveBeenCalledTimes(1);
  });
});

describe('AppiumTransport when the Android framework fails', () => {
  const FIRST: SystemServerIdentity = { count: 1, kind: 'start-count', uptime: '9000' };
  const SECOND: SystemServerIdentity = { count: 2, kind: 'start-count', uptime: '193000' };
  const SERVICES = FRAMEWORK_SERVICE_NAMES.map((name) => `Service ${name}: found`).join('\n');
  const HEALTHY = `count=1\nuptime=9000\npid=624\n${SERVICES}`;
  const DYING = 'count=1\nuptime=9000\npid=\nService settings: not found';
  const RESTARTED = `count=2\nuptime=193000\npid=2214\n${SERVICES}`;
  const DEATH_LINE = '12-28 22:36:31.683   624   655 W Watchdog: *** WATCHDOG KILLING SYSTEM PROCESS: Blocked in monitor';
  const BLOCKED = '*** SERVICE \'activity\' DUMP TIMEOUT (5000ms) EXPIRED ***';
  const SESSION_GONE = new Error('A session is either terminated or not started');
  const EVAL_OPTIONS = { cwd: '/tmp' };

  let mockBrowser: MockBrowser;

  interface DeviceAnswers {
    readonly activityManager?: string;
    readonly probes: readonly string[];
  }

  /**
   * Answers the diagnosis queries; the last framework probe repeats.
   */
  function answerDevice(answers: DeviceAnswers): void {
    let probeIndex = 0;
    mockExec.mockReset().mockResolvedValue('');
    mockRunAdbText.mockReset().mockImplementation(async ({ commandArguments }) => {
      await noopAsync();
      if (commandArguments.includes(buildFrameworkProbeScript())) {
        const answer = answers.probes[Math.min(probeIndex, answers.probes.length - 1)];
        probeIndex++;
        return answer ?? '';
      }
      if (commandArguments.includes(ACTIVITY_MANAGER_PROBE_SCRIPT)) {
        return answers.activityManager ?? 'ACTIVITY MANAGER LRU PROCESSES';
      }
      return commandArguments.includes(SYSTEM_SERVER_DEATH_QUERY) ? DEATH_LINE : '';
    });
  }

  function createTransport(config: Partial<AppiumTransportConfig> = {}): AppiumTransport {
    return new AppiumTransport({
      browser: strictProxy<Browser>(mockBrowser),
      deviceId: 'emulator-5554',
      platform: 'android',
      systemServerIdentity: FIRST,
      ...config
    });
  }

  function endSessionDuringStartup(browser: MockBrowser): void {
    browser.execute.mockResolvedValueOnce([]).mockResolvedValueOnce(undefined).mockRejectedValue(SESSION_GONE);
  }

  beforeEach(() => {
    mockBrowser = createMockBrowser();
    vi.mocked(log).mockClear();
  });

  it('names the restart and the watchdog line when an eval loses its session', async () => {
    answerDevice({ probes: [DYING, RESTARTED] });
    mockBrowser.execute.mockRejectedValue(SESSION_GONE);

    const error = await createTransport().evaluate('1', EVAL_OPTIONS).catch((evalError) => evalError);
    expect(error).toBeInstanceOf(AndroidFrameworkFailureError);
    expect((error as Error).message).toContain('start count 1 -> 2');
    expect((error as Error).message).toContain(DEATH_LINE);
    expect((error as Error).cause).toBe(SESSION_GONE);
    expect(mockBrowser.execute).toHaveBeenCalledTimes(1);
  });

  it('names a blocked framework when an eval outlasts its cap', async () => {
    answerDevice({ activityManager: BLOCKED, probes: [HEALTHY] });
    mockBrowser.execute.mockReturnValue(
      new Promise(() => {
        // Never settles, as an Execute Script on a blocked guest.
      })
    );

    const error = await createTransport({ scriptTimeoutInMilliseconds: 10 }).evaluate('1', EVAL_OPTIONS).catch((evalError) => evalError);
    expect(error).toBeInstanceOf(AndroidFrameworkFailureError);
    expect((error as Error).message).toContain('The Android framework is blocked');
    expect((error as Error).cause).toBeInstanceOf(EvalCapExceededError);
  });

  it('blames the closure for the cap when the framework is healthy', async () => {
    answerDevice({ probes: [HEALTHY] });
    mockBrowser.execute.mockReturnValue(
      new Promise(() => {
        // Never settles.
      })
    );

    await expect(createTransport({ scriptTimeoutInMilliseconds: 10 }).evaluate('1', EVAL_OPTIONS)).rejects.toThrow(EvalCapExceededError);
  });

  it.each([
    ['the framework is healthy', HEALTHY],
    ['the device does not answer', 'error: device offline']
  ])('reports an eval error as it came when %s', async (_name, probe) => {
    answerDevice({ probes: [probe] });
    mockBrowser.execute.mockRejectedValue(SESSION_GONE);

    await expect(createTransport().evaluate('1', EVAL_OPTIONS)).rejects.toBe(SESSION_GONE);
  });

  it('names the restart when the preflight check fails', async () => {
    answerDevice({ probes: [RESTARTED] });
    mockBrowser.queryAppState.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await expect(createTransport().preflightCheck('/tmp/my-vault')).rejects.toThrow(AndroidFrameworkFailureError);
  });

  it('replaces the session and registers the vault once more after a restart', async () => {
    answerDevice({ probes: [RESTARTED] });
    endSessionDuringStartup(mockBrowser);
    mockBrowser.deleteSession.mockRejectedValue(SESSION_GONE);
    const replacement = createMockBrowser();
    replacement.execute.mockResolvedValue(STARTED_PROBE);
    const replaceSession = vi.fn().mockResolvedValue({
      browser: strictProxy<Browser>({ ...replacement, sessionId: 'second' }),
      systemServerIdentity: SECOND
    });
    const transport = createTransport({ replaceSession });

    await transport.registerVault('/tmp/my-vault');

    expect(replaceSession).toHaveBeenCalledTimes(1);
    expect(mockBrowser.deleteSession).toHaveBeenCalledTimes(1);
    expect(transport.getSessionInfo()).toEqual({ deviceId: 'emulator-5554', sessionId: 'second', systemServerIdentity: SECOND });
    await transport.dispose();
    expect(replacement.deleteSession).toHaveBeenCalledTimes(1);
  });

  it('replaces the session only once', async () => {
    answerDevice({ probes: [RESTARTED] });
    endSessionDuringStartup(mockBrowser);
    const replacement = createMockBrowser();
    endSessionDuringStartup(replacement);
    // The replacement's own framework restarted too, as far as its identity says.
    const replaceSession = vi.fn().mockResolvedValue({ browser: strictProxy<Browser>(replacement), systemServerIdentity: FIRST });

    await expect(createTransport({ replaceSession }).registerVault('/tmp/my-vault')).rejects.toThrow(AndroidFrameworkFailureError);
    expect(replaceSession).toHaveBeenCalledTimes(1);
  });

  it('waits for the watchdog when the setup finds the framework blocked', async () => {
    answerDevice({ activityManager: BLOCKED, probes: [HEALTHY, HEALTHY, RESTARTED] });
    endSessionDuringStartup(mockBrowser);
    const replacement = createMockBrowser();
    replacement.execute.mockResolvedValue(STARTED_PROBE);
    const replaceSession = vi.fn().mockResolvedValue({ browser: strictProxy<Browser>(replacement), systemServerIdentity: SECOND });

    await createTransport({ replaceSession }).registerVault('/tmp/my-vault');

    expect(replaceSession).toHaveBeenCalledTimes(1);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining('waiting for Android\'s watchdog'));
  });

  it('fails the setup at once, with its own error, when the framework is healthy', async () => {
    answerDevice({ probes: [HEALTHY] });
    endSessionDuringStartup(mockBrowser);
    const replaceSession = vi.fn();

    await expect(createTransport({ replaceSession }).registerVault('/tmp/my-vault')).rejects.toThrow('The Appium session ended while waiting for phase "app-start"');
    expect(replaceSession).not.toHaveBeenCalled();
  });

  it('names the restart without a retry when the session belongs to another process', async () => {
    answerDevice({ probes: [RESTARTED] });
    endSessionDuringStartup(mockBrowser);

    await expect(createTransport().registerVault('/tmp/my-vault')).rejects.toThrow(AndroidFrameworkFailureError);
  });
});
