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
 * that freeze, owned by the harness: what `hideCaret` does to the focused
 * field's caret and what `freezeAnimations` does to transitions and
 * animations, undone together by one `restore()`.
 *
 * **One evaluation to freeze and one to restore**, rather than calling those
 * two helpers in turn. On Android every evaluation is a WebDriver Execute
 * Script, measured at about 2.8 s each on a loaded host (2026-12-09), and a
 * capture suite takes this freeze around every frame: four evaluations a frame
 * ran a ten-frame suite past its timeout, where two fit. The closure therefore
 * repeats their logic rather than calling them, since a serialized closure
 * cannot reach module scope. Keep the three in step.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian) covered by integration tests, not unit tests. */

import type { EvalInObsidianParams } from '../eval/eval-in-obsidian.ts';
import type { PageStateHolder } from '../namespace/page-state.ts';
import type { ObsidianTransport } from '../transport/transport.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { normalizeOptionalProperties } from '../normalize-optional-properties.ts';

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

interface FrozenPageCounts {
  readonly finishedAnimationCount: number;
  readonly isCaretHidden: boolean;
  readonly pausedAnimationCount: number;
}

interface FrozenPageRecord {
  readonly caretEl: HTMLElement | null;
  readonly paused: Animation[];
  readonly previousCaretColor: string;
  readonly sheet: CSSStyleSheet;
}

// Page state in the harness namespace rather than a closure variable: the
// freeze and the release are two separate evaluations, and the sheet, the
// element and the animations are not serializable. Kept local rather than
// declared globally, like every other holder of the harness namespace, so it
// never leaks into consumer types.
interface FrozenPageState {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Freezing and releasing replaces and clears this state.
  frozenPage?: FrozenPageRecord | undefined;
}

/**
 * Hides the focused element's caret and freezes the animations and transitions
 * of the vault's window.
 *
 * A second freeze before a release first releases the first one, so freezes
 * never stack.
 *
 * @param options - Transport and vault overrides.
 * @returns A {@link Promise} that resolves to the {@link FrozenPage}.
 */
export async function freezePageForCapture(options?: FreezePageForCaptureOptions): Promise<FrozenPage> {
  const { transport, vaultPath } = options ?? {};

  const counts = await evalInObsidian(normalizeOptionalProperties<EvalInObsidianParams<Record<string, never>, FrozenPageCounts>>({
    async callback(): Promise<FrozenPageCounts> {
      // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the frozen-page record is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
      const holder = globalThis as unknown as PageStateHolder<FrozenPageState>;
      const existing = holder.__obsidianIntegrationTesting.state.frozenPage;
      if (existing) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== existing.sheet);
        for (const animation of existing.paused) {
          animation.play();
        }
        existing.caretEl?.setCssStyles({ caretColor: existing.previousCaretColor });
      }

      let activeEl = document.activeElement;
      while (activeEl?.shadowRoot?.activeElement) {
        activeEl = activeEl.shadowRoot.activeElement;
      }
      const caretEl = activeEl?.instanceOf(HTMLElement) && activeEl !== document.body ? activeEl : null;
      const previousCaretColor = caretEl?.style.caretColor ?? '';
      caretEl?.setCssStyles({ caretColor: 'transparent' });

      const sheet = new CSSStyleSheet();
      sheet.replaceSync('*, *::before, *::after { transition: none !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      const paused: Animation[] = [];
      holder.__obsidianIntegrationTesting.state.frozenPage = { caretEl, paused, previousCaretColor, sheet };

      let finishedAnimationCount = 0;
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().endTime === Infinity) {
          if (animation.playState === 'running') {
            animation.pause();
            paused.push(animation);
          }
          continue;
        }

        if (animation.playState === 'finished') {
          continue;
        }

        try {
          animation.finish();
          finishedAnimationCount++;
        } catch {
          // An animation with a playback rate of 0 has no end to jump to; it is
          // already standing still.
        }
      }

      await new Promise<void>((resolve) => {
        let isDone = false;
        function settle(): void {
          if (isDone) {
            return;
          }

          isDone = true;
          resolve();
        }
        // A window that draws no frames (an off-screen or occluded one) still
        // runs timers, so a timer is the fallback for the two frames.
        const FRAME_FALLBACK_IN_MILLISECONDS = 100;
        requestAnimationFrame(() => requestAnimationFrame(settle));
        globalThis.setTimeout(settle, FRAME_FALLBACK_IN_MILLISECONDS);
      });

      return { finishedAnimationCount, isCaretHidden: caretEl !== null, pausedAnimationCount: paused.length };
    },
    transport,
    vaultPath
  }));

  return {
    ...counts,
    async restore(): Promise<void> {
      await evalInObsidian(normalizeOptionalProperties<EvalInObsidianParams<Record<string, never>, void>>({
        callback(): void {
          // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the frozen-page record is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
          const holder = globalThis as unknown as PageStateHolder<FrozenPageState>;
          const record = holder.__obsidianIntegrationTesting.state.frozenPage;
          if (!record) {
            return;
          }

          document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== record.sheet);
          for (const animation of record.paused) {
            animation.play();
          }
          record.caretEl?.setCssStyles({ caretColor: record.previousCaretColor });
          holder.__obsidianIntegrationTesting.state.frozenPage = undefined;
        },
        transport,
        vaultPath
      }));
    }
  };
}

/* v8 ignore stop */
