/**
 * @file
 *
 * Page expression that makes a harness-owned instance give up Obsidian's per-user
 * CLI pipe (L59).
 *
 * Obsidian's main process serves its command-line interface on one pipe per user
 * (`\\.\pipe\obsidian-cli-<user>` on Windows, `.obsidian-cli.sock` elsewhere),
 * whatever user-data dir it runs with. An owned instance takes the pipe whenever it
 * is free. It would then answer the developer's own CLI calls, and a developer's
 * Obsidian that starts later would have no CLI until its next restart.
 *
 * Nothing in the launch can prevent that: the name depends on the user alone, and
 * the shell's Electron fuses turn off `NODE_OPTIONS` and `--inspect`. So the server
 * is closed in the main process as soon as the remote bridge answers. Obsidian
 * closes the same server itself when it quits, and uses the object for nothing else.
 *
 * The server is found among the main process's active handles by its address.
 * `listening` is checked too, because a server keeps its `address()` after it lost
 * the pipe to another process or was closed.
 *
 * Written in ES5 style, since it must parse on the oldest supported renderers (L26).
 */

import { RESOLVE_REMOTE_FUNCTION } from './hidden-window.ts';

/**
 * Builds the expression that closes the main process's CLI server.
 *
 * @returns The expression; it evaluates to `released` (the instance held the pipe
 *   and no longer does), `not-held` (it has no CLI server listening), `no-bridge`
 *   (the page has loaded and cannot reach the main process) or `not-ready` (the
 *   page has not loaded yet, so it is worth asking again).
 */
export function buildReleaseCliPipeExpression(): string {
  return String.raw`(function () {${RESOLVE_REMOTE_FUNCTION}
    var CLI_ADDRESS = /[\\/]\.?obsidian-cli(-[^\\/]*|\.sock)$/;
    var remote = resolveRemote(window);
    if (!remote || !remote.process || typeof remote.process._getActiveHandles !== 'function') {
      return (typeof window.app === 'undefined') ? 'not-ready' : 'no-bridge';
    }
    var result = 'not-held';
    var handles = remote.process._getActiveHandles();
    for (var i = 0; i < handles.length; i++) {
      var handle = handles[i];
      if (!handle || handle.listening !== true || typeof handle.address !== 'function') { continue; }
      var address = handle.address();
      if (typeof address === 'string' && CLI_ADDRESS.test(address)) {
        handle.close();
        result = 'released';
      }
    }
    return result;
  })()`;
}
