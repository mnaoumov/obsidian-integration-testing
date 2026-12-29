/**
 * @file
 *
 * Arms the quit trail (`quit-trail.ts`) and the parent-liveness watchdog
 * (`parent-liveness.ts`) again in every document the owned instance's window
 * loads after the first one.
 *
 * Both live in the page, so a reload drops them: `app.emulateMobile` reloads the
 * window, and any test can. An instance whose page was reloaded and whose
 * launching process then exited without tearing it down had nothing left to end
 * it, and kept running hidden.
 *
 * The expression is registered through `Page.addScriptToEvaluateOnNewDocument`,
 * which Chromium runs before the page's own scripts and in every frame. Only the
 * window's own document may hold the guards: a socket held by a frame closes with
 * the frame.
 */

import { buildParentLivenessWatchdogExpression } from './parent-liveness.ts';
import { buildQuitTrailExpression } from './quit-trail.ts';

/**
 * Params of {@link buildReloadGuardExpression}.
 */
export interface BuildReloadGuardExpressionParams {
  /**
   * The loopback port of the launching process's liveness server.
   */
  readonly parentLivenessPort: number;

  /**
   * The absolute path of the quit trail file.
   */
  readonly quitTrailPath: string;
}

/**
 * Builds the script that arms both guards in a new document of the window. The
 * trail goes first, because the watchdog writes its own line to it.
 *
 * Written in ES5 style for the same reason as the guards themselves (**L26**).
 *
 * @param params - The liveness port and the trail path the first document was armed with.
 * @returns The expression; it evaluates to `'not-top'` in a frame, and to what the watchdog answers in the window's own document.
 */
export function buildReloadGuardExpression(params: BuildReloadGuardExpressionParams): string {
  return `(function() {
  if (window.top !== window) { return 'not-top'; }
  ${buildQuitTrailExpression(params.quitTrailPath)};
  return ${buildParentLivenessWatchdogExpression(params.parentLivenessPort)};
})()`;
}
