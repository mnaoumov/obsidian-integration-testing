import {
  describe,
  expect,
  it
} from 'vitest';

import type { ObsidianAndroidAppiumTransportOptions } from '../../transport/transport-options.ts';

import { DEFAULT_EVAL_CAP_IN_MILLISECONDS } from '../../eval/eval-cap.ts';
import {
  DEFAULT_APPIUM_DRIVER_LOAD_TIMEOUT_IN_MILLISECONDS,
  DEFAULT_APPIUM_START_TIMEOUT_IN_MILLISECONDS,
  DEFAULT_SESSION_CONNECTION_RETRY_TIMEOUT_IN_MILLISECONDS,
  resolveAppiumDriverLoadTimeoutInMilliseconds,
  resolveAppiumStartTimeoutInMilliseconds,
  resolveScriptTimeoutInMilliseconds,
  resolveSessionConnectionRetryTimeoutInMilliseconds,
  WEBVIEW_SCAN_CAPABILITIES
} from './appium-session-config.ts';

const BASE_OPTIONS: ObsidianAndroidAppiumTransportOptions = {
  appiumUrl: 'http://localhost:4723',
  avdName: 'obsidian_test',
  type: 'obsidian-android-appium'
};

describe('WEBVIEW_SCAN_CAPABILITIES', () => {
  // The driver skips `dumpsys activity cao`, which can deadlock `system_server`, only when both are `false`.
  it('should turn off both checks that make the driver dump the cached-app optimizer', () => {
    expect(WEBVIEW_SCAN_CAPABILITIES).toEqual({
      'appium:enableWebviewDetailsCollection': false,
      'appium:ensureWebviewsHavePages': false
    });
  });
});

describe('resolveAppiumStartTimeoutInMilliseconds', () => {
  it('should default to 180000ms when the option is omitted', () => {
    expect(resolveAppiumStartTimeoutInMilliseconds(BASE_OPTIONS)).toBe(180_000);
    expect(DEFAULT_APPIUM_START_TIMEOUT_IN_MILLISECONDS).toBe(180_000);
  });

  it('should use the provided value when the option is set', () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 300_000;
    expect(
      resolveAppiumStartTimeoutInMilliseconds({
        ...BASE_OPTIONS,
        appiumStartTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS
      })
    ).toBe(CUSTOM_TIMEOUT_IN_MILLISECONDS);
  });
});

describe('resolveAppiumDriverLoadTimeoutInMilliseconds', () => {
  it('should default to 600000ms when the option is omitted', () => {
    expect(resolveAppiumDriverLoadTimeoutInMilliseconds(BASE_OPTIONS)).toBe(600_000);
    expect(DEFAULT_APPIUM_DRIVER_LOAD_TIMEOUT_IN_MILLISECONDS).toBe(600_000);
  });

  it('should use the provided value when the option is set', () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 900_000;
    expect(
      resolveAppiumDriverLoadTimeoutInMilliseconds({
        ...BASE_OPTIONS,
        appiumDriverLoadTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS
      })
    ).toBe(CUSTOM_TIMEOUT_IN_MILLISECONDS);
  });
});

describe('resolveScriptTimeoutInMilliseconds', () => {
  // The number matters: it is the cap a closure runs under, and until it was declared here WebDriver
  // supplied the same 30s silently, which is what made an overrun read as a broken device.
  it('should default to 30000ms when the option is omitted', () => {
    expect(resolveScriptTimeoutInMilliseconds(BASE_OPTIONS)).toBe(30_000);
  });

  // The Android default is not merely equal to the shared cap, it IS the shared cap. Asserting the
  // identity is what stops the two drifting apart into a coincidence a reader has to guess at.
  it('should default to the shared per-eval cap', () => {
    expect(resolveScriptTimeoutInMilliseconds(BASE_OPTIONS)).toBe(DEFAULT_EVAL_CAP_IN_MILLISECONDS);
  });

  it('should use the provided value when the option is set', () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 45_000;
    expect(
      resolveScriptTimeoutInMilliseconds({
        ...BASE_OPTIONS,
        scriptTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS
      })
    ).toBe(CUSTOM_TIMEOUT_IN_MILLISECONDS);
  });
});

describe('resolveSessionConnectionRetryTimeoutInMilliseconds', () => {
  it('should default to 180000ms when the option is omitted', () => {
    expect(resolveSessionConnectionRetryTimeoutInMilliseconds(BASE_OPTIONS)).toBe(180_000);
    expect(DEFAULT_SESSION_CONNECTION_RETRY_TIMEOUT_IN_MILLISECONDS).toBe(180_000);
  });

  it('should use the provided value when the option is set', () => {
    const CUSTOM_TIMEOUT_IN_MILLISECONDS = 420_000;
    expect(
      resolveSessionConnectionRetryTimeoutInMilliseconds({
        ...BASE_OPTIONS,
        sessionConnectionRetryTimeoutInMilliseconds: CUSTOM_TIMEOUT_IN_MILLISECONDS
      })
    ).toBe(CUSTOM_TIMEOUT_IN_MILLISECONDS);
  });
});
