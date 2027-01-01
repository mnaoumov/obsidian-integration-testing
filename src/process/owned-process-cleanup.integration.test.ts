import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';

import { spawn } from 'node:child_process';
import {
  connect,
  createServer
} from 'node:net';
import process from 'node:process';
import {
  expect,
  it
} from 'vitest';

import { assertNonNullable } from '../type-guards.ts';
import {
  killProcessTree,
  killProcessTreeAsync
} from './kill-process-tree.ts';
import {
  buildHostPortOwnerQuery,
  listPortOwnerPids,
  PORT_OWNER_QUERY_TIMEOUT_IN_MILLISECONDS
} from './port-owner-query.ts';
import { checkIsProcessAlive } from './process-liveness.ts';

// Room for the port queries of one test at their full budget, and for the kill.
const TEST_TIMEOUT_IN_MILLISECONDS = PORT_OWNER_QUERY_TIMEOUT_IN_MILLISECONDS * 3;

it('releases an owned listener while the harness event loop keeps running', async () => {
  const child = spawn(process.execPath, [
    '-e',
    `
    const server = require('node:net').createServer();
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const HEARTBEAT_INTERVAL_IN_MILLISECONDS = 1;
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => {
        reject(new Error('Listener exited before becoming ready'));
      });
      child.stdout.once('data', (chunk: Buffer) => {
        resolve(Number(chunk.toString().trim()));
      });
    });
    const pid = child.pid;
    assertNonNullable(pid);
    const failures: string[] = [];
    const params = {
      log: (message: string): void => {
        failures.push(message);
      },
      port,
      timeoutInMilliseconds: PORT_OWNER_QUERY_TIMEOUT_IN_MILLISECONDS
    };
    expect(await listPortOwnerPids(params)).toContain(pid);
    let heartbeatCount = 0;
    const heartbeat = setInterval(() => {
      heartbeatCount++;
    }, HEARTBEAT_INTERVAL_IN_MILLISECONDS);
    try {
      await killProcessTreeAsync(child);
      expect(checkIsProcessAlive(pid)).toBe(false);
      expect(await listPortOwnerPids(params)).toEqual([]);
      expect(heartbeatCount).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    } finally {
      clearInterval(heartbeat);
    }
  } finally {
    if (child.pid !== undefined && checkIsProcessAlive(child.pid)) {
      killProcessTree(child);
    }
  }
}, TEST_TIMEOUT_IN_MILLISECONDS);

// Closing thousands of sockets keeps the dying process on its port for a while after its PID already reads as dead, as a busy machine does.
it.runIf(process.platform === 'win32')('returns only once a slowly dying child has released its port', async () => {
  const child = spawn(process.execPath, [
    '-e',
    `
    const SOCKET_COUNT = 5000;
    const { createSocket } = require('node:dgram');
    let boundCount = 0;
    for (let index = 0; index < SOCKET_COUNT; index++) {
      createSocket('udp4').bind(0, '127.0.0.1', () => {
        boundCount++;
        if (boundCount === SOCKET_COUNT) {
          const server = require('node:net').createServer();
          server.listen(0, '127.0.0.1', () => console.log(server.address().port));
        }
      });
    }
  `
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    const port = Number(await readFirstLine(child));
    await killProcessTreeAsync(child);
    // Binding the port asks at once, where a `netstat` run could outlast the delay under test.
    await expect(listenAndClose(port)).resolves.toBeUndefined();
  } finally {
    if (child.pid !== undefined && checkIsProcessAlive(child.pid)) {
      killProcessTree(child);
    }
  }
}, TEST_TIMEOUT_IN_MILLISECONDS);

// A CDP client (the test runner) holds a socket on the instance's port. Listing it as an owner made the teardown kill its own runner on Linux.
it('lists only the listener, never a client of the port', async () => {
  const listener = spawn(process.execPath, [
    '-e',
    `
    const server = require('node:net').createServer();
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const children = [listener];
  const selfSockets: Socket[] = [];
  try {
    const port = Number(await readFirstLine(listener));
    const client = spawn(process.execPath, [
      '-e',
      `
      require('node:net').connect(Number(process.argv[1]), '127.0.0.1', () => console.log('connected'));
      setInterval(() => {}, 1000);
    `,
      String(port)
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.push(client);
    await readFirstLine(client);
    await new Promise<void>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', resolve);
      socket.once('error', reject);
      selfSockets.push(socket);
    });

    const failures: string[] = [];
    const pids = await listPortOwnerPids({
      log: (message) => {
        failures.push(message);
      },
      port,
      timeoutInMilliseconds: PORT_OWNER_QUERY_TIMEOUT_IN_MILLISECONDS
    });
    expect(failures).toEqual([]);
    expect(pids).toEqual([listener.pid]);
    expect(buildHostPortOwnerQuery(port).command).toBe(process.platform === 'win32' ? 'netstat' : 'lsof');
  } finally {
    for (const socket of selfSockets) {
      socket.destroy();
    }
    for (const child of children) {
      if (child.pid !== undefined && checkIsProcessAlive(child.pid)) {
        killProcessTree(child);
      }
    }
  }
}, TEST_TIMEOUT_IN_MILLISECONDS);

async function listenAndClose(port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.close(() => {
        resolve();
      });
    });
  });
}

async function readFirstLine(child: ChildProcess): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => {
      reject(new Error('Child exited before becoming ready'));
    });
    child.stdout?.once('data', (chunk: Buffer) => {
      resolve(chunk.toString().trim());
    });
  });
}
