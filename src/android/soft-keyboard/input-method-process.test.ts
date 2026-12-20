import {
  describe,
  expect,
  it
} from 'vitest';

import {
  checkIsFirstKeyboardOfProcess,
  parseInputMethodPackageName,
  parseProcessId
} from './input-method-process.ts';

describe('parseInputMethodPackageName', () => {
  it('should read the package name of a component', () => {
    expect(parseInputMethodPackageName('com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME\n'))
      .toBe('com.google.android.inputmethod.latin');
  });

  it('should return null for a value that names no component', () => {
    expect(parseInputMethodPackageName('null')).toBeNull();
    expect(parseInputMethodPackageName('')).toBeNull();
    expect(parseInputMethodPackageName('/LatinIME')).toBeNull();
  });
});

describe('parseProcessId', () => {
  it('should read the first process id', () => {
    expect(parseProcessId('7564\n')).toBe(7564);
    expect(parseProcessId('7564 8120')).toBe(7564);
  });

  it('should return null when no process is running', () => {
    expect(parseProcessId('')).toBeNull();
    expect(parseProcessId('pidof: not found')).toBeNull();
  });
});

describe('checkIsFirstKeyboardOfProcess', () => {
  it('should report a process the first time only, per device', () => {
    const seenProcessIds = new Map<string, Set<number>>();

    expect(checkIsFirstKeyboardOfProcess({ deviceId: 'emulator-5554', processId: 7564, seenProcessIds })).toBe(true);
    expect(checkIsFirstKeyboardOfProcess({ deviceId: 'emulator-5554', processId: 7564, seenProcessIds })).toBe(false);
    expect(checkIsFirstKeyboardOfProcess({ deviceId: 'emulator-5556', processId: 7564, seenProcessIds })).toBe(true);
    expect(checkIsFirstKeyboardOfProcess({ deviceId: 'emulator-5554', processId: 9000, seenProcessIds })).toBe(true);
  });
});
