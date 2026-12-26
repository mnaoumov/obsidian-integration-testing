/**
 * @file
 *
 * Pure half of turning the Play Store off on an emulator the harness owns (AGENTS.md L111).
 *
 * The Play Store updates apps by itself some minutes after a boot, and an update of the WebView force-stops Obsidian in
 * the middle of a run.
 */

import type { ObsidianAndroidAppiumTransportOptions } from '../transport/transport-options.ts';

/**
 * The Play Store's package.
 */
export const PLAY_STORE_PACKAGE = 'com.android.vending';

/**
 * The `adb` arguments, after the device selector, that turn the Play Store off. The setting stays in the AVD.
 */
export const DISABLE_PLAY_STORE_ADB_ARGUMENTS: readonly string[] = ['shell', 'pm', 'disable-user', '--user', '0', PLAY_STORE_PACKAGE];

/**
 * What the device answered: turned off, no Play Store on the image, or anything else.
 */
export type DisablePlayStoreOutcome = 'absent' | 'disabled' | 'failed';

/**
 * Reads the answer of `pm disable-user`.
 *
 * @param output - Its standard output and error.
 * @returns The outcome.
 */
export function parseDisablePlayStoreOutput(output: string): DisablePlayStoreOutcome {
  if (/new state: disabled/i.test(output)) {
    return 'disabled';
  }
  return /Unknown package/i.test(output) ? 'absent' : 'failed';
}

/**
 * Resolves whether the harness turns the Play Store off on an emulator it owns.
 *
 * @param options - The Android Appium transport options.
 * @returns Whether to turn it off.
 */
export function willDisablePlayStore(
  // eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `ObsidianAndroidAppiumTransportOptions` is one transport options bag read by several helpers, so no per-owner name can satisfy them all.
  options: ObsidianAndroidAppiumTransportOptions
): boolean {
  return options.shouldDisablePlayStore ?? true;
}
