/**
 * @file
 *
 * Recognizes that the Android framework failed under a running session, and says so.
 *
 * Android's watchdog kills `system_server` when a thread of it is blocked for about a minute. `system_server`
 * restarts, and every app dies with it, Obsidian included. The run then sees an eval that outlasts its cap, an ended
 * session or a refused connection, and none of these names the restart. The gate of `framework-readiness.ts` cannot
 * help, since it looks only up to the session's creation (AGENTS.md L112).
 *
 * Two states are told apart: the framework **restarted** (its identity differs from the one the gate recorded), and it
 * is **blocked** (same identity, but ActivityManager does not answer), which is what the minute before the kill looks
 * like.
 *
 * Kept separate from the transport so the parsing and the messages stay unit-testable.
 */

import type { SystemServerRestart } from './framework-readiness.ts';

import { describeSystemServerRestart } from './framework-readiness.ts';

/**
 * ActivityManager does not answer, and `system_server` has not restarted.
 */
export interface FrameworkBlockedFailure {
  readonly kind: 'blocked';
}

/**
 * What went wrong with the Android framework.
 */
export type FrameworkFailure = FrameworkBlockedFailure | FrameworkRestartedFailure;

/**
 * `system_server` restarted since the session was created.
 */
export interface FrameworkRestartedFailure {
  readonly kind: 'restarted';

  /**
   * The device log line that says why, or `null` when the log holds none.
   */
  readonly logLine: null | string;

  /**
   * The identities before and after.
   */
  readonly restart: SystemServerRestart;
}

/**
 * Parameters of the {@link AndroidFrameworkFailureError} constructor.
 */
interface AndroidFrameworkFailureErrorConstructorParams {
  /**
   * The error the run reported.
   */
  readonly cause: unknown;

  /**
   * The framework failure behind it.
   */
  readonly failure: FrameworkFailure;
}

const ACTIVITY_MANAGER_TIMEOUT_IN_SECONDS = 5;

/**
 * The device shell script whose output {@link checkIsActivityManagerBlocked} reads.
 *
 * `dumpsys activity lru` takes ActivityManager's own lock, which is the one the watchdog kills `system_server` for.
 * `service check` cannot see it: a blocked service is still registered.
 */
export const ACTIVITY_MANAGER_PROBE_SCRIPT = `dumpsys -t ${String(ACTIVITY_MANAGER_TIMEOUT_IN_SECONDS)} activity lru 2>&1; true`;

/**
 * The device shell script that prints the newest log line saying why `system_server` died.
 *
 * Filtered on the device, since the watchdog also logs the stack of every blocked thread.
 */
export const SYSTEM_SERVER_DEATH_QUERY = 'logcat -d -b system,crash \'Watchdog:W\' \'AndroidRuntime:E\' \'*:S\' | grep -E \'WATCHDOG KILLING SYSTEM PROCESS|FATAL EXCEPTION IN SYSTEM PROCESS\' | tail -n 1';

/**
 * The run failed because the Android framework did.
 */
export class AndroidFrameworkFailureError extends Error {
  /**
   * Creates the error.
   *
   * @param params - The framework failure and the error the run reported.
   */
  public constructor(params: AndroidFrameworkFailureErrorConstructorParams) {
    const { cause, failure } = params;
    super(failure.kind === 'restarted' ? buildRestartedMessage(failure) : buildBlockedMessage(), { cause });
    this.name = 'AndroidFrameworkFailureError';
  }
}

/**
 * Says whether ActivityManager is blocked, from what {@link ACTIVITY_MANAGER_PROBE_SCRIPT} printed.
 *
 * Only `dumpsys`'s own timeout counts. No output at all says that `adb` or the guest did not answer, which is another
 * failure.
 *
 * @param output - Raw output.
 * @returns `true` when ActivityManager did not answer in time.
 */
export function checkIsActivityManagerBlocked(output: string): boolean {
  return output.includes('SERVICE \'activity\' DUMP TIMEOUT');
}

/**
 * Reads what {@link SYSTEM_SERVER_DEATH_QUERY} printed.
 *
 * @param output - Raw output.
 * @returns The log line, or `null` when the log holds none.
 */
export function parseSystemServerDeathLine(output: string): null | string {
  return output.match(/^.*SYSTEM PROCESS.*$/gmu)?.at(-1)?.trim() ?? null;
}

function buildBlockedMessage(): string {
  return 'The Android framework is blocked: ActivityManager, inside `system_server`, did not answer the harness within '
    + `${String(ACTIVITY_MANAGER_TIMEOUT_IN_SECONDS)}s. Obsidian can stop answering with it, so this is probably not a failure of the test or the plugin. `
    + 'If the block lasts for about a minute, Android\'s watchdog restarts `system_server`, which stops Obsidian and fails the rest of this run. '
    + 'It is most often a guest that gets too little CPU.';
}

function buildRestartedMessage(failure: FrameworkRestartedFailure): string {
  const reason = failure.logLine === null ? 'The device log does not say why.' : `The device log says: ${failure.logLine}`;
  return `The Android framework restarted while the run was using it (\`system_server\` ${describeSystemServerRestart(failure.restart)}), `
    + 'which stopped Obsidian and ended the WebView session. This is not a failure of the test or the plugin. '
    + `The rest of this run fails the same way, so start it again. ${reason}`;
}
