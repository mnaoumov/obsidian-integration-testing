/**
 * @file
 *
 * The page expression that keeps the windows of a hidden harness-owned instance off
 * the screen and gives the OS focus back.
 *
 * The work is done in Obsidian's **main process**, reached over Electron's remote
 * bridge. A page can only deal with the windows it knows of once it runs the
 * harness's code, and that is too late for some of them: Obsidian reopens the popouts
 * of a saved layout while the vault's page loads. The main process sees every window
 * at the moment it is created, whoever opens it.
 *
 * Obsidian creates every window hidden and shows it later, so a window moved before
 * that is never seen on screen. What was open before the harness got in is moved
 * when it does.
 *
 * On Windows a shown window also takes the OS focus, and moving it does not give
 * the focus back, so the user's typing would go to a window nobody can see.
 * `setFocusable(false)` hands the focus to the window that had it and keeps the
 * window from taking it again. On a visible window it is called only while Electron
 * reports the window focused: on one that already lost the focus it activates the
 * next window down, taking the focus from whatever the user is in. Other platforms
 * are left alone, since only Windows was measured (L15).
 *
 * The expression resolves the remote bridge two ways, so both modern and old
 * Obsidian can be reached: modern injects `window.electron.remote`, and old versions
 * still expose the built-in `remote` module via `require('electron')` in the
 * node-integrated renderer (removed from Electron 14, but present on the shells old
 * Obsidian ships). It is written in ES5 style, since it must parse on the oldest
 * supported renderers (L26).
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
 * What runs in a popout's page once its window took the OS focus: a promise that settles after the page has handled its
 * `focus` event, which is what moves Obsidian's `activeWindow`. The timer lets Obsidian's own listeners run first.
 */
const WAIT_FOR_PAGE_FOCUS_EXPRESSION = `new Promise(function (resolve) {
  function settle() { setTimeout(function () { resolve(true); }, 0); }
  if (document.hasFocus()) { settle(); } else { window.addEventListener('focus', settle, { once: true }); }
})`;

/**
 * The function that runs in the main process. It installs the hiding of every later window once per process, and moves
 * the windows already open when it installs it or when asked to.
 *
 * A window counts as Obsidian's when its page may use the `<webview>` tag, as every vault window and popout may, or when it
 * shows the vault chooser or the help. A window a plugin or a test makes with a `BrowserWindow` of its own is left alone,
 * since its position and focus may be the test's subject.
 */
