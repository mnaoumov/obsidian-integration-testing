/**
 * @file
 *
 * Pure helpers for parsing `emulator -list-avds` output: extracting the
 * available AVD names and checking whether a requested AVD exists.
 *
 * Kept separate from the integration-only `transport-factory` (excluded from
 * unit tests) so the parsing stays unit-testable — the factory itself shells out
 * to the `emulator` binary.
 */

import type { HostQueryFailure } from '../../process/host-process-query-verdict.ts';

import {
  formatDuration,
  formatExitCode,
  formatRefusal
} from '../../process/host-process-query-verdict.ts';
import { assertNever } from '../../type-guards.ts';

/**
 * Parameters for {@link buildAvdListFailureMessage}.
 */
export interface BuildAvdListFailureMessageParams {
  /**
  How many times the listing was attempted before giving up.
   */
  readonly attemptCount: number;

  /**
  The command that was run, for the message.
   */
  readonly command: string;

  /**
  How long the last attempt took, in milliseconds.
   */
  readonly elapsedInMilliseconds: number;

  /**
  The numeric exit code of the last attempt, or `null` when it did not exit on its own.
   */
  readonly exitCode: null | number;

  /**
  How the last attempt failed.
   */
  readonly failure: HostQueryFailure;

  /**
  Whatever the last attempt wrote to stderr.
   */
  readonly standardError: string;

  /**
  The budget each attempt was given, in milliseconds.
   */
  readonly timeoutInMilliseconds: number;
}

/**
 * Parameters for {@link checkAvdExists}.
 */
export interface CheckAvdExistsParams {
  /**
  Raw stdout of `emulator -list-avds` — one AVD name per line.
   */
  readonly avdListOutput: string;

  /**
  The AVD name to look for.
   */
  readonly avdName: string;
}

/**
 * Builds the error for an `emulator -list-avds` call that failed.
 *
 * Only a binary that could not be found points at the SDK installation. A
 * listing killed by its budget says so: on 2026-12-04, with five bulk items on
 * two logical processors, the call outlasted a 10 s bound and the run was told
 * to check its Android SDK, which was fine — the same call took 5.6 s alone.
 *
 * @param params - How the last attempt failed, and the budget it had.
 * @returns The error message.
 */
export function buildAvdListFailureMessage(params: BuildAvdListFailureMessageParams): string {
  const attempts = params.attemptCount === 1 ? 'once' : `${String(params.attemptCount)} times`;
  const prefix = `Failed to list AVDs via \`${params.command}\` (tried ${attempts}):`;
  const cost = `after ${formatDuration(params.elapsedInMilliseconds)}`;

  switch (params.failure) {
    case 'crashed': {
      return `${prefix} it exited ${cost} with code ${formatExitCode(params.exitCode)} and nothing on stderr. Try the command by hand.`;
    }
    case 'not-found': {
      return `${prefix} the emulator executable was not found. Is the Android SDK emulator installed and ANDROID_HOME/ANDROID_SDK_ROOT correct?`;
    }
    case 'output-overran': {
      return `${prefix} it produced more output ${cost} than the buffer allows.`;
    }
    case 'refused': {
      return `${prefix} it exited ${cost} with code ${formatExitCode(params.exitCode)}: ${formatRefusal(params.standardError)}`;
    }
    case 'timed-out': {
      return `${prefix} each attempt was killed after its ${formatDuration(params.timeoutInMilliseconds)} budget ran out. `
        + 'The command was slow, not missing: a loaded host (many concurrent runs on few processors) is the likely cause, not the Android SDK.';
    }
    default: {
      return assertNever(params.failure);
    }
  }
}

/**
 * Decides whether a given AVD exists, from the raw stdout of
 * `emulator -list-avds`.
 *
 * @param params - The listing output and the AVD name to check.
 * @returns `true` when the AVD name appears in the listing.
 */
export function checkAvdExists(params: CheckAvdExistsParams): boolean {
  return listAvailableAvds(params.avdListOutput).includes(params.avdName);
}

/**
 * Decides whether a failed `emulator -list-avds` call is worth one more try.
 *
 * A missing binary and an overrun buffer fail the same way every time; anything
 * else (a timeout on a loaded host above all) may pass on a second try.
 *
 * @param failure - How the call failed.
 * @returns `true` when a retry may succeed.
 */
export function checkIsAvdListFailureRetryable(failure: HostQueryFailure): boolean {
  return failure !== 'not-found' && failure !== 'output-overran';
}

/**
 * Parses the available AVD names from the raw stdout of `emulator -list-avds`.
 *
 * The command prints one AVD name per line; blank lines and surrounding
 * whitespace are ignored. Some emulator builds emit an informational banner
 * (e.g. `INFO    | ...`) to stdout before the list, so those lines are dropped.
 *
 * @param avdListOutput - Raw stdout of `emulator -list-avds`.
 * @returns The available AVD names, in listed order.
 */
export function listAvailableAvds(avdListOutput: string): string[] {
  return avdListOutput
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.includes('|'));
}
