import {
  describe,
  expect,
  it
} from 'vitest';

import type { ObsidianAndroidAppiumTransportOptions } from '../transport/transport-options.ts';

import {
  parseDisablePlayStoreOutput,
  willDisablePlayStore
} from './play-store.ts';

const OPTIONS: ObsidianAndroidAppiumTransportOptions = {
  appiumUrl: 'http://localhost:4723',
  avdName: 'obsidian_test',
  type: 'obsidian-android-appium'
};

describe('parseDisablePlayStoreOutput', () => {
  it('reads a package that is off now', () => {
    expect(parseDisablePlayStoreOutput('Package com.android.vending new state: disabled-user\n')).toBe('disabled');
  });

  it('reads an image without the Play Store', () => {
    expect(parseDisablePlayStoreOutput('Exception occurred while executing: java.lang.IllegalArgumentException: Unknown package: com.android.vending')).toBe('absent');
  });

  it('reads anything else as a failure', () => {
    expect(parseDisablePlayStoreOutput('cmd: Can\'t find service: package')).toBe('failed');
  });
});

describe('willDisablePlayStore', () => {
  it('is on by default', () => {
    expect(willDisablePlayStore(OPTIONS)).toBe(true);
  });

  it('follows the option', () => {
    expect(willDisablePlayStore({ ...OPTIONS, shouldDisablePlayStore: false })).toBe(false);
  });
});
