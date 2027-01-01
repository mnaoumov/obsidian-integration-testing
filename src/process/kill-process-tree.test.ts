import type { ChildProcess } from 'node:child_process';

import { EventEmitter } from 'node:events';
import process from 'node:process';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { ExecResult } from './exec.ts';

import { log } from '../log.ts';
import { assertNonNullable } from '../type-guards.ts';
import { exec } from './exec.ts';
import {
  killProcessTreeAsync,
  killProcessTreeByPidAsync
} from './kill-process-tree.ts';
import { checkIsProcessAlive } from './process-liveness.ts';

vi.mock('./exec.ts', () => ({ exec: vi.fn() }));
vi.mock('./process-liveness.ts', () => ({ checkIsProcessAlive: vi.fn() }));
vi.mock('../log.ts', () => ({ log: vi.fn() }));

const PID = 12_345;
// eslint-disable-next-line unicorn/consistent-boolean-name -- A mock of `process.kill`, named after what it mocks.
const mockKill = vi.fn<typeof process.kill>();

describe('asynchronous process tree termination', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    mockKill.mockReturnValue(true);
    vi.spyOn(process, 'kill').mockImplementation(mockKill);
    vi.mocked(checkIsProcessAlive).mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('yields while the Windows tree walk is pending and gives it a finite budget', async () => {
    let finish: (() => void) | undefined;
    vi.mocked(exec).mockImplementation(() =>
      new Promise<ExecResult>((resolve) => {
        finish = (): void => {
          resolve({ exitCode: 0, exitSignal: null, stderr: '', stdout: '' });
        };
      })
    );
    let didFinish = false;
    const kill = killProcessTreeByPidAsync(PID).then(() => {
      didFinish = true;
    });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(didFinish).toBe(false);
    expect(exec).toHaveBeenCalledWith(['taskkill', '/F', '/T', '/PID', String(PID)], {
      isQuiet: true,
      timeoutInMilliseconds: 5000
    });
    assertNonNullable(finish);
    vi.mocked(checkIsProcessAlive).mockReturnValue(false);
    finish();
    await kill;
    expect(mockKill).not.toHaveBeenCalled();
  });

  it('directly terminates a surviving process when the Windows tree walk times out', async () => {
    vi.mocked(exec).mockRejectedValue(new Error('Command timed out after 5000ms'));
    mockKill.mockImplementation(() => {
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      return true;
    });
    await killProcessTreeByPidAsync(PID);
    expect(mockKill).toHaveBeenCalledWith(PID, 'SIGKILL');
  });

  it('does not directly terminate a process that already exited after a failed tree walk', async () => {
    vi.mocked(exec).mockRejectedValue(new Error('not found'));
    vi.mocked(checkIsProcessAlive).mockReturnValue(false);
    await killProcessTreeByPidAsync(PID);
    expect(mockKill).not.toHaveBeenCalled();
  });

  it('uses direct termination on POSIX', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    mockKill.mockImplementation(() => {
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      return true;
    });
    await killProcessTreeByPidAsync(PID);
    expect(mockKill).toHaveBeenCalledWith(PID, 'SIGKILL');
    expect(exec).not.toHaveBeenCalled();
  });

  it('waits for process exit after taskkill returns before declaring cleanup complete', async () => {
    vi.useFakeTimers();
    vi.mocked(exec).mockResolvedValue({ exitCode: 0, exitSignal: null, stderr: '', stdout: '' });
    let hasFinished = false;
    const cleanup = killProcessTreeByPidAsync(PID).then(() => {
      hasFinished = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(hasFinished).toBe(false);
    vi.mocked(checkIsProcessAlive).mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(100);
    await cleanup;
    expect(hasFinished).toBe(true);
  });

  it('skips termination of a PID that has already exited', async () => {
    vi.mocked(checkIsProcessAlive).mockReturnValue(false);
    await killProcessTreeByPidAsync(PID);
    expect(exec).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('accepts exit racing a failed taskkill without reporting a kill failure', async () => {
    vi.mocked(exec).mockImplementation(() => {
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      return Promise.reject(new Error('Process not found'));
    });
    await killProcessTreeByPidAsync(PID);
    expect(log).not.toHaveBeenCalled();
    expect(mockKill).not.toHaveBeenCalled();
  });

  it('bounds the exit wait when a process survives so the caller can escalate', async () => {
    vi.useFakeTimers();
    vi.mocked(exec).mockResolvedValue({ exitCode: 0, exitSignal: null, stderr: '', stdout: '' });
    let hasFinished = false;
    const cleanup = killProcessTreeByPidAsync(PID).then(() => {
      hasFinished = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(hasFinished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await cleanup;
    expect(hasFinished).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('of a child of this run', () => {
    it('waits for the exit event of a child whose PID already reads as dead', async () => {
      vi.useFakeTimers();
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      const child = createChild();
      let hasFinished = false;
      const cleanup = killProcessTreeAsync(child).then(() => {
        hasFinished = true;
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(hasFinished).toBe(false);
      child.emit('exit', 1, null);
      await cleanup;
      expect(log).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      { exitCode: 0, signalCode: null },
      { exitCode: null, signalCode: 'SIGKILL' as const }
    ])('does not wait for a child that has already exited with $exitCode / $signalCode', async (state) => {
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      const child = createChild(state);
      await killProcessTreeAsync(child);
      expect(child.listenerCount('exit')).toBe(0);
    });

    it('returns to the caller when the child survives the kill, so the caller can escalate', async () => {
      vi.useFakeTimers();
      vi.mocked(exec).mockResolvedValue({ exitCode: 0, exitSignal: null, stderr: '', stdout: '' });
      const child = createChild();
      const cleanup = killProcessTreeAsync(child);
      await vi.advanceTimersByTimeAsync(1000);
      await cleanup;
      expect(child.listenerCount('exit')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops waiting for a child that never finishes exiting, and says so', async () => {
      vi.useFakeTimers();
      vi.mocked(checkIsProcessAlive).mockReturnValue(false);
      const child = createChild();
      const cleanup = killProcessTreeAsync(child);
      await vi.advanceTimersByTimeAsync(10_000);
      await cleanup;
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`PID ${String(PID)} was killed but did not finish exiting within 10000ms`));
      expect(child.listenerCount('exit')).toBe(0);
    });

    it('does nothing for a child that was never started', async () => {
      await killProcessTreeAsync(createChild({ pid: undefined }));
      expect(checkIsProcessAlive).not.toHaveBeenCalled();
      expect(exec).not.toHaveBeenCalled();
    });
  });
});

function createChild(state: Partial<Pick<ChildProcess, 'exitCode' | 'pid' | 'signalCode'>> = {}): ChildProcess {
  // eslint-disable-next-line unicorn/prefer-event-target -- This doubles for a `ChildProcess`, which IS an `EventEmitter`; the code under test calls `.once(...)` / `.off(...)` on it.
  return Object.assign(new EventEmitter(), { exitCode: null, pid: PID, signalCode: null, ...state }) as ChildProcess;
}
