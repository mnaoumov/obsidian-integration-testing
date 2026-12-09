import {
  readFileSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { OptionalPageStateHolder } from '../../namespace/page-state.ts';

import {
  buildQuitTrailExpression,
  describeQuitTrail,
  getQuitTrailPath,
  QUIT_TRAIL_FILE_NAME,
  readQuitTrail,
  removeQuitTrail
} from './quit-trail.ts';

vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  rmSync: vi.fn()
}));

const TRAIL_PATH = 'C:\\data\\userdata-x\\obsidian-integration-testing-quit-trail.log';
const ARMED_LINE = '2026-12-09T10:00:00.000Z armed in app://obsidian.md/index.html';

/**
 * What the armed trail puts in the page state.
 */
interface QuitTrail {
  readonly record: (reason: string) => void;
}

/**
 * The page-state member the trail adds.
 */
interface QuitTrailPageState {
  readonly quitTrail: QuitTrail;
}

/**
 * The pieces a test needs to drive the armed trail.
 */
interface TrailWindowStub {
  readonly appendFileSync: ReturnType<typeof vi.fn>;
  readonly listeners: Map<string, () => void>;
  readonly originalClose: ReturnType<typeof vi.fn>;
  readonly windowStub: Record<string, unknown>;
}

describe('getQuitTrailPath', () => {
  it('should put the trail in the user-data directory', () => {
    expect(getQuitTrailPath('C:\\data')).toBe(join('C:\\data', QUIT_TRAIL_FILE_NAME));
  });
});

describe('readQuitTrail', () => {
  beforeEach(() => {
    vi.mocked(readFileSync).mockReset();
  });

  it('should return the whole trail when it is short', () => {
    vi.mocked(readFileSync).mockReturnValue(`${ARMED_LINE}\n`);
    expect(readQuitTrail('C:\\data')).toBe(`${ARMED_LINE}\n`);
  });

  it('should keep only the end of a long trail', () => {
    const LONG_LENGTH = 5000;
    vi.mocked(readFileSync).mockReturnValue(`${'a'.repeat(LONG_LENGTH)}end`);
    const trail = readQuitTrail('C:\\data');
    expect(trail.startsWith('...')).toBe(true);
    expect(trail.endsWith('end')).toBe(true);
    expect(trail.length).toBeLessThan(LONG_LENGTH);
  });

  it('should return an empty string when there is no trail', () => {
    vi.mocked(readFileSync).mockImplementation(() => {
      throw new Error('ENOENT');
    });
    expect(readQuitTrail('C:\\data')).toBe('');
  });
});

describe('removeQuitTrail', () => {
  it('should remove the trail', () => {
    vi.mocked(rmSync).mockReset();
    removeQuitTrail('C:\\data');
    expect(rmSync).toHaveBeenCalledWith(getQuitTrailPath('C:\\data'), { force: true });
  });

  it('should swallow a failed removal', () => {
    vi.mocked(rmSync).mockImplementation(() => {
      throw new Error('EBUSY');
    });
    expect(() => {
      removeQuitTrail('C:\\data');
    }).not.toThrow();
  });
});

describe('describeQuitTrail', () => {
  it('should say the trail was never armed when it is empty', () => {
    expect(describeQuitTrail('  ')).toContain('never armed');
  });

  it('should point outside the page when only the armed line is there', () => {
    expect(describeQuitTrail(`${ARMED_LINE}\n`)).toBe(
      `Nothing in the page closed its window or unloaded it, so the quit came from Obsidian's main process or from another process.\n${ARMED_LINE}`
    );
  });

  it('should list what the page recorded', () => {
    const trail = `${ARMED_LINE}\n2026-12-09T10:00:05.000Z window.close() was called in the page\n    at closeIt (plugin:x:1:1)\n`;
    expect(describeQuitTrail(trail)).toBe(`What the page recorded before the exit, newest last:\n${trail.trim()}`);
  });
});

