/**
 * @file
 *
 * Holds the page still for one capture taken from outside the page.
 *
 * A device capture (`captureDeviceScreenshot`) reads the framebuffer over
 * `adb`, so it cannot hide a caret or stop a transition itself; but the page it
 * photographs blinks and animates like any other. Measured in the plugins'
 * Android capture suites (2026-12-09): a focused field's caret (2x38 pixels)
 * and a one-level transition tail across the header changed between runs of an
 * unchanged tree, until each suite injected the same freeze by hand. This is
 * that freeze, owned by the harness: {@link hideCaret} for the focused field's
 * caret, and {@link freezeAnimations} for transitions and animations, undone
 * together by one `restore()`.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian) covered by integration tests, not unit tests. */

import type { ObsidianTransport } from '../transport/transport.ts';
import type { HiddenCaret } from './hide-caret.ts';

import { normalizeOptionalProperties } from '../normalize-optional-properties.ts';
import { freezeAnimations } from './freeze-animations.ts';
import { hideCaret } from './hide-caret.ts';

/**
 * Options for {@link freezePageForCapture}.
 */
export interface FreezePageForCaptureOptions {
  /**
   * Override the transport. When omitted, the transport the current test
   * context is driving is used.
   */
  readonly transport?: ObsidianTransport;

  /**
   * The vault whose Obsidian window to freeze. When omitted, the current test
   * context's vault is used.
   */
  readonly vaultPath?: string;
}

/**
 * What {@link freezePageForCapture} returns.
 */
export interface FrozenPage {
  /**
   * How many running finite animations and transitions were jumped to their
   * end.
   */
  readonly finishedAnimationCount: number;

  /**
   * Whether a focused element's caret was hidden.
   */
  readonly isCaretHidden: boolean;

  /**
   * How many endless animations were paused.
   */
  readonly pausedAnimationCount: number;

  /**
   * Puts the caret back and releases the animations.
   *
   * @returns A {@link Promise} that resolves once the page is released.
   */
  readonly restore: () => Promise<void>;
}

/**
 * Hides the focused element's caret and freezes the animations and transitions
 * of the vault's window.
 *
 * @param options - Transport and vault overrides.
 * @returns A {@link Promise} that resolves to the {@link FrozenPage}.
 */
export async function freezePageForCapture(options?: FreezePageForCaptureOptions): Promise<FrozenPage> {
  const overrides = normalizeOptionalProperties<FreezePageForCaptureOptions>({
    transport: options?.transport,
    vaultPath: options?.vaultPath
  });
  const hiddenCaret: HiddenCaret = await hideCaret(overrides);
  try {
    const frozenAnimations = await freezeAnimations(overrides);
    return {
      finishedAnimationCount: frozenAnimations.finishedCount,
      isCaretHidden: hiddenCaret.isHidden,
      pausedAnimationCount: frozenAnimations.pausedCount,
      async restore(): Promise<void> {
        try {
          await frozenAnimations.restore();
        } finally {
          await hiddenCaret.restore();
        }
      }
    };
  } catch (error) {
    await hiddenCaret.restore();
    throw error;
  }
}

/* v8 ignore stop */
