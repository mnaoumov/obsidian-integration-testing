/**
 * @file
 *
 * Waits until an owned instance's window has drawn a frame.
 *
 * The first launch on a fresh machine, which every CI run is, can draw none for
 * seconds after the vault is ready: up to 6.8 s on GitHub's `ubuntu-24.04`
 * runners, in more than half of the launches measured. `requestAnimationFrame`
 * does not fire in that gap, although the document is visible and focused, and
 * Obsidian renders Reading view only in `requestAnimationFrame`. A test that
 * starts in the gap spends its own timeouts on it.
 *
 * The gap ends by itself, so the harness waits it out as part of the launch.
 */

/**
 * How long the launch waits for the first frame. Several times the longest gap
 * measured, so running out of it means a window that does not draw at all.
 */
export const FIRST_FRAME_TIMEOUT_IN_MILLISECONDS = 30_000;

/**
 * A first frame that took at least this long is logged.
 */
export const SLOW_FIRST_FRAME_THRESHOLD_IN_MILLISECONDS = 500;

const FIRST_FRAME_DRAWN = 'drawn';

/**
 * How the wait ended.
 */
export interface FirstFrameWait {
  /**
   * How long the wait took.
   */
  readonly elapsedInMilliseconds: number;

  /**
   * Whether the window drew a frame.
   */
  readonly isDrawn: boolean;
}

/**
 * Parameters for {@link waitForFirstFrame}.
 */
export interface WaitForFirstFrameParams {
  /**
   * Evaluates an expression in the owned window, awaiting the promise it returns.
   *
   * @param expression - The expression.
   * @returns The value.
   */
  readonly evaluate: (this: void, expression: string) => Promise<string>;

  /**
   * Returns the current time in milliseconds.
   *
   * @returns The time.
   */
  readonly now: (this: void) => number;

  /**
   * How long one evaluation waits for a frame. It must stay under the per-eval cap.
   */
  readonly probeTimeoutInMilliseconds: number;

  /**
   * How long to wait in total.
   */
  readonly timeoutInMilliseconds: number;
}

/**
 * Builds the expression that asks the window for one animation frame and answers
 * whether it came in time. ES5, because it must parse on the oldest supported
 * renderer.
 *
 * @param timeoutInMilliseconds - How long to wait for the frame.
 * @returns The expression.
 */
export function buildFirstFrameProbeExpression(timeoutInMilliseconds: number): string {
  return `new Promise(function(resolve) {
  var timer = window.setTimeout(function() { resolve('pending'); }, ${String(timeoutInMilliseconds)});
  window.requestAnimationFrame(function() { window.clearTimeout(timer); resolve('${FIRST_FRAME_DRAWN}'); });
})`;
}

/**
 * Describes a wait worth telling the reader about.
 *
 * @param wait - How the wait ended.
 * @returns The message, or `null` when the first frame came promptly.
 */
export function describeFirstFrameWait(wait: FirstFrameWait): null | string {
  const elapsed = `${String(Math.round(wait.elapsedInMilliseconds))}ms`;
  if (!wait.isDrawn) {
    return `WARNING: The owned window drew no frame within ${elapsed} of its vault being ready. `
      + 'Going on without one: requestAnimationFrame does not fire, so anything Obsidian renders in it, Reading view included, stays empty.';
  }
  return wait.elapsedInMilliseconds < SLOW_FIRST_FRAME_THRESHOLD_IN_MILLISECONDS
    ? null
    : `The owned window drew its first frame ${elapsed} after its vault was ready.`;
}

/**
 * Asks the window for a frame, one short evaluation at a time, until one is drawn
 * or the budget runs out.
 *
 * @param params - The parameters.
 * @returns How the wait ended.
 */
export async function waitForFirstFrame(params: WaitForFirstFrameParams): Promise<FirstFrameWait> {
  const expression = buildFirstFrameProbeExpression(params.probeTimeoutInMilliseconds);
  const start = params.now();
  for (;;) {
    const isDrawn = await params.evaluate(expression) === FIRST_FRAME_DRAWN;
    const elapsedInMilliseconds = params.now() - start;
    if (isDrawn || elapsedInMilliseconds >= params.timeoutInMilliseconds) {
      return { elapsedInMilliseconds, isDrawn };
    }
  }
}