describe('buildQuitTrailExpression', () => {
  it('should stay parseable on an ES5-era engine', () => {
    const expression = buildQuitTrailExpression(TRAIL_PATH);
    expect(expression).not.toMatch(/[=]>|\?\.|\?\?|\blet\b|\bconst\b/);
  });

  it('should report unavailable when the renderer has no Node access', () => {
    const windowStub: Record<string, unknown> = {
      require: (): never => {
        throw new Error('require is not defined');
      }
    };
    expect(evaluateTrail(windowStub)).toBe('unavailable');
  });

  it('should write the armed line, and report already-armed the second time', () => {
    const { appendFileSync, windowStub } = createTrailWindowStub();

    expect(evaluateTrail(windowStub)).toBe('armed');
    expect(evaluateTrail(windowStub)).toBe('already-armed');
    expect(appendFileSync).toHaveBeenCalledTimes(1);
    expect(appendFileSync.mock.calls[0]?.[0]).toBe(TRAIL_PATH);
    expect(String(appendFileSync.mock.calls[0]?.[1])).toContain(' armed in app://obsidian.md/index.html');
  });

  it('should record window.close() and then close', () => {
    const { appendFileSync, originalClose, windowStub } = createTrailWindowStub();
    evaluateTrail(windowStub);

    (windowStub['close'] as () => void)();

    expect(String(appendFileSync.mock.calls[1]?.[1])).toContain('window.close() was called in the page');
    expect(originalClose).toHaveBeenCalledTimes(1);
  });

  it('should record the page unloading', () => {
    const { appendFileSync, listeners, windowStub } = createTrailWindowStub();
    evaluateTrail(windowStub);

    listeners.get('beforeunload')?.();

    expect(String(appendFileSync.mock.calls[1]?.[1])).toContain('the page is unloading');
  });

  it('should expose record to the watchdog through the page state', () => {
    const { appendFileSync, windowStub } = createTrailWindowStub();
    evaluateTrail(windowStub);

    (windowStub as OptionalPageStateHolder<QuitTrailPageState>).__obsidianIntegrationTesting?.state?.quitTrail.record('watchdog reason');

    expect(String(appendFileSync.mock.calls[1]?.[1])).toContain('watchdog reason');
  });

  it('should fall back to the bare fs specifier, and keep a page whose write fails working', () => {
    const appendFileSync = vi.fn(() => {
      throw new Error('EACCES');
    });
    const originalClose = vi.fn();
    const windowStub: Record<string, unknown> = {
      addEventListener: vi.fn(),
      close: originalClose,
      location: { href: 'app://obsidian.md/index.html' },
      require: (specifier: string): unknown => {
        if (specifier === 'node:fs') {
          throw new Error('Cannot find module');
        }
        return { appendFileSync };
      }
    };

    expect(evaluateTrail(windowStub)).toBe('armed');
    (windowStub['close'] as () => void)();
    expect(originalClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * Builds a `window` stub whose `require('node:fs')` records every append.
 *
 * @returns The stub and its spies.
 */
function createTrailWindowStub(): TrailWindowStub {
  const appendFileSync = vi.fn();
  const listeners = new Map<string, () => void>();
  const originalClose = vi.fn();
  const windowStub: Record<string, unknown> = {
    addEventListener: (name: string, listener: () => void): void => {
      listeners.set(name, listener);
    },
    close: originalClose,
    location: { href: 'app://obsidian.md/index.html' },
    require: (): unknown => ({ appendFileSync })
  };
  return { appendFileSync, listeners, originalClose, windowStub };
}

/**
 * Evaluates the trail expression against a stubbed `window`, the way the
 * transport delivers it over CDP.
 *
 * @param windowStub - The object the expression should see as `window`.
 * @returns The expression's result.
 */
function evaluateTrail(windowStub: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func -- Evaluating the built expression IS the behavior under test; the source is our own builder.
  const run = new Function('window', `return ${buildQuitTrailExpression(TRAIL_PATH)};`) as (win: Record<string, unknown>) => string;
  return run(windowStub);
}
