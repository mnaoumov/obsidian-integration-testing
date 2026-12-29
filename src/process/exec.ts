/**
 * @file
 *
 * Contains utility functions for executing commands.
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import { spawn } from 'node:child_process';
import process from 'node:process';

/**
 * A command part: either a plain string or an {@link ExecArgument} with batched arguments.
 */
export type CommandPart = ExecArgument | string;

/**
 * A command argument that contains a list of commandArguments to be batched.
 * If the expanded command exceeds the platform's max command length,
 * the batched commandArguments are split into sequential executions.
 */
export interface ExecArgument {
  /**
   * The arguments to batch.
   */
  readonly batchedArguments: readonly string[];
}

/**
 * Options for {@link exec} that return detailed results.
 */
export interface ExecDetailedOptions extends ExecOption {
  /**
   * Must be `true` to receive detailed results.
   */
  readonly shouldIncludeDetails: true;
}

/**
 * Options for executing a command.
 */
export interface ExecOption {
  /**
   * A current working folder for the command execution.
   */
  readonly cwd?: string;

  /**
   * If `true`, suppresses the output of the command.
   */
  readonly isQuiet?: boolean;

  /**
   * If `true`, ignores the exit code of the command.
   */
  readonly shouldIgnoreExitCode?: boolean;

  /**
   * If `true`, returns detailed results.
   */
  readonly shouldIncludeDetails?: boolean;

  /**
   * An argument to be passed to the command.
   */
  readonly stdin?: string;

  /**
   * Timeout in milliseconds. The child process is killed if it exceeds this.
   */
  readonly timeoutInMilliseconds?: number;
}

/**
 * A result of {@link exec}.
 */
export interface ExecResult {
  /**
   * An exit code of the command. A value of `null` indicates that the process did not exit normally.
   */
  readonly exitCode: null | number;

  /**
   * A signal that caused the process to be terminated. A value of `null` indicates that no signal was received.
   */
  readonly exitSignal: NodeJS.Signals | null;

  /**
   * A standard error output from the command.
   */
  readonly stderr: string;

  /**
   * A standard output from the command.
   */
  readonly stdout: string;
}

/**
 * Options for {@link exec} that return only stdout.
 */
export interface ExecSimpleOptions extends ExecOption {
  /**
   * Must be `false` or omitted to receive only stdout.
   */
  readonly shouldIncludeDetails?: false;
}

/**
 * Executes a command.
 *
 * An array starts its first element as a program directly, on every platform: no shell sees the arguments, so
 * `$(...)`, `$NAME`, globs and `;` reach the program as written. A string goes through the platform's shell. Pass a
 * string when the command needs one: a pipe, a glob, or a Windows `.cmd` shim such as `npx`.
 *
 * @param command - The command to execute. It can be a string or an array of strings.
 * @param options - The options for the execution.
 * @returns A {@link Promise} that resolves with the output of the command.
 */
export async function exec(command: CommandPart[] | string, options?: ExecSimpleOptions): Promise<string>;
/**
 * Executes a command.
 *
 * An array starts its first element as a program directly, on every platform: no shell sees the arguments, so
 * `$(...)`, `$NAME`, globs and `;` reach the program as written. A string goes through the platform's shell. Pass a
 * string when the command needs one: a pipe, a glob, or a Windows `.cmd` shim such as `npx`.
 *
 * @param command - The command to execute. It can be a string or an array of strings.
 * @param options - The options for the execution.
 * @returns A {@link Promise} that resolves with ExecResult object.
 */
export function exec(command: CommandPart[] | string, options: ExecDetailedOptions): Promise<ExecResult>;
/**
 * Executes a command.
 *
 * An array starts its first element as a program directly, on every platform: no shell sees the arguments, so
 * `$(...)`, `$NAME`, globs and `;` reach the program as written. A string goes through the platform's shell. Pass a
 * string when the command needs one: a pipe, a glob, or a Windows `.cmd` shim such as `npx`.
 *
 * @param command - The command to execute. It can be a string or an array of strings.
 * @param options - The options for the execution.
 * @returns A {@link Promise} that resolves with the output of the command or an ExecResult object.
 */
