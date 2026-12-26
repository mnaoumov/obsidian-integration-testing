import {
  describe,
  expect,
  it
} from 'vitest';

import { ensureNonNullable } from '../type-guards.ts';
import {
  checkIsLostBrowserError,
  findPackageUpdateKill,
  PackageUpdateKillError
} from './package-update-kill.ts';

const APP_ID = 'md.obsidian';
const KILL_LINE = '1798266279.500  1034  1100 I ActivityManager: Killing 7013:md.obsidian/u0a212 (adj 0): stop com.google.android.webview due to installPackageLI';

describe('findPackageUpdateKill', () => {
  it('finds the force-stop, its age and the updated package', () => {
    expect(findPackageUpdateKill({ appId: APP_ID, output: `1798266282\n--------- beginning of system\r\n   ${KILL_LINE}\r\n` })).toEqual({
      ageInMilliseconds: 2500,
      logLine: KILL_LINE,
      packageName: 'com.google.android.webview'
    });
  });

  it('takes the newest of several', () => {
    const newer = KILL_LINE.replace('1798266279.500', '1798266281.000');
    expect(findPackageUpdateKill({ appId: APP_ID, output: `1798266282\n${KILL_LINE}\n${newer}` })?.ageInMilliseconds).toBe(1000);
  });

  it('reads a force-stop stamped after the clock was read as just now', () => {
    expect(findPackageUpdateKill({ appId: APP_ID, output: `1798266279\n${KILL_LINE}` })?.ageInMilliseconds).toBe(0);
  });

  it('ignores a force-stop that belongs to an earlier run', () => {
    expect(findPackageUpdateKill({ appId: APP_ID, output: `1798269880\n${KILL_LINE}` })).toBeNull();
  });

  it.each([
    ['another app was stopped', KILL_LINE.replace('md.obsidian', 'com.android.chrome')],
    ['an app whose id only starts the same was stopped', KILL_LINE.replace('md.obsidian', 'md.obsidian.beta')],
    ['the app was killed for another reason', '1798266279.500  1034  1100 I ActivityManager: Killing 7013:md.obsidian/u0a212 (adj 900): empty #17'],
    ['the log is empty', '']
  ])('finds nothing when %s', (_name, logText) => {
    expect(findPackageUpdateKill({ appId: APP_ID, output: `1798266282\n${logText}` })).toBeNull();
  });

  it.each(['', 'adb: device offline'])('finds nothing without the device clock (%j)', (firstLine) => {
    expect(findPackageUpdateKill({ appId: APP_ID, output: `${firstLine}\n${KILL_LINE}` })).toBeNull();
  });
});

describe('checkIsLostBrowserError', () => {
  it('recognizes what a replaced WebView leaves behind', () => {
    expect(checkIsLostBrowserError('session not created: This version of ChromeDriver only supports Chrome version 155')).toBe(true);
    expect(checkIsLostBrowserError('WebDriverError: Can\'t restart when we\'re not online when running "context"')).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(checkIsLostBrowserError('javascript error: boom')).toBe(false);
  });
});

describe('PackageUpdateKillError', () => {
  it('names the package, the age and the log line, and keeps the cause', () => {
    const cause = new Error('invalid session id');
    const kill = ensureNonNullable(findPackageUpdateKill({ appId: APP_ID, output: `1798266282\n${KILL_LINE}` }));
    const error = new PackageUpdateKillError({ cause, kill });

    expect(error.message).toContain('force-stopped Obsidian 3s ago because `com.google.android.webview` was updated');
    expect(error.message).toContain('shouldDisablePlayStore');
    expect(error.message).toContain(KILL_LINE);
    expect(error.cause).toBe(cause);
    expect(error.name).toBe('PackageUpdateKillError');
  });
});
