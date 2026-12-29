/**
 * @file
 *
 * Checks on a real owned instance that it does not keep Obsidian's per-user CLI
 * pipe (L59).
 *
 * On a developer's machine the everyday Obsidian usually holds the pipe, so the
 * owned instance never gets it and the first test alone would pass without the
 * release. The second one gives the main process a server on a pipe of its own that
 * is named like the CLI one, which no other process can hold, and closes it with
 * the expression the transport runs.
 */

import type { Server } from 'node:net';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../../vault/temporary-vault.ts';
import { buildReleaseCliPipeExpression } from './cli-pipe.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;

const temporaryVault = new TemporaryVault();
let vaultPath: string;

beforeAll(async () => {
  await temporaryVault.register();
  vaultPath = temporaryVault.path;
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
});

/**
 * The part of the main process's `process` the test reads.
 */
interface MainProcess {
  readonly _getActiveHandles: () => Partial<Server>[];
}

/**
 * What happened to the stand-in server.
 */
interface StandInRelease {
  readonly isListeningAfter: boolean;
  readonly isListeningBefore: boolean;
  readonly result: string;
}

describe('the CLI pipe of an owned instance', () => {
  it('is not held once the vault is ready', async () => {
    const addresses = await evalInObsidian({
      callback(): string[] {
        // eslint-disable-next-line no-restricted-syntax -- Approved double cast: `_getActiveHandles` is an undocumented Node member no typings declare.
        const mainProcess = globalThis.electron.remote.process as unknown as MainProcess;
        return mainProcess._getActiveHandles()
          .filter((handle) => handle.listening === true)
          .map((handle) => JSON.stringify(handle.address?.() ?? null));
      },
      vaultPath
    });

    expect(addresses.filter((address) => address.includes('obsidian-cli'))).toEqual([]);
  });

  it('is closed in the main process when the instance holds it', async () => {
    const release = await evalInObsidian({
      async callback({ expression, lib }): Promise<StandInRelease> {
        const { remote } = globalThis.electron;
        const net = remote.require('node:net') as typeof import('node:net');
        const path = remote.require('node:path') as typeof import('node:path');
        const name = `obsidian-cli-test-${String(remote.process.pid)}`;
        const server = net.createServer();
        server.listen(remote.process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(remote.app.getPath('userData'), '.obsidian-cli.sock'));
        await lib.waitUntil({ predicate: () => server.listening });
        const isListeningBefore = server.listening;
        const result = String(globalThis.eval(expression));
        return { isListeningAfter: server.listening, isListeningBefore, result };
      },
      input: { expression: buildReleaseCliPipeExpression() },
      vaultPath
    });

    expect(release).toEqual({ isListeningAfter: false, isListeningBefore: true, result: 'released' });
  });
});
