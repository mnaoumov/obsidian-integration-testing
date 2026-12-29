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
  it,
  vi
} from 'vitest';

import type { OptionalPageStateHolder } from '../../namespace/page-state.ts';

import { evalInObsidian } from '../../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../../vault/temporary-vault.ts';
import { buildParentLivenessWatchdogExpression } from './parent-liveness.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;
const RELOAD_POLL_INTERVAL_IN_MILLISECONDS = 250;
const RELOAD_TEST_TIMEOUT_FACTOR = 2;
const RELOAD_TIMEOUT_IN_MILLISECONDS = 60_000;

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
 * What the reload check reports back out of the renderer.
 */
interface ReloadedSocketState {
  readonly isReloaded: boolean;
  readonly readyState: string | undefined;
  readonly remotePort: number | undefined;
}

// The marker lives in the harness's per-test fixture record, which a reload drops with its document.
declare module '../../eval/eval-in-obsidian.ts' {
  interface IntegrationTestingFixtures {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The test sets its marker.
    parentLivenessReloadSentinel?: boolean;
  }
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

  /*
   * The socket lives in the page, so a reload (`app.emulateMobile`, or any test's own) drops it. The page
   * loaded next has to open its own, or nothing ends the instance once the process that launched it is gone.
   */
  it('is armed again after the page reloads', async () => {
    const remotePortBefore = await readRemotePort();
    await evalInObsidian({
      callback({ fixtures }): void {
        fixtures.parentLivenessReloadSentinel = true;
        // From a timer, because the eval that reloads the page cannot answer.
        setTimeout(() => {
          location.reload();
        }, 0);
      },
      vaultPath
    });

    await vi.waitFor(async () => {
      expect(await readReloadedSocket()).toStrictEqual({ isReloaded: true, readyState: 'open', remotePort: remotePortBefore });
    }, { interval: RELOAD_POLL_INTERVAL_IN_MILLISECONDS, timeout: RELOAD_TIMEOUT_IN_MILLISECONDS });
  }, RELOAD_TIMEOUT_IN_MILLISECONDS * RELOAD_TEST_TIMEOUT_FACTOR);
});

/**
 * Reads the watchdog socket, and whether the page is a later document than the one the reload test marked.
 *
 * @returns The state of the socket in the current document.
 */
async function readReloadedSocket(): Promise<ReloadedSocketState> {
  return evalInObsidian({
    callback({ fixtures }): ReloadedSocketState {
      // eslint-disable-next-line no-restricted-syntax -- Approved double cast, same rationale as above.
      const holder = globalThis as unknown as ParentLivenessHolder;
      const socket = holder.__obsidianIntegrationTesting?.state?.parentLiveness;
      return {
        isReloaded: fixtures.parentLivenessReloadSentinel === undefined,
        readyState: socket?.readyState,
        remotePort: socket?.remotePort
      };
    },
    vaultPath
  });
}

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
