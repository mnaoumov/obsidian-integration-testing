/**
 * @file
 *
 * Which of the WebView's windows is Obsidian itself.
 *
 * Since Obsidian Mobile 1.16.2 the phone app draws its two sidebars in WebView pages of their own, so an open
 * vault has three pages: `about:blank#sidebar-right:<id>`, `about:blank#sidebar-left:<id>` and the app at
 * `http://localhost/`. Switching to the `WEBVIEW_md.obsidian` context leaves ChromeDriver on whichever page it
 * lists first, which was a sidebar, and every harness script then ran in a page with no `app` and a `null`
 * `localStorage` (AGENTS.md L110).
 *
 * The page's URL cannot tell them apart from inside: `getUrl`, `location.href` and `document.URL` all answer
 * `http://localhost/` in a sidebar. `localStorage` can, since only the app's own page has one. The debugger's
 * target list does show the real URL, which is what {@link checkIsSidebarTargetUrl} reads.
 */

import { errorToString } from '../error-to-string.ts';

const SIDEBAR_URL_PREFIX = 'about:blank#sidebar-';

/**
 * The part of a WebdriverIO `Browser` the window selection uses.
 */
export interface WebViewWindowBrowser {
  /**
   * Runs a function in the current window.
   *
   * @param script - The self-contained function to run.
   * @returns What the function returned.
   */
  readonly execute: (script: () => unknown) => Promise<unknown>;

  /**
   * Lists the windows ChromeDriver can switch to.
   *
   * @returns The window handles, oldest first.
   */
  readonly getWindowHandles: () => Promise<string[]>;

  /**
   * Makes a window the current one.
   *
   * @param handle - The window handle.
   */
  readonly switchToWindow: (handle: string) => Promise<unknown>;
}

/**
 * The window {@link selectMainWebViewWindow} left ChromeDriver on.
 */
export interface WebViewWindowSelection {
  /**
   * The selected window's handle.
   */
  readonly handle: string;

  /**
   * How many windows ChromeDriver listed.
   */
  readonly windowCount: number;
}

/**
 * Reads, inside the WebView, whether the page has a `localStorage`.
 *
 * Must not reference any outer scope: it is serialized for `browser.execute`.
 *
 * @returns `true` in the app's own page, `false` in a sidebar page or one still loading.
 */
export function checkHasLocalStorage(): boolean {
  try {
    // A sidebar page answers `null`, which the DOM typings do not allow for, and an opaque origin throws.
    return Boolean(globalThis.localStorage);
  } catch {
    return false;
  }
}

/**
 * Reports whether a debugger target is one of the phone app's sidebar pages.
 *
 * @param url - The target's URL, as the debugger's `/json` list gives it.
 * @returns `true` for a sidebar page.
 */
export function checkIsSidebarTargetUrl(url: string | undefined): boolean {
  return url?.startsWith(SIDEBAR_URL_PREFIX) ?? false;
}

/**
 * Moves ChromeDriver to the window that shows Obsidian itself.
 *
 * The newest window is tried first, since after an activity relaunch the older ones may be pages on their way
 * out. A lone window is taken without asking it anything: there is nothing to tell it from, and it may still be
 * loading. A window that closes while it is being asked is passed over.
 *
 * @param browser - The Appium session, in the WebView context.
 * @returns The selected window.
 * @throws Error when ChromeDriver lists no window, or none of several is Obsidian's.
 */
export async function selectMainWebViewWindow(browser: WebViewWindowBrowser): Promise<WebViewWindowSelection> {
  const handles = await browser.getWindowHandles();
  const [soleHandle, ...otherHandles] = handles;

  if (soleHandle === undefined) {
    throw new Error('ChromeDriver lists no WebView window');
  }

  if (otherHandles.length === 0) {
    await browser.switchToWindow(soleHandle);
    return { handle: soleHandle, windowCount: 1 };
  }

  const refusals: string[] = [];
  for (const handle of [...handles].reverse()) {
    try {
      await browser.switchToWindow(handle);
      if (await browser.execute(checkHasLocalStorage) === true) {
        return { handle, windowCount: handles.length };
      }
      refusals.push(`${handle}: no localStorage`);
    } catch (error: unknown) {
      refusals.push(`${handle}: ${errorToString(error)}`);
    }
  }

  throw new Error(`none of the ${String(handles.length)} WebView windows is Obsidian's main page (${refusals.join('; ')})`);
}
