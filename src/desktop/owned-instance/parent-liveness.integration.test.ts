/**
 * @file
 *
 * Behavioral check that the parent-liveness watchdog (**L33**) is actually
 * armed inside a harness-owned instance's renderer.
 *
 * The watchdog's real trigger — the harness process dying without running
 * teardown — cannot be exercised from inside a test that the harness process is
 * itself running. What a test CAN assert is the precondition that makes the
 * trigger work: a live socket from the renderer back to this process. If the
 * socket is open, the kernel closing it on our death is not in doubt; that part
 * is the operating system's job, not ours.
 *
 * So this suite verifies the half that can silently rot — the renderer having
 * Node access, `require('node:net')` resolving, the connection surviving past
 * arming, and re-arming staying idempotent.
 *
 * It also covers the one failure the watchdog itself used to cause: a socket
 * closing under a perfectly live instance. That is reproducible from inside the
 * harness — close the socket and see whether the app is still there afterwards.
 */

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { OptionalPageStateHolder } from '../../namespace/page-state.ts';

import { evalInObsidian } from '../../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../../vault/temporary-vault.ts';
import { buildParentLivenessWatchdogExpression } from './parent-liveness.ts';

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
 * Where the watchdog stores its socket: the harness namespace's page state.
 */
type ParentLivenessHolder = OptionalPageStateHolder<ParentLivenessPageState>;

interface ParentLivenessPageState {
  readonly parentLiveness?: ParentLivenessSocket;
}

/**
 * The subset of the renderer's watchdog socket a test reads.
 */
interface ParentLivenessSocket {
  readonly destroy: () => void;
  readonly localPort?: number;
  readonly readyState?: string;
  readonly remotePort?: number;
}

/**
 * What the re-arm check reports back out of the renderer: the socket before the
 * close and the one that replaced it.
 */
interface ReArmedSocketState {
  readonly afterLocalPort: number | undefined;
  readonly afterReadyState: string | undefined;
  readonly afterRemotePort: number | undefined;
  readonly beforeLocalPort: number | undefined;
  readonly beforeRemotePort: number | undefined;
}

/**
 * What the arming check reports back out of the renderer.
 */
interface WatchdogSocketState {
  readonly isArmed: boolean;
  readonly readyState: string | undefined;
  readonly remotePort: number | undefined;
}

describe('parent-liveness watchdog', () => {
  it('holds an open socket back to the harness process', async () => {
    const state = await evalInObsidian({
      callback(): WatchdogSocketState {
        // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the watchdog's window property is internal to the harness and deliberately not declared globally.
        const holder = globalThis as unknown as ParentLivenessHolder;
        const socket = holder.__obsidianIntegrationTesting?.state?.parentLiveness;
        return {
          isArmed: Boolean(socket),
          readyState: socket?.readyState,
          remotePort: socket?.remotePort
        };
      },
      vaultPath
    });

    expect(state.isArmed).toBe(true);
    expect(state.readyState).toBe('open');
    expect(state.remotePort).toBeGreaterThan(0);
  });

  it('is idempotent — re-arming reuses the existing socket', async () => {
    const before = await readRemotePort();

    // Re-evaluate the very expression the transport uses. The port is irrelevant
    // here: a second arming must short-circuit before it ever tries to connect.
    const UNUSED_PORT = 1;
    const result = await evalInObsidian({
      callback({ expression }): string {
        // Runs the harness's own expression exactly as the transport delivers it.
        return String(globalThis.eval(expression));
      },
      input: { expression: buildParentLivenessWatchdogExpression(UNUSED_PORT) },
      vaultPath
    });

    expect(result).toBe('already-armed');
    expect(await readRemotePort()).toBe(before);
  });

  /*
   * The regression this suite exists for. A renderer's idle liveness socket sends
   * `FIN` on its own — measured minutes into a run whose harness was still
   * listening — and the watchdog used to read that as "the harness died" and
   * destroy the app, taking every test file scheduled after it with it. Closing
   * the socket by hand reproduces that exact event; the instance answering this
   * eval at all is the assertion.
   */
  it('survives its socket closing, re-arming on the same port', async () => {
    const state = await evalInObsidian({
      async callback({ lib }): Promise<ReArmedSocketState> {
        // eslint-disable-next-line no-restricted-syntax -- Approved double cast, same rationale as above.
        const holder = globalThis as unknown as ParentLivenessHolder;
        const before = holder.__obsidianIntegrationTesting?.state?.parentLiveness;
        const beforeLocalPort = before?.localPort;
        const beforeRemotePort = before?.remotePort;

        before?.destroy();
        await lib.waitUntil({
          predicate: (): boolean => {
            const current = holder.__obsidianIntegrationTesting?.state?.parentLiveness;
            return current !== before && current?.readyState === 'open';
          }
        });

        const after = holder.__obsidianIntegrationTesting?.state?.parentLiveness;
        return {
          afterLocalPort: after?.localPort,
          afterReadyState: after?.readyState,
          afterRemotePort: after?.remotePort,
          beforeLocalPort,
          beforeRemotePort
        };
      },
      vaultPath
    });

    // A new connection, so a new local port — but back to the same harness.
    expect(state.afterReadyState).toBe('open');
    expect(state.afterRemotePort).toBe(state.beforeRemotePort);
    expect(state.afterLocalPort).not.toBe(state.beforeLocalPort);
  });
});

/**
 * Reads the watchdog socket's remote port from the renderer.
 *
 * @returns The remote port, or `null` when no socket is armed.
 */
async function readRemotePort(): Promise<null | number> {
  return evalInObsidian({
    callback(): null | number {
      // eslint-disable-next-line no-restricted-syntax -- Approved double cast, same rationale as above.
      const holder = globalThis as unknown as ParentLivenessHolder;
      return holder.__obsidianIntegrationTesting?.state?.parentLiveness?.remotePort ?? null;
    },
    vaultPath
  });
}