export function exec(command: CommandPart[] | string, options: ExecOption = {}): Promise<ExecResult | string> {
  if (Array.isArray(command)) {
    const batchResult = handleBatchedCommand(command, options);
    if (batchResult) {
      return batchResult;
    }
    const commandArguments = command.filter((part): part is string => typeof part === 'string');
    const commandLine = toCommandLine(commandArguments);

    const maxCommandLength = getMaxCommandLength();
    return commandLine.length > maxCommandLength
      ? Promise.reject(
        new Error(
          `Command line is too long (${String(commandLine.length)} chars, max ${String(maxCommandLength)} on ${process.platform}). Consider using ExecArgument with batchedArguments.`
        )
      )
      : execString(commandLine, options, commandArguments);
  }

  const maxCommandLength = getMaxCommandLength();
  return command.length > maxCommandLength
    ? Promise.reject(
      new Error(
        `Command line is too long (${String(command.length)} chars, max ${String(maxCommandLength)} on ${process.platform}). Consider using ExecArgument with batchedArguments.`
      )
    )
    : execString(command, options);
}

/**
 * Executes a single string command.
 *
 * @param command - The command string.
 * @param options - The exec options.
 * @param rawArguments - The original argument array (if available), which is spawned
 *   directly, without a shell.
 * @returns A Promise resolving to the result.
 */
function execString(command: string, options: ExecOption = {}, rawArguments?: string[]): Promise<ExecResult | string> {
  const {
    cwd = process.cwd(),
    isQuiet: quiet = false,
    shouldIgnoreExitCode: ignoreExitCode = false,
    shouldIncludeDetails = false,
    stdin = '',
    timeoutInMilliseconds
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, cwd, rawArguments);
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    if (timeoutInMilliseconds !== undefined) {
      timeoutTimer = setTimeout(() => {
        child.kill();
        reject(new Error(`Command timed out after ${String(timeoutInMilliseconds)}ms`));
      }, timeoutInMilliseconds);
    }

    let stdout = '';
    let stderr = '';

    // A child that exits before reading its stdin closes the pipe, and the pending write then fails. With no listener that
    // error is unhandled and ends this process. The child not wanting its input is no failure: its exit code decides.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== undefined && CLOSED_PIPE_ERROR_CODES.has(error.code)) {
        return;
      }
      reject(error);
    });
    child.stdin.end(stdin);

    child.stdout.on('data', (data: Buffer) => {
      if (!quiet) {
        process.stdout.write(data);
      }
      stdout += data.toString('utf-8');
    });

    child.stdout.on('end', () => {
      stdout = trimTrailingNewline(stdout);
    });

    child.stderr.on('data', (data: Buffer) => {
      if (!quiet) {
        process.stderr.write(data);
      }
      stderr += data.toString('utf-8');
    });

    child.stderr.on('end', () => {
      stderr = trimTrailingNewline(stderr);
    });

    child.on('close', (exitCode, exitSignal) => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (exitCode !== 0 && !ignoreExitCode) {
        reject(new Error(`Command failed with exit code ${exitCode ? String(exitCode) : '(null)'}\n${stderr}`));
        return;
      }

      if (!shouldIncludeDetails) {
        resolve(stdout);
        return;
      }
      resolve({
        exitCode,
        exitSignal,
        stderr,
        stdout
      });
    });

    child.on('error', (error) => {
      if (!ignoreExitCode) {
        reject(error);
        return;
      }

      if (!shouldIncludeDetails) {
        resolve(stdout);
        return;
      }

      resolve({
        exitCode: null,
        exitSignal: null,
        stderr,
        stdout
      });
    });
  });
}

