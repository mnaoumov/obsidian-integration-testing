import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { noop } from '../../noop.ts';
import { buildReloadGuardExpression } from './reload-guard.ts';

const PORT = 51_888;
const TRAIL_PATH = '/tmp/profile/quit-trail.log';

interface LocationStub {
  readonly href: string;
}

interface WindowStub {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: the expression creates the namespace.
  __obsidianIntegrationTesting?: unknown;
  readonly addEventListener: () => void;
  readonly close: () => void;
  readonly location: LocationStub;
  readonly require: (moduleName: string) => unknown;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: a test makes the window a frame.
  top: unknown;
}

describe('buildReloadGuardExpression', () => {
  it('should arm the quit trail, then the watchdog, in the document of the window', () => {
    const calls: string[] = [];
    const windowStub = createWindowStub(calls);

    expect(evaluate(windowStub)).toBe('armed');
    expect(calls).toStrictEqual([`trail ${TRAIL_PATH}`, `connect ${String(PORT)}`]);
    expect(windowStub.__obsidianIntegrationTesting).toMatchObject({
      state: { parentLiveness: expect.anything() as unknown, quitTrail: expect.anything() as unknown }
    });
  });

  it('should leave a document that is already armed as it is', () => {
    const calls: string[] = [];
    const windowStub = createWindowStub(calls);
    evaluate(windowStub);
    calls.length = 0;

    expect(evaluate(windowStub)).toBe('already-armed');
    expect(calls).toStrictEqual([]);
  });

  it('should do nothing in a frame', () => {
    const calls: string[] = [];
    const windowStub = createWindowStub(calls);
    windowStub.top = {};

    expect(evaluate(windowStub)).toBe('not-top');
    expect(calls).toStrictEqual([]);
    expect(windowStub.__obsidianIntegrationTesting).toBeUndefined();
  });
});

function createWindowStub(calls: string[]): WindowStub {
  const modules: Record<string, unknown> = {
    'node:fs': {
      appendFileSync: (path: string): void => {
        calls.push(`trail ${path}`);
      }
    },
    'node:net': {
      connect: (port: number): unknown => {
        calls.push(`connect ${String(port)}`);
        return { on: vi.fn() };
      }
    }
  };
  const windowStub: WindowStub = {
    addEventListener: noop,
    close: noop,
    location: { href: 'app://obsidian.md/index.html' },
    require: (moduleName) => modules[moduleName],
    top: null
  };
  windowStub.top = windowStub;
  return windowStub;
}

function evaluate(windowStub: WindowStub): unknown {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func -- The expression is what the transport hands to the page; evaluating it is the test.
  return (new Function('window', `return ${buildReloadGuardExpression({ parentLivenessPort: PORT, quitTrailPath: TRAIL_PATH })};`) as (window: WindowStub) => unknown)(windowStub);
}
