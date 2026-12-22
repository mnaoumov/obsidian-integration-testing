import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  buildFirstFrameProbeExpression,
  describeFirstFrameWait,
  SLOW_FIRST_FRAME_THRESHOLD_IN_MILLISECONDS,
  waitForFirstFrame
} from './first-frame.ts';

const PROBE_TIMEOUT_IN_MILLISECONDS = 1000;

/**
 * Evaluates the probe expression against a stand-in window.
 *
 * @param requestAnimationFrame - The window's `requestAnimationFrame`.
 * @returns What the probe resolves to.
 */
function evaluateProbe(requestAnimationFrame: (callback: () => void) => void): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func -- The expression is evaluated the way the renderer does, against a stand-in `window`.
  const evaluate = new Function('window', `return ${buildFirstFrameProbeExpression(PROBE_TIMEOUT_IN_MILLISECONDS)};`) as (
    windowStub: Record<string, unknown>
  ) => Promise<string>;
  return evaluate({ clearTimeout, requestAnimationFrame, setTimeout });
}

describe('buildFirstFrameProbeExpression', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should answer drawn once the frame callback runs, leaving no timer behind', async () => {
    await expect(evaluateProbe((callback) => {
      callback();
    })).resolves.toBe('drawn');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should answer pending when no frame comes in time', async () => {
    const result = evaluateProbe(vi.fn());
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_IN_MILLISECONDS);
    await expect(result).resolves.toBe('pending');
  });
});

describe('waitForFirstFrame', () => {
  it('should ask again until a frame is drawn', async () => {
    const answers = ['pending', 'pending', 'drawn'];
    let time = 0;
    const evaluate = vi.fn((_expression: string) => {
      time += PROBE_TIMEOUT_IN_MILLISECONDS;
      return Promise.resolve(answers.shift() ?? '');
    });
    await expect(waitForFirstFrame({
      evaluate,
      now: () => time,
      probeTimeoutInMilliseconds: PROBE_TIMEOUT_IN_MILLISECONDS,
      timeoutInMilliseconds: 10_000
    })).resolves.toEqual({ elapsedInMilliseconds: 3000, isDrawn: true });
    expect(evaluate).toHaveBeenCalledTimes(3);
    expect(evaluate).toHaveBeenCalledWith(buildFirstFrameProbeExpression(PROBE_TIMEOUT_IN_MILLISECONDS));
  });

  it('should give up once the budget has run out', async () => {
    let time = 0;
    await expect(waitForFirstFrame({
      evaluate: () => {
        time += PROBE_TIMEOUT_IN_MILLISECONDS;
        return Promise.resolve('pending');
      },
      now: () => time,
      probeTimeoutInMilliseconds: PROBE_TIMEOUT_IN_MILLISECONDS,
      timeoutInMilliseconds: 2000
    })).resolves.toEqual({ elapsedInMilliseconds: 2000, isDrawn: false });
  });
});

describe('describeFirstFrameWait', () => {
  it('should say nothing about a prompt frame', () => {
    expect(describeFirstFrameWait({ elapsedInMilliseconds: SLOW_FIRST_FRAME_THRESHOLD_IN_MILLISECONDS - 1, isDrawn: true })).toBeNull();
  });

  it('should say how long a slow frame took', () => {
    expect(describeFirstFrameWait({ elapsedInMilliseconds: 6800.4, isDrawn: true }))
      .toBe('The owned window drew its first frame 6800ms after its vault was ready.');
  });

  it('should warn about a window that never drew', () => {
    expect(describeFirstFrameWait({ elapsedInMilliseconds: 30_000, isDrawn: false }))
      .toContain('WARNING: The owned window drew no frame within 30000ms');
  });
});
