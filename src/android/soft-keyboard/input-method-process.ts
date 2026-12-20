/**
 * @file
 *
 * Identifies the process of the device's current input method, so `raiseSoftKeyboard` can tell a keyboard that
 * process draws for the first time from one it has drawn before.
 *
 * **Gboard draws its first keyboard differently from every later one.** The labels of the `,` and `.` keys sit
 * 4 px lower in the first keyboard a fresh Gboard process shows, and 4 px higher in every keyboard it shows
 * after that (Gboard 18.8 on `obsidian_screenshots`, measured 2026-12-20: the first show after a force-stop was
 * low 9 times in 9, every re-show high 8 times in 8, and a theme change did not reset it). A run cold-boots its
 * emulator, so a frame whose keyboard was the first one that boot drew came out different from the rest: the
 * "one run in four" in which about 150 pixels of the `,` and `.` keys changed. So the first keyboard a process
 * draws is put down and raised again before a frame is taken.
 *
 * The parsing is pure and unit-tested here; the `adb` calls that feed it sit in the integration-only
 * `soft-keyboard`.
 */

/**
 * Parameters for {@link checkIsFirstKeyboardOfProcess}.
 */
export interface CheckIsFirstKeyboardOfProcessParams {
  /**
   * The device the keyboard was raised on.
   */
  readonly deviceId: string;

  /**
   * The input method process that drew it.
   */
  readonly processId: number;

  /**
   * The input method processes already known, per device, to have drawn a keyboard. Updated in place.
   */
  readonly seenProcessIds: Map<string, Set<number>>;
}

/**
 * Reports whether a keyboard just raised is the first one its input method process has drawn, as far as this
 * worker knows, and records the process as having drawn one.
 *
 * A process another worker warmed up reads as unseen here, which costs one extra put-down and raise, and draws
 * the same keyboard as before. Erring that way is the point: the opposite error is the frame that differs.
 *
 * @param params - The device, the process and the record of processes seen.
 * @returns `true` the first time a process is reported for a device, `false` afterwards.
 */
export function checkIsFirstKeyboardOfProcess(params: CheckIsFirstKeyboardOfProcessParams): boolean {
  let seen = params.seenProcessIds.get(params.deviceId);

  if (!seen) {
    seen = new Set();
    params.seenProcessIds.set(params.deviceId, seen);
  }

  if (seen.has(params.processId)) {
    return false;
  }

  seen.add(params.processId);
  return true;
}

/**
 * Reads the package name out of `settings get secure default_input_method`.
 *
 * @param settingValue - The setting's value, e.g. `com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME`.
 * @returns The package name, or `null` when the value names no component (`null`, empty, no `/`).
 */
export function parseInputMethodPackageName(settingValue: string): null | string {
  const trimmed = settingValue.trim();
  const slashIndex = trimmed.indexOf('/');

  return slashIndex <= 0 ? null : trimmed.slice(0, slashIndex);
}

/**
 * Reads the first process id out of `pidof` output.
 *
 * @param pidofOutput - What `adb shell pidof <package>` printed.
 * @returns The first process id, or `null` when the output holds none (the process is not running).
 */
export function parseProcessId(pidofOutput: string): null | number {
  const firstToken = pidofOutput.trim().split(/\s+/, 1)[0] ?? '';

  return /^\d+$/.test(firstToken) ? Number(firstToken) : null;
}