const HIDE_WINDOWS_FUNCTION = String.raw`function (ownWindowId, shouldCheckOpenWindows) {
  var electron = process.mainModule.require('electron');
  var isWindows = process.platform === 'win32';
  var namespace = global.__obsidianIntegrationTesting;
  if (!namespace) { namespace = {}; global.__obsidianIntegrationTesting = namespace; }

  function warn(error) { console.warn('Could not hide a new window of a hidden test instance', error); }
  function getMaxRight() {
    return Math.max.apply(null, electron.screen.getAllDisplays().map(function (display) { return display.bounds.x + display.bounds.width; }));
  }
  function checkIsOffscreen(win) { return win.getPosition()[0] >= getMaxRight(); }
  function moveOffscreen(win) { win.setPosition(getMaxRight() + ${String(OFFSCREEN_MARGIN_IN_PIXELS)}, 0); }
  function checkIsVaultWindowOrPopout(win) {
    var preferences = win.webContents.getLastWebPreferences();
    return Boolean(preferences && preferences.webviewTag);
  }
  /* The vault chooser and the help are known by their address only, so not before their page has loaded. */
  function checkIsObsidianWindow(win) {
    return checkIsVaultWindowOrPopout(win) || /\/(?:starter|help)\.html(?:[?#]|$)/.test(win.webContents.getURL());
  }
  /* Only for a window whose page has loaded: at its creation a window has no address yet. */
  function checkIsPopout(win) { return win.webContents.getURL() === 'about:blank'; }
  /* The Electron 8 of Obsidian 0.6.4 cannot say it. Such a window is left as it is. */
  function checkIsFocusable(win) { return typeof win.isFocusable === 'function' && win.isFocusable(); }
  function giveFocusBack(win) {
    if (isWindows && !win.isDestroyed() && checkIsFocusable(win) && win.isFocused()) { win.setFocusable(false); }
  }
  function giveFocusBackAfterPage(win) {
    win.webContents.executeJavaScript(${JSON.stringify(WAIT_FOR_PAGE_FOCUS_EXPRESSION)}).then(function () { giveFocusBack(win); }).catch(function () { /* The window has closed. */ });
  }
  function watchFocus(win) {
    if (isWindows) { win.on('focus', function () { giveFocusBackAfterPage(win); }); }
  }
  /* The windows created since the hiding was installed that Obsidian has neither maximized nor shown yet. */
  var pendingWindows = new WeakSet();
  /*
   * Electron applies the position a window was created with, such as the saved one of a vault, only after it reported the
   * window as created. Obsidian may maximize and show it right after that, so this runs just before the first of the two.
   */
  function hidePendingWindow(win) {
    if (!pendingWindows.delete(win)) { return; }
    try {
      if (!checkIsObsidianWindow(win)) { return; }
      moveOffscreen(win);
      if (isWindows) { win.setFocusable(false); }
    } catch (error) {
      warn(error);
    }
  }
  function hideBeforeFirstShow(win) {
    var show = win.show;
    win.show = function () {
      win.show = show;
      hidePendingWindow(win);
      show.call(win);
    };
  }
  /*
   * Windows maximizes a window on a display, so one that is off-screen would come back. It gets the size of a maximized
   * window where it is instead, and it reports itself as maximized.
   */
  function maximizeOffscreen(win) {
    var maximize = win.maximize;
    var unmaximize = win.unmaximize;
    var isMaximized = win.isMaximized;
    var normalSize = null;
    function restoreNormalSize() {
      var size = normalSize;
      normalSize = null;
      win.setSize(size[0], size[1]);
    }
    win.isMaximized = function () { return normalSize !== null || isMaximized.call(win); };
    win.maximize = function () {
      hidePendingWindow(win);
      if (!checkIsOffscreen(win)) {
        if (normalSize !== null) { restoreNormalSize(); }
        maximize.call(win);
        return;
      }
      if (normalSize !== null) { return; }
      var maximizedSize = electron.screen.getPrimaryDisplay().workAreaSize;
      normalSize = win.getSize();
      win.setSize(maximizedSize.width, maximizedSize.height);
      win.emit('maximize', {});
    };
    win.unmaximize = function () {
      if (normalSize === null) { unmaximize.call(win); return; }
      restoreNormalSize();
      win.emit('unmaximize', {});
    };
  }
  function onPopoutCreated(popout) {
    try {
      /* By now Electron has applied the position the page asked for. */
      pendingWindows.delete(popout);
      moveOffscreen(popout);
      /* A window that is not focusable when it is shown never gives its page a focus event. */
      if (isWindows) { popout.setFocusable(true); }
      watchFocus(popout);
    } catch (error) {
      warn(error);
    }
  }
  function watchWindow(win) {
    maximizeOffscreen(win);
    win.webContents.on('did-create-window', onPopoutCreated);
  }
  function hideOpenWindow(win) {
    var wasOffscreen = checkIsOffscreen(win);
    if (!wasOffscreen) {
      var wasMaximized = win.isMaximized();
      if (wasMaximized) { win.unmaximize(); }
      moveOffscreen(win);
      if (wasMaximized) { win.maximize(); }
    }
    if (checkIsPopout(win)) {
      if (win.isFocused()) { giveFocusBackAfterPage(win); }
    } else if (win.isVisible()) {
      giveFocusBack(win);
    } else if (isWindows) {
      win.setFocusable(false);
    }
    return !wasOffscreen;
  }
  function onWindowCreated(event, win) {
    try {
      pendingWindows.add(win);
      hideBeforeFirstShow(win);
      if (!checkIsVaultWindowOrPopout(win)) { return; }
      moveOffscreen(win);
      if (isWindows) { win.setFocusable(false); }
      watchWindow(win);
    } catch (error) {
      warn(error);
    }
  }

  var isInstalled = Boolean(namespace.isWindowHidingInstalled);
  if (isInstalled && !shouldCheckOpenWindows) { return 'already-installed'; }
  var openWindows = electron.BrowserWindow.getAllWindows().filter(function (win) { return win.id === ownWindowId || checkIsObsidianWindow(win); });
  if (!isInstalled) {
    namespace.isWindowHidingInstalled = true;
    electron.app.on('browser-window-created', onWindowCreated);
    openWindows.forEach(function (win) {
      watchWindow(win);
      /* One that is open but has not the focus may get it later, for example when the popout above it closes. */
      watchFocus(win);
    });
  }
  return openWindows.map(hideOpenWindow).some(Boolean) ? 'moved' : 'already-offscreen';
}`;

/**
 * Builds the expression that hides the windows of the page's instance: every window Obsidian creates from now on, once per
 * main process, and the ones already open.
 *
 * It answers on the first success, which matters on Electron 10-era builds: polling on without a resolvable bridge
 * hammers the renderer with CDP round-trips during boot and intermittently prevents the workspace from initializing.
 *
 * @param shouldCheckOpenWindows - Whether to look at the open windows again when an earlier call already hid the
 *   instance.
 * @returns The expression; it evaluates to `moved` (at least one open window was on-screen), `already-offscreen`,
 *   `already-installed` (nothing was looked at), `not-ready` (the page has not loaded yet) or `no-bridge`.
 */
export function buildHideWindowsExpression(shouldCheckOpenWindows: boolean): string {
  return `(function () {${RESOLVE_REMOTE_FUNCTION}
    var remote = resolveRemote(window);
    if (!remote || typeof remote.require !== 'function') {
      return (typeof window.app === 'undefined') ? 'not-ready' : 'no-bridge';
    }
    var callInMainProcess = ${JSON.stringify(`(${HIDE_WINDOWS_FUNCTION})`)} + '(' + remote.getCurrentWindow().id + ', ${String(shouldCheckOpenWindows)})';
    return remote.require('vm').runInThisContext(callInMainProcess);
  })()`;
}
