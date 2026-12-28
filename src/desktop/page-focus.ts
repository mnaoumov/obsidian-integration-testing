/**
 * @file
 *
 * Runs a test's work with the hidden window's focus emulation off.
 *
 * On Windows the harness gives the OS focus of a hidden instance back to the user and asks CDP to emulate the page's
 * focus instead, so `document.hasFocus()` is always `true` and `document.hidden` always `false`, even for a window a
 * test hides. A test whose subject is the real window state reaches it through {@link withoutFocusEmulation}.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian) covered by integration tests, not unit tests. */

import process from 'node:process';

import type { ObsidianTransport } from '../transport/transport.ts';

import {
  getTransportOptions,
  getVaultPath
} from '../transport/context-provider.ts';
import { getOrCreateTransport } from '../transport/transport-factory.ts';

/**
 * Parameters for {@link withoutFocusEmulation}.
 *
 * @typeParam Result - What the wrapped work returns.
 */
export interface WithoutFocusEmulationParams<Result> {
  /**
   * The work to run while the page reports its window's real state, on the Node side.
   *
   * @returns The callback's result.
   */
  readonly callback: (this: void) => Promise<Result>;

  /**
   * Override the transport. When omitted, the transport the current test context is driving is used.
   */
  readonly transport?: ObsidianTransport;

  /**
   * The vault whose window to change. When omitted, the current test context's vault is used.
   */
  readonly vaultPath?: string;
}

/**
 * Runs a callback while the page reports the real state of its window, and puts the focus emulation back afterwards,
 * whether the callback returned or threw.
 *
 * Only a hidden harness-owned instance on Windows emulates the focus. Everywhere else (Android, macOS, Linux, a
 * visible window, an Obsidian the harness attached to) the page is real already, and this only runs the callback.
 *
 * Inside the callback the window has no OS focus of its own, so do not rely on `document.hasFocus()` being `true`.
 *
 * ```ts
 * await withoutFocusEmulation({
 *   async callback() {
 *     await evalInObsidian({ ... }); // `BrowserWindow.hide()` makes `document.hidden` true in here
 *   }
 * });
 * ```
 *
 * @typeParam Result - What the wrapped work returns.
 * @param params - The work, and the transport and vault overrides.
 * @returns The callback's result.
 * @throws Error if CDP refuses to change the emulation.
 */
export async function withoutFocusEmulation<Result>(params: WithoutFocusEmulationParams<Result>): Promise<Result> {
  const cwd = params.vaultPath ?? getVaultPath() ?? process.cwd();
  const transport = params.transport ?? await getOrCreateTransport(getTransportOptions());
  const wasOn = await transport.setPageFocusEmulation?.({ cwd, isOn: false }) ?? false;
  try {
    return await params.callback();
  } finally {
    // A nested call finds the emulation off already and leaves it to the outer one.
    if (wasOn) {
      await transport.setPageFocusEmulation?.({ cwd, isOn: true });
    }
  }
}

/* v8 ignore stop */
