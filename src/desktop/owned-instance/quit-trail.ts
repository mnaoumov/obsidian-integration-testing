/**
 * @file
 *
 * Records, inside the owned instance's page, who closed its window, so an exit
 * the harness did not order can say who asked for it.
 *
 * On Windows and Linux, Obsidian's main process quits as soon as its last window
 * closes (`window-all-closed`), and that quit is a clean exit with code 0. So a
 * code-0 exit nobody ordered is almost always a closed window, and the process
 * exit says nothing about what closed it. The page can: the trail is armed in the
 * renderer once the vault is ready, and appends one line, with a stack, for
 * every way the page itself can end the window:
 *
 * 1. `window.close()`, from any caller in the page;
 * 2. the parent-liveness watchdog destroying the window (`parent-liveness.ts`
 *    writes its own line, naming the failed probes);
 * 3. the page unloading at all (`beforeunload`), which a close from the main
 *    process, a reload or a navigation also passes through.
 *
 * Each line is written synchronously with `fs.appendFileSync`, before the act it
 * records, so it is on disk however fast the process goes. The launching process
 * reads the file when it sees an exit it did not order and puts it in the log and
 * in the exit marker. A trail that holds only its `armed` line says that nothing
 * in the page closed the window, which points outside it: Obsidian's main
 * process, or another process. A reload ends the page's trail, so
 * `reload-guard.ts` arms it again in the next document.
 *
 * Written in ES5 style for the same reason as the watchdog: it has to parse on
 * the Chromium 80-era renderers of the oldest supported Obsidian versions.
 */

import {
  readFileSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';

/**
 * The trail's file name inside the owned instance's user-data directory.
 */
export const QUIT_TRAIL_FILE_NAME = 'obsidian-integration-testing-quit-trail.log';

/**
 * How much of the trail's end is kept when it is read: enough for several
 * closes with their stacks, small enough to sit in an error message.
 */
const QUIT_TRAIL_TAIL_MAX_LENGTH = 4000;

/**
 * Builds the expression evaluated in the owned instance's renderer to arm the
 * trail. Idempotent: a second evaluation in the same page returns `'already-armed'`.
 *
 * @param trailPath - The absolute path of the trail file.
 * @returns The expression to evaluate, yielding `'armed'`, `'already-armed'`, or `'unavailable'`.
 */
export function buildQuitTrailExpression(trailPath: string): string {
  return String.raw`(function() {
  var NAMESPACE = '__obsidianIntegrationTesting';
  var FLAG = 'quitTrail';
  var namespace = window[NAMESPACE];
  if (!namespace) { namespace = {}; window[NAMESPACE] = namespace; }
  var state = namespace.state;
  if (!state) { state = {}; namespace.state = state; }
  if (state[FLAG]) { return 'already-armed'; }
  var fs;
  try {
    fs = window.require('node:fs');
  } catch (nodePrefixError) {
    try {
      fs = window.require('fs');
    } catch (barePrefixError) {
      return 'unavailable';
    }
  }
  var TRAIL_PATH = ${JSON.stringify(trailPath)};
  function record(reason) {
    var stack = '';
    try {
      stack = String(new Error('quit trail').stack || '').split('\n').slice(2).join('\n');
    } catch (stackError) {
      stack = '';
    }
    try {
      fs.appendFileSync(TRAIL_PATH, new Date().toISOString() + ' ' + reason + (stack ? '\n' + stack : '') + '\n');
    } catch (writeError) {
      /* The trail is a diagnostic; failing to write it must never change what the page does. */
    }
  }
  state[FLAG] = { record: record };
  var originalClose = window.close;
  window.close = function() {
    record('window.close() was called in the page');
    return originalClose.apply(window, arguments);
  };
  window.addEventListener('beforeunload', function() {
    record('the page is unloading (its window is closing, or it reloads or navigates)');
  });
  record('armed in ' + String(window.location && window.location.href));
  return 'armed';
})()`;
}

/**
 * Describes a trail for an exit report.
 *
 * @param trail - What {@link readQuitTrail} returned.
 * @returns The text to append to the report: what the page recorded, or why nothing is there.
 */
export function describeQuitTrail(trail: string): string {
  const trimmed = trail.trim();
  if (trimmed === '') {
    return 'The page recorded nothing about the exit: its quit trail was never armed (the instance died before its vault was ready) or could not be written.';
  }

  const lines = trimmed.split('\n').filter((line) => /^\d{4}-\d\d-\d\dT/.test(line));
  const hasOnlyArmedLine = lines.length > 0 && lines.every((line) => line.includes(' armed in '));
  const verdict = hasOnlyArmedLine
    ? 'Nothing in the page closed its window or unloaded it, so the quit came from Obsidian\'s main process or from another process.'
    : 'What the page recorded before the exit, newest last:';
  return `${verdict}\n${trimmed}`;
}

/**
 * Returns the trail's path inside a user-data directory.
 *
 * @param userDataDirectory - The owned instance's user-data directory.
 * @returns The trail file path.
 */
export function getQuitTrailPath(userDataDirectory: string): string {
  return join(userDataDirectory, QUIT_TRAIL_FILE_NAME);
}

/**
 * Reads the end of the trail.
 *
 * @param userDataDirectory - The owned instance's user-data directory.
 * @returns The trail's last part, or `''` when there is no trail or it cannot be read.
 */
export function readQuitTrail(userDataDirectory: string): string {
  let text: string;
  try {
    text = readFileSync(getQuitTrailPath(userDataDirectory), 'utf-8');
  } catch {
    return '';
  }

  return text.length > QUIT_TRAIL_TAIL_MAX_LENGTH ? `...${text.slice(-QUIT_TRAIL_TAIL_MAX_LENGTH)}` : text;
}

/**
 * Removes the trail, so a kept (persistent) profile does not carry an earlier
 * launch's lines into this one's exit report.
 *
 * @param userDataDirectory - The owned instance's user-data directory.
 */
export function removeQuitTrail(userDataDirectory: string): void {
  try {
    rmSync(getQuitTrailPath(userDataDirectory), { force: true });
  } catch {
    // A trail that cannot be removed is only a stale diagnostic.
  }
}
