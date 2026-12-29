/**
 * @file
 *
 * Runs {@link exec} against a real child process, because only a real shell can expand an argument. `exec.test.ts`
 * mocks `spawn` and would pass whatever a shell did.
 */

import process from 'node:process';
import {
  describe,
  expect,
  it
} from 'vitest';

import { exec } from './exec.ts';

const MISSING_PROGRAM = 'obsidian-integration-testing-no-such-program';

const PRINT_ARGUMENTS_SCRIPT = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

/**
 * More than a pipe buffer holds, so the write is still pending when the child exits.
 */
const UNREAD_STDIN_LENGTH = 1_000_000;

/**
 * What a POSIX shell expands, splits or globs when it sees the argument, plus the characters that quoting gets wrong.
 */
const SHELL_ACTIVE_ARGUMENTS = [
  'echo count=$(getprop ro.build.id)',
  '$(id)',
  '`id`',
  '$HOME',
  'home is $HOME',
  '*',
  'a;b',
  'a&b',
  'a|b',
  'a>b',
  'it\'s "quoted"',
  String.raw`back\slash`,
  'line1\nline2',
  ''
];

describe('exec with a real child process', () => {
  it('should pass every argument of an array unchanged', async () => {
    const output = await exec([process.execPath, '-e', PRINT_ARGUMENTS_SCRIPT, '--', ...SHELL_ACTIVE_ARGUMENTS], { isQuiet: true });
    expect(JSON.parse(output)).toEqual(SHELL_ACTIVE_ARGUMENTS);
  });

  it('should pass every batched argument unchanged', async () => {
    const output = await exec([process.execPath, '-e', PRINT_ARGUMENTS_SCRIPT, '--', { batchedArguments: SHELL_ACTIVE_ARGUMENTS }], { isQuiet: true });
    expect(JSON.parse(output)).toEqual(SHELL_ACTIVE_ARGUMENTS);
  });

  it('should survive a child that exits before reading its stdin', async () => {
    const stdin = 'x'.repeat(UNREAD_STDIN_LENGTH);
    await expect(exec([process.execPath, '-e', 'process.exit(0)'], { isQuiet: true, stdin })).resolves.toBe('');
  });

  it('should reject with ENOENT when the program of an array does not exist', async () => {
    await expect(exec([MISSING_PROGRAM], { isQuiet: true })).rejects.toThrow('ENOENT');
  });

  it('should resolve when the program of an array does not exist and the exit code is ignored', async () => {
    await expect(exec([MISSING_PROGRAM], { isQuiet: true, shouldIgnoreExitCode: true })).resolves.toBe('');
  });
});
