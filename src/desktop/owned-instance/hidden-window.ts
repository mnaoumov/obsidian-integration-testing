/**
 * @file
 *
 * Page expressions that keep the windows of a hidden harness-owned instance off
 * the screen and give the OS focus back.
 *
 * Three kinds of window need it, each at its own moment:
 *
 * 1. the window the instance launches with, moved once Electron's remote bridge
 *    answers ({@link buildMoveWindowOffscreenExpression});
 * 2. a second vault's window, moved between its creation and the moment Obsidian
 *    shows it ({@link buildHiddenVaultOpenExpression});
 * 3. a popout, moved the same way, by wrapping the page's `window.open`
 *    ({@link buildPopoutHidingExpression}).
 *
 * Obsidian creates every window hidden and shows it later, so the last two are
 * never seen on screen.
 *
 * On Windows a shown window also takes the OS focus, and moving it does not give
 * the focus back, so the user's typing would go to a window nobody can see.
 * `setFocusable(false)` hands the focus to the window that had it and keeps the
 * window from taking it again. On a visible window it is called only while Electron
 * reports the window focused: on one that already lost the focus it activates the
 * next window down, taking the focus from whatever the user is in. Other platforms
 * are left alone, since only Windows was measured (L15).
 *
 * The expressions resolve the remote bridge two ways, so both modern and old
 * Obsidian can be moved: modern injects `window.electron.remote`, and old versions
 * still expose the built-in `remote` module via `require('electron')` in the
 * node-integrated renderer (removed from Electron 14, but present on the shells old
 * Obsidian ships). They are written in ES5 style, since they must parse on the
 * oldest supported renderers (L26).
 */

const OFFSCREEN_MARGIN_IN_PIXELS = 200;

/**
 * The page function that resolves Electron's remote bridge, for any page expression that needs the main process.
 */
export const RESOLVE_REMOTE_FUNCTION = `
  function resolveRemote(targetWindow) {
    if (targetWindow.electron && targetWindow.electron.remote) { return targetWindow.electron.remote; }
    try {
      var legacyRemote = targetWindow.require('electron').remote;
      if (legacyRemote) { return legacyRemote; }
    } catch (electronError) { /* No built-in bridge. */ }
    try { return targetWindow.require('@electron/remote') || null; } catch (remoteError) { return null; }
  }`;

/**
 * The functions the expressions share.
 */
const SHARED_FUNCTIONS = `
  var isWindows = typeof process !== 'undefined' && process.platform === 'win32';${RESOLVE_REMOTE_FUNCTION}
  function getMaxRight(remote) {
    return Math.max.apply(null, remote.screen.getAllDisplays().map(function (display) { return display.bounds.x + display.bounds.width; }));
  }
  function moveOffscreen(remote, win) {
    win.setPosition(getMaxRight(remote) + ${String(OFFSCREEN_MARGIN_IN_PIXELS)}, 0);
  }
  function giveFocusBack(win) {
    if (isWindows && typeof win.isFocusable === 'function' && win.isFocusable() && win.isFocused()) {
      win.setFocusable(false);
    }
  }`;

/**
 * Builds the expression that sends `vault-open` and, before Obsidian shows the
 * window it creates, moves that window off-screen and keeps it from taking the OS
 * focus. A window that cannot be moved never fails the open: it is only visible.
 *
 * @param ipcExpression - The expression that sends `vault-open`; it may yield a promise.
 * @returns The expression; it yields a promise of `hidden`, `no-bridge` or
 *   `no-new-window`, or of the error that stopped the move.
 */
export function buildHiddenVaultOpenExpression(ipcExpression: string): string {
  return `(function () {${SHARED_FUNCTIONS}
    function listWindows(remote) {
      try { return remote.BrowserWindow.getAllWindows(); } catch (listError) { return []; }
    }
    var remote = resolveRemote(window);
    var knownIds = remote ? listWindows(remote).map(function (win) { return win.id; }) : [];
    return Promise.resolve(${ipcExpression}).then(function () {
      if (!remote) { return 'no-bridge'; }
      try {
        var newWindows = listWindows(remote).filter(function (win) { return knownIds.indexOf(win.id) === -1; });
        newWindows.forEach(function (win) {
          moveOffscreen(remote, win);
          if (isWindows && typeof win.setFocusable === 'function' && !win.isVisible()) {
            win.setFocusable(false);
          }
        });
        return newWindows.length > 0 ? 'hidden' : 'no-new-window';
      } catch (moveError) {
        return String(moveError);
      }
    });
  })()`;
}

/**
 * Builds the expression that moves the page's own window just beyond the right edge
 * of all displays and gives the OS focus back.
 *
 * It returns `moved` on the first success, which matters on Electron 10-era builds:
 * polling on without a resolvable bridge hammers the renderer with CDP round-trips
 * during boot and intermittently prevents the workspace from initializing.
 *
 * @param shouldSkipWhenOffscreen - Whether to leave a window already off-screen
 *   where it is, answering `already-offscreen`.
 * @returns The expression; it evaluates to `moved`, `already-offscreen`,
 *   `not-ready` or `no-bridge`.
 */
export function buildMoveWindowOffscreenExpression(shouldSkipWhenOffscreen: boolean): string {
  return `(function () {${SHARED_FUNCTIONS}
    var remote = resolveRemote(window);
    if (!remote || typeof remote.getCurrentWindow !== 'function') {
      return (typeof window.app === 'undefined') ? 'not-ready' : 'no-bridge';
    }
    var win = remote.getCurrentWindow();
    if (${String(shouldSkipWhenOffscreen)} && win.getPosition()[0] >= getMaxRight(remote)) {
      giveFocusBack(win);
      return 'already-offscreen';
    }
    moveOffscreen(remote, win);
    giveFocusBack(win);
    return 'moved';
  })()`;
}

/**
 * Builds the expression that wraps the page's `window.open`, so every popout opened
 * from it is moved off-screen before Obsidian shows it.
 *
 * The popout still takes the focus when it is shown, and gives it back at once.
 * Making it not focusable before it is shown would keep its page from ever getting a
 * `focus` event, which is what Obsidian moves `activeWindow` on. The hand-back
 * waits for a timer, so Obsidian's own `focus` listeners run first.
 *
 * Idempotent per page, and safe before the page has loaded: a page that wraps
 * `window.open` itself later wraps this wrapper.
 *
 * @returns The expression; it evaluates to `installed`, `already-installed` or `not-top`.
 */
export function buildPopoutHidingExpression(): string {
  return `(function () {
    if (window.top !== window) { return 'not-top'; }
    var namespace = window.__obsidianIntegrationTesting;
    if (!namespace) { namespace = {}; window.__obsidianIntegrationTesting = namespace; }
    if (!namespace.state) { namespace.state = {}; }
    if (namespace.state.isPopoutHidingInstalled) { return 'already-installed'; }
    namespace.state.isPopoutHidingInstalled = true;${SHARED_FUNCTIONS}
    var originalOpen = window.open;
    window.open = function () {
      var popout = originalOpen.apply(this, arguments);
      try {
        var remote = popout && resolveRemote(popout);
        if (remote) {
          var win = remote.getCurrentWindow();
          moveOffscreen(remote, win);
          popout.addEventListener('focus', function () {
            window.setTimeout(function () {
              try { giveFocusBack(win); } catch (focusError) { /* The popout has closed. */ }
            }, 0);
          });
        }
      } catch (popoutError) {
        console.warn('Could not hide the popout window of a hidden test instance', popoutError);
      }
      return popout;
    };
    return 'installed';
  })()`;
}