/**
 * Default environment variables passed to child processes.
 */
const CHILD_ENV = {
  DEBUG_COLORS: '1',
  ...process.env
};

/**
 * The codes of a write to a pipe whose reader is gone: `EPIPE` on POSIX, `EOF` on Windows.
 */
const CLOSED_PIPE_ERROR_CODES: ReadonlySet<string> = new Set(['EOF', 'EPIPE']);

/**
 * Matches `cmd.exe` metacharacters that must be `^`-escaped.
 */
const CMD_META_RE = /[()%!^"<>&|]/g;

/**
 * Converts an array of command-line arguments into a single command-line string
 * using the `CommandLineToArgvW` convention.
 *
 * @param commandArguments - The array of command-line arguments to convert.
 * @returns A string representing the command-line invocation.
 */
export function toCommandLine(commandArguments: string[]): string {
  return commandArguments.map((argument) => argvQuote(argument)).join(' ');
}

/**
 * Quotes a single argument so that `CommandLineToArgvW` will decode it
 * unchanged.
 *
 * @param argument - The raw argument string.
 * @returns The quoted argument string.
 */
function argvQuote(argument: string): string {
  if (argument.length > 0 && !/[\s\t\n\v"]/.test(argument)) {
    return argument;
  }

  const BACKSLASH_ESCAPE_FACTOR = 2;
  let result = '"';
  for (let index = 0; index < argument.length; index++) {
    let numberBackslashes = 0;
    while (index < argument.length && argument[index] === '\\') {
      index++;
      numberBackslashes++;
    }

    if (index === argument.length) {
      result += '\\'.repeat(numberBackslashes * BACKSLASH_ESCAPE_FACTOR);
      break;
    }

    const ch = argument.charAt(index);
    result += ch === '"' ? `${'\\'.repeat(numberBackslashes * BACKSLASH_ESCAPE_FACTOR + 1)}"` : '\\'.repeat(numberBackslashes) + ch;
  }

  result += '"';
  return result;
}

/**
 * Escapes `cmd.exe` metacharacters with `^` so that `cmd.exe` passes them
 * through literally.
 *
 * @param commandLine - The already-quoted command line string.
 * @returns The string with all cmd metacharacters `^`-escaped.
 */
function commandEscapeCommandLine(commandLine: string): string {
  return commandLine.replaceAll(CMD_META_RE, '^$&');
}

/**
 * Executes batched commands sequentially and concatenates stdout.
 *
 * @param staticArguments - The command arguments that every batch starts with.
 * @param batches - The batches of commandArguments.
 * @param options - The exec options.
 * @returns A Promise resolving to the concatenated result.
 */
async function executeBatches(staticArguments: string[], batches: string[][], options: ExecOption): Promise<ExecResult | string> {
  const results: string[] = [];

  for (const batch of batches) {
    const batchArguments = [...staticArguments, ...batch];
    const result = await execString(toCommandLine(batchArguments), options, batchArguments);
    if (typeof result === 'string') {
      results.push(result);
    }
  }

  return options.shouldIncludeDetails ? { exitCode: 0, exitSignal: null, stderr: '', stdout: results.join('\n') } : results.join('\n');
}

/**
 * Returns the platform-specific max command line length.
 *
 * @returns The max command length in characters.
 */
function getMaxCommandLength(): number {
  const WINDOWS_MAX_COMMAND_LENGTH = 8191;
  const UNIX_MAX_COMMAND_LENGTH = 131_072;
  return process.platform === 'win32' ? WINDOWS_MAX_COMMAND_LENGTH : UNIX_MAX_COMMAND_LENGTH;
}

/**
 * Handles a command array that may contain an {@link ExecArgument}.
 * Returns a Promise if batching is needed, or `null` if the command
 * has no ExecArgument and should be processed normally.
 *
 * @param parts - The command parts.
 * @param options - The exec options.
 * @returns A Promise if batching is handled, or `null`.
 */
function handleBatchedCommand(parts: CommandPart[], options: ExecOption): null | Promise<ExecResult | string> {
  const execArguments = parts.filter(isExecArgument);
  if (execArguments.length === 0) {
    return null;
  }
  if (execArguments.length > 1) {
    return Promise.reject(new Error('Only one ExecArgument with batchedArguments is allowed per command'));
  }

  const execArgument = execArguments[0];
  /* v8 ignore start -- Always truthy after the length check above. */
  if (!execArgument) {
    return null;
  }
  /* v8 ignore stop */

  const staticParts = parts.filter((part): part is string => typeof part === 'string');
  const baseCommand = toCommandLine(staticParts);
  const maxCommandLength = getMaxCommandLength();

  const fullArguments = [...staticParts, ...execArgument.batchedArguments];
  const fullCommand = toCommandLine(fullArguments);
  if (fullCommand.length <= maxCommandLength) {
    return execString(fullCommand, options, fullArguments);
  }

  const batches: string[][] = [];
  let currentBatch: string[] = [];

  for (const argument of execArgument.batchedArguments) {
    const tentative = toCommandLine([...staticParts, ...currentBatch, argument]);
    if (tentative.length > maxCommandLength) {
      if (currentBatch.length === 0) {
        return Promise.reject(
          new Error(
            `Cannot split command into batches: a single argument (${String(argument.length)} chars) plus the base command (${String(baseCommand.length)} chars) exceeds the max command length (${String(maxCommandLength)}).`
          )
        );
      }
      batches.push(currentBatch);
      currentBatch = [argument];
    } else {
      currentBatch.push(argument);
    }
  }
  /* v8 ignore start -- Always true after the loop; batchedArguments is non-empty at this point. */
  if (currentBatch.length > 0) {
    /* v8 ignore stop */
    batches.push(currentBatch);
  }

  return executeBatches(staticParts, batches, options);
}

/**
 * Checks if a command part is an {@link ExecArgument}.
 *
 * @param part - The command part to check.
 * @returns Whether the part is an ExecArgument.
 */
function isExecArgument(part: CommandPart): part is ExecArgument {
  return typeof part === 'object' && 'batchedArguments' in part;
}

/**
 * Spawns a child process: an argument array directly, a command string via the platform's shell.
 *
 * The array never meets a shell, so nothing expands or re-splits its arguments. A command string on Windows gets
 * `^`-escaping for the `cmd.exe` metacharacters.
 *
 * @param command - The command string to execute.
 * @param cwd - The working directory.
 * @param rawArguments - The original argument array (if available).
 * @returns The spawned child process.
 */
function spawnCommand(command: string, cwd: string, rawArguments?: string[]): ChildProcessWithoutNullStreams {
  if (rawArguments) {
    const [program, ...commandArguments] = rawArguments;
    if (!program) {
      throw new Error('Command array must not be empty');
    }
    return spawn(program, commandArguments, {
      cwd,
      env: CHILD_ENV,
      stdio: 'pipe'
    });
  }

  if (process.platform === 'win32' && command.includes('\n')) {
    throw new Error('Commands containing newlines cannot be executed through cmd.exe on Windows. Pass an argument array instead of a string.');
  }

  const shellCommand = process.platform === 'win32' ? commandEscapeCommandLine(command) : command;
  return spawn(shellCommand, [], {
    cwd,
    env: CHILD_ENV,
    // eslint-disable-next-line typescript-dev-toolkit/no-child-process-shell -- This module is the package's own exec: it ships at runtime and cannot import the toolkit's, so its string form is the one place a shell is spawned.
    shell: true,
    stdio: 'pipe'
  });
}

/**
 * Removes one trailing newline from a string if present.
 *
 * @param value - The string to trim.
 * @returns The trimmed string.
 */
function trimTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value.slice(0, -1) : value;
}
