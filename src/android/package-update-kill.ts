/**
 * @file
 *
 * Recognizes that Android force-stopped Obsidian because a package it uses was updated, and says so.
 *
 * Android stops every app that has the WebView package loaded when that package is replaced, which the Play Store
 * does by itself some minutes after a boot. The run then loses its session with `session deleted as the browser has
 * closed the connection`, and a new major WebView version makes every reconnect fail with `This version of ChromeDriver
 * only supports Chrome version 155`, later only with `Can't restart when we're not online`. None of these names the
 * update; the device's system log does (AGENTS.md L111).
 *
 * Kept separate from the transport so the parsing and the message stay unit-testable.
 */

import { ensureNonNullable } from '../type-guards.ts';

/**
 * Parameters for {@link findPackageUpdateKill}.
 */
export interface FindPackageUpdateKillParams {
  /**
   * The package whose process was killed, e.g. `md.obsidian`.
   */
  readonly appId: string;

  /**
   * What {@link PACKAGE_UPDATE_KILL_QUERY} printed on the device.
   */
  readonly output: string;
}

/**
 * A force-stop of the app caused by the update of a package it uses.
 */
export interface PackageUpdateKill {
  /**
   * How long ago it happened, by the device's own clock.
   */
  readonly ageInMilliseconds: number;

  /**
   * The device log line, trimmed.
   */
  readonly logLine: string;

  /**
   * The package that was updated, e.g. `com.google.android.webview`.
   */
  readonly packageName: string;
}

/**
 * Parameters of the {@link PackageUpdateKillError} constructor.
 */
interface PackageUpdateKillErrorConstructorParams {
  /**
   * The error the driver reported.
   */
  readonly cause: unknown;

  /**
   * The force-stop behind it.
   */
  readonly kill: PackageUpdateKill;
}

/**
 * The run lost Obsidian because Android stopped it for a package update.
 *
 * A class of its own so that a best-effort recovery can let it through instead of retrying.
 */
export class PackageUpdateKillError extends Error {
  /**
   * Creates the error.
   *
   * @param params - The force-stop and the driver's error.
   */
  public constructor(params: PackageUpdateKillErrorConstructorParams) {
    const { cause, kill } = params;
    super(
      `Android force-stopped Obsidian ${String(Math.round(kill.ageInMilliseconds / MILLISECONDS_IN_SECOND))}s ago because \`${kill.packageName}\` was updated while the run was using it, `
        + 'which ended the WebView session. This is not a failure of the test or the plugin. '
        + 'The rest of this run fails the same way, so start it again: a new run downloads the ChromeDriver that matches the new version. '
        + 'The usual source is the Play Store updating apps by itself: '
        + '`adb shell pm disable-user --user 0 com.android.vending` stops it, and the harness runs that on the emulators it starts unless `shouldDisablePlayStore` is `false`. '
        + `The device log says: ${kill.logLine}`,
      { cause }
    );
    this.name = 'PackageUpdateKillError';
  }
}

/**
 * The device shell script whose output {@link findPackageUpdateKill} reads: the device's clock, then every
 * `ActivityManager` line its system log still holds, stamped in the same clock.
 */
export const PACKAGE_UPDATE_KILL_QUERY = 'date +%s; logcat -d -b system -v epoch \'ActivityManager:I\' \'*:S\'';

const MILLISECONDS_IN_SECOND = 1000;

/**
 * How old a force-stop may be and still explain a failure seen now. A long run keeps failing after a WebView update,
 * file after file, while an older one belongs to an earlier run on the same device.
 */
const MAX_KILL_AGE_IN_MILLISECONDS = 1_800_000;

/**
 * Driver answers that a stopped app or a ChromeDriver that no longer fits the WebView gives.
 */
const LOST_BROWSER_PATTERNS: readonly RegExp[] = [
  /This version of ChromeDriver only supports Chrome version/i,
  /Can't restart when we're not online/i
];

/**
 * Checks whether a driver error is one a replaced WebView leaves behind, apart from the ended session itself.
 *
 * @param errorText - The driver's error as text.
 * @returns `true` when the device log is worth asking.
 */
export function checkIsLostBrowserError(errorText: string): boolean {
  return LOST_BROWSER_PATTERNS.some((pattern) => pattern.test(errorText));
}

/**
 * Finds the newest force-stop of the app that a package update caused.
 *
 * @param params - The app and the device's answer.
 * @returns The force-stop, or `null` when the log names none that is recent enough to matter.
 */
export function findPackageUpdateKill(params: FindPackageUpdateKillParams): null | PackageUpdateKill {
  const { appId, output } = params;
  const lines = output.split(/\r?\n/u).map((line) => line.trim());
  const nowInSeconds = Number(lines[0]);
  if (!lines[0] || Number.isNaN(nowInSeconds)) {
    return null;
  }

  for (const logLine of lines.reverse()) {
    const match = /^(?<time>\d+(?:\.\d+)?)\s.*\bKilling \d+:(?<processName>[\w.]+)\S* .*\bstop (?<packageName>[\w.]+) due to install/u.exec(logLine);
    if (match?.groups?.['processName'] !== appId) {
      continue;
    }

    const ageInMilliseconds = Math.max(0, Math.round((nowInSeconds - Number(match.groups['time'])) * MILLISECONDS_IN_SECOND));
    return ageInMilliseconds <= MAX_KILL_AGE_IN_MILLISECONDS
      ? { ageInMilliseconds, logLine, packageName: ensureNonNullable(match.groups['packageName']) }
      : null;
  }

  return null;
}
