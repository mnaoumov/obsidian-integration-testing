/**
 * @file
 *
 * Behavioral check that a harness-owned Obsidian ends when the process that
 * launched it is killed without a teardown, however many vault windows are open
 * in it (**L33**).
 *
 * The watchdog is armed only in the window of the vault the instance was
 * launched with. An attached worker opens further windows in the same instance,
 * and Obsidian quits by itself only after its last window closes, so ending the
 * first window alone left the instance running, hidden and unowned.
 *
 * A child process launches the instance, and in the second case attaches to it
 * again and opens a second vault, as a worker does. The test kills that child hard, so no
 * handler of the harness runs. The child has a temp directory of its own, which
 * holds everything the kill leaves behind.
 */

import type { ChildProcess } from 'node:child_process';

import { spawn } from 'node:child_process';
import {
  mkdtempSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  expect,
  it,
  vi
} from 'vitest';

import { killProcessTreeByPidAsync } from '../../process/kill-process-tree.ts';
import { checkIsProcessAlive } from '../../process/process-liveness.ts';
import { listOwnedInstancePortOwnerPidsAsync } from './obsidian-instance.ts';

const EXIT_POLL_INTERVAL_IN_MILLISECONDS = 500;
const EXIT_TIMEOUT_IN_MILLISECONDS = 30_000;
const READY_LINE_PREFIX = 'LAUNCHER_READY ';
const RM_RETRY_COUNT = 20;
const RM_RETRY_DELAY_IN_MILLISECONDS = 500;
const TEST_TIMEOUT_IN_MILLISECONDS = 240_000;

/**
 * What the launching child reports once every window is open.
 */
interface LauncherReport {
  readonly port: number;
  readonly windowCount: number;
}

it.each([1, 2])('ends the whole instance when its launching process is killed while %i vault window(s) are open', async (windowCount) => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'oit-launcher-killed-'));
  const launcher = spawn(process.execPath, ['--input-type=module', '-e', buildLauncherScript(windowCount)], {
    env: { ...process.env, TEMP: temporaryDirectory, TMP: temporaryDirectory, TMPDIR: temporaryDirectory },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let instancePids: number[] = [];
  try {
    const report = await readLauncherReport(launcher);
    expect(report.windowCount).toBe(windowCount);
    instancePids = await listOwnedInstancePortOwnerPidsAsync(report.port);
    expect(instancePids).toHaveLength(1);

    launcher.kill('SIGKILL');

    await vi.waitFor(() => {
      expect(instancePids.filter(checkIsProcessAlive)).toStrictEqual([]);
    }, { interval: EXIT_POLL_INTERVAL_IN_MILLISECONDS, timeout: EXIT_TIMEOUT_IN_MILLISECONDS });
  } finally {
    launcher.kill('SIGKILL');
    for (const pid of instancePids) {
      if (checkIsProcessAlive(pid)) {
        await killProcessTreeByPidAsync(pid);
      }
    }
    rmSync(temporaryDirectory, { force: true, maxRetries: RM_RETRY_COUNT, recursive: true, retryDelay: RM_RETRY_DELAY_IN_MILLISECONDS });
  }
}, TEST_TIMEOUT_IN_MILLISECONDS);

/**
 * Builds the script of the launching process. Plain Node runs it, so it publishes the version catalog the built
 * library has inlined before it loads the harness.
 *
 * @param windowCount - How many vault windows to open.
 * @returns The source of the ES module.
 */
function buildLauncherScript(windowCount: number): string {
  const connectToCdpUrl = pathToFileURL(join(import.meta.dirname, '..', 'connect-to-cdp.ts')).href;
  const metadataGlobalUrl = pathToFileURL(join(import.meta.dirname, '..', '..', '..', 'scripts', 'helpers', 'metadata-global.ts')).href;
  return `
    const { defineObsidianMetadataGlobal } = await import(${JSON.stringify(metadataGlobalUrl)});
    defineObsidianMetadataGlobal();
    const { connectToCdp } = await import(${JSON.stringify(connectToCdpUrl)});
    const owner = await connectToCdp({ isObsidianAppVisible: false });
    for (let index = 1; index < ${String(windowCount)}; index++) {
      await connectToCdp({ port: owner.port });
    }
    const windowCount = await owner.evalInObsidian({ callback: () => globalThis.electron.remote.BrowserWindow.getAllWindows().length });
    console.log(${JSON.stringify(READY_LINE_PREFIX)} + JSON.stringify({ port: owner.port, windowCount }));
    setInterval(() => {}, 1000);
  `;
}

/**
 * Waits for the launching process to report that every window is open.
 *
 * @param launcher - The launching process.
 * @returns What it reported.
 * @throws Error with the process's output if it exits first.
 */
async function readLauncherReport(launcher: ChildProcess): Promise<LauncherReport> {
  return new Promise<LauncherReport>((resolve, reject) => {
    let output = '';
    function onData(chunk: Buffer): void {
      output += chunk.toString();
      const line = output.split('\n').slice(0, -1).find((candidate) => candidate.startsWith(READY_LINE_PREFIX));
      if (line !== undefined) {
        resolve(JSON.parse(line.slice(READY_LINE_PREFIX.length)) as LauncherReport);
      }
    }
    launcher.stdout?.on('data', onData);
    launcher.stderr?.on('data', onData);
    launcher.once('error', reject);
    launcher.once('exit', (code) => {
      reject(new Error(`The launching process exited with code ${String(code)} before every window was open:\n${output}`));
    });
  });
}
