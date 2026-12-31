/**
 * @file
 *
 * Tells the page of an Obsidian popout from the page of a vault's own window.
 *
 * Obsidian sets `app` on a popout's window too, so a popout answers every question about the vault as its main window
 * does, and the debugger's target list can give the popout first. The page's address is what differs: Obsidian opens a
 * popout as `about:blank` and writes into it, while a vault's window, the vault chooser and the help load a page of their
 * own (AGENTS.md L28).
 */

const POPOUT_URL_REG_EXP = /^about:blank(?:#|$)/;

/**
 * Reports whether a debugger target is an Obsidian popout, or a page that has not loaded anything yet.
 *
 * @param url - The target's URL, as the debugger's `/json` list gives it.
 * @returns `true` for a page that cannot be a vault's own window.
 */
export function checkIsPopoutTargetUrl(url: string): boolean {
  return POPOUT_URL_REG_EXP.test(url);
}
