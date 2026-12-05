import {
  describe,
  expect,
  it
} from 'vitest';

import type { HostQueryFailure } from '../../process/host-process-query-verdict.ts';
import type { BuildAvdListFailureMessageParams } from './avd-list.ts';

import { castTo } from '../../type-guards.ts';
import {
  buildAvdListFailureMessage,
  checkAvdExists,
  checkIsAvdListFailureRetryable,
  listAvailableAvds
} from './avd-list.ts';

const BASE_FAILURE: BuildAvdListFailureMessageParams = {
  attemptCount: 2,
  command: 'emulator -list-avds',
  elapsedInMilliseconds: 60_000,
  exitCode: null,
  failure: 'timed-out',
  standardError: '',
  timeoutInMilliseconds: 60_000
};

describe('buildAvdListFailureMessage', () => {
  it('should name the budget and the loaded host, not the SDK, when every attempt timed out', () => {
    const message = buildAvdListFailureMessage(BASE_FAILURE);
    expect(message).toBe(
      'Failed to list AVDs via `emulator -list-avds` (tried 2 times): each attempt was killed after its 60.0s budget ran out. '
        + 'The command was slow, not missing: a loaded host (many concurrent runs on few processors) is the likely cause, not the Android SDK.'
    );
    expect(message).not.toContain('installed');
  });

  it('should point at the SDK installation only when the binary was not found', () => {
    expect(buildAvdListFailureMessage({ ...BASE_FAILURE, attemptCount: 1, failure: 'not-found' })).toBe(
      'Failed to list AVDs via `emulator -list-avds` (tried once): the emulator executable was not found. '
        + 'Is the Android SDK emulator installed and ANDROID_HOME/ANDROID_SDK_ROOT correct?'
    );
  });

  it('should quote stderr when the command refused', () => {
    expect(buildAvdListFailureMessage({
      ...BASE_FAILURE,
      elapsedInMilliseconds: 250,
      exitCode: 1,
      failure: 'refused',
      standardError: 'PANIC: Broken AVD system path\r\n'
    })).toBe('Failed to list AVDs via `emulator -list-avds` (tried 2 times): it exited after 250ms with code 1: PANIC: Broken AVD system path.');
  });

  it('should report the exit code of a silent crash', () => {
    expect(buildAvdListFailureMessage({ ...BASE_FAILURE, elapsedInMilliseconds: 1500, exitCode: 0xC0_00_01_42, failure: 'crashed' })).toBe(
      'Failed to list AVDs via `emulator -list-avds` (tried 2 times): it exited after 1.5s with code 0xC0000142 and nothing on stderr. '
        + 'Try the command by hand.'
    );
  });

  it('should report an overrun output buffer', () => {
    expect(buildAvdListFailureMessage({ ...BASE_FAILURE, attemptCount: 1, elapsedInMilliseconds: 3000, failure: 'output-overran' })).toBe(
      'Failed to list AVDs via `emulator -list-avds` (tried once): it produced more output after 3.0s than the buffer allows.'
    );
  });

  it('should throw on a failure kind it does not know', () => {
    expect(() => buildAvdListFailureMessage({ ...BASE_FAILURE, failure: castTo<HostQueryFailure>('probably-fine') })).toThrow(
      'Unhandled value: probably-fine'
    );
  });
});

describe('checkIsAvdListFailureRetryable', () => {
  it.each(['crashed', 'refused', 'timed-out'] as const)('should retry a %s failure', (failure) => {
    expect(checkIsAvdListFailureRetryable(failure)).toBe(true);
  });

  it.each(['not-found', 'output-overran'] as const)('should not retry a %s failure', (failure) => {
    expect(checkIsAvdListFailureRetryable(failure)).toBe(false);
  });
});

describe('listAvailableAvds', () => {
  it('should parse one AVD name per line', () => {
    expect(listAvailableAvds('obsidian_test\nPixel_6_API_34\n')).toEqual(['obsidian_test', 'Pixel_6_API_34']);
  });

  it('should ignore blank lines and surrounding whitespace', () => {
    expect(listAvailableAvds('\n  obsidian_test  \n\n')).toEqual(['obsidian_test']);
  });

  it('should drop informational banner lines containing a pipe', () => {
    expect(
      listAvailableAvds('INFO    | Storing metrics in: /tmp/foo\nobsidian_test\n')
    ).toEqual(['obsidian_test']);
  });

  it('should return an empty array for empty output', () => {
    expect(listAvailableAvds('')).toEqual([]);
  });
});

describe('checkAvdExists', () => {
  it('should return true when the AVD is listed', () => {
    expect(checkAvdExists({ avdListOutput: 'obsidian_test\nPixel_6_API_34', avdName: 'obsidian_test' })).toBe(true);
  });

  it('should return false when the AVD is absent', () => {
    expect(checkAvdExists({ avdListOutput: 'Pixel_6_API_34', avdName: 'obsidian_test' })).toBe(false);
  });

  it('should return false for empty output', () => {
    expect(checkAvdExists({ avdListOutput: '', avdName: 'obsidian_test' })).toBe(false);
  });

  it('should not match a substring of a longer AVD name', () => {
    expect(checkAvdExists({ avdListOutput: 'obsidian_test_2', avdName: 'obsidian_test' })).toBe(false);
  });
});
