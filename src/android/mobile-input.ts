/**
 * @file
 *
 * Translates a mobile trusted-input request into the ordered Chrome DevTools Protocol `Input.*` commands
 * that realize it (see **L39**).
 *
 * Pure and synchronous by design: the WebView connection ({@link WebViewCdpConnection}) sends whatever this
 * returns, so every decision that is worth a test — the touch pair a tap expands into, the dwell a
 * long-press adds, the single text-carrying `keyDown` a key press is sent as (one dispatch, not two), the
 * modifier bitmask — lives here rather than inside the transport's I/O path.
 *
 * The request travels renderer → host as JSON (the renderer computes the coordinates, because only it can
 * see the DOM), so both the request and the command shapes are deliberately plain data.
 */

/**
 * The name of the `Runtime.addBinding` function the host exposes on the page so the renderer can hand it an
 * input request mid-closure.
 *
 * It is passed *into* the serialized bootstrap closure as data rather than referenced from it, because that
 * closure may not read outer scope (**L15**) — so this stays the single definition.
 */
export const MOBILE_INPUT_BINDING_NAME = '__obsidianIntegrationTestingInput';

/**
 * How long the renderer waits for the host to service one input request before giving up.
 *
 * Generous relative to the work (a tap is two CDP commands; a long-press adds a 1500ms dwell): the point is
 * to fail with a legible error rather than hang the closure until the whole run times out. Passed into the
 * bootstrap closure as data, for the same reason as {@link MOBILE_INPUT_BINDING_NAME}.
 */
export const MOBILE_INPUT_TIMEOUT_IN_MILLISECONDS = 15_000;

/**
 * A single Chrome DevTools Protocol command.
 *
 * It once also carried a `delayBeforeInMilliseconds`, so the host would sleep between the two halves of a
 * long-press. That dwell is gone: the gesture is now one `Input.synthesizeTapGesture` that holds itself
 * for its own `duration`, so no command in any sequence needs to be spaced from the one before it, and a
 * knob nothing sets is worse than no knob.
 */
export interface CdpInputCommand {
  /**
   * The CDP method name, e.g. `Input.dispatchTouchEvent`.
   */
  readonly method: string;

  /**
   * The CDP method parameters.
   */
  readonly params: Record<string, unknown>;
}

/**
 * Commits the open IME composition with the given text. With no composition open it inserts the text.
 */
export interface MobileCommitCompositionInputRequest {
  /**
   * Discriminant.
   */
  readonly kind: 'commitComposition';

  /**
   * The text the composition is committed as.
   */
  readonly text: string;
}

/**
 * What the renderer hands to the host binding: one request, plus the id to answer it on.
 *
 * The renderer builds this literal inside the serialized bootstrap closure, which cannot import (**L15**),
 * so the shape is declared here and mirrored there. They are one wire format; change them together.
 */
export interface MobileInputEnvelope {
  /**
   * The request id the renderer is waiting on.
   */
  readonly id: string;

  /**
   * What to inject.
   */
  readonly request: MobileInputRequest;
}

/**
 * Anything the renderer can ask the host to inject.
 */
export type MobileInputRequest = MobileCommitCompositionInputRequest | MobileKeyInputRequest | MobilePointerInputRequest | MobileSetCompositionInputRequest;

/**
 * A trusted key press to inject on mobile.
 */
export interface MobileKeyInputRequest {
  /**
   * The key to press, in the same spelling the desktop twin takes: either a named key
   * (`Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, an arrow) or a single printable character.
   */
  readonly key: string;

  /**
   * Discriminant.
   */
  readonly kind: 'key';

  /**
   * Modifiers already resolved to their platform-independent lowercase names by the renderer's
   * `toElectronModifiers` — the one mapping a key press and a click share, so `'Mod'` cannot mean two
   * different things (**L17**).
   */
  readonly modifiers: readonly string[];
}

/**
 * A trusted pointer gesture to inject on mobile, in CSS pixels within the WebView's own viewport.
 *
 * No device-pixel conversion is involved: CDP takes page coordinates, so `devicePixelRatio` and the
 * WebView's offset under the status bar never enter the picture (they would for native injection).
 */
export interface MobilePointerInputRequest {
  /**
   * How long a `longPress` holds the touch down, in milliseconds. Omitted, it is the default 1500ms hold, which is
   * also the floor: a shorter hold is raised to it. Ignored for a `tap`. Mobile `clickElement` passes a longer
   * hold when it presses again after Android took the first press for a tap.
   */
  readonly holdInMilliseconds?: number;

  /**
   * `tap` is the touch analog of a left click; `longPress` is the mobile context-menu gesture, i.e. what a
   * desktop right click means here.
   */
  readonly kind: 'longPress' | 'tap';

  /**
   * See {@link MobileKeyInputRequest.modifiers}.
   */
  readonly modifiers: readonly string[];

  /**
   * The viewport x coordinate, in CSS pixels.
   */
  readonly x: number;

  /**
   * The viewport y coordinate, in CSS pixels.
   */
  readonly y: number;
}

/**
 * Opens an IME composition, or replaces the text of the open one.
 */
export interface MobileSetCompositionInputRequest {
  /**
   * Discriminant.
   */
  readonly kind: 'setComposition';

  /**
   * Where the selection ends inside {@link text}, in UTF-16 code units.
   */
  readonly selectionEnd: number;

  /**
   * Where the selection starts inside {@link text}, in UTF-16 code units.
   */
  readonly selectionStart: number;

  /**
   * The composition's text.
   */
  readonly text: string;
}

/**
 * The CDP `RemoteObject` an evaluate returns, reduced to the one field this module reads.
 */
interface EvaluateRemoteObject {
  readonly value?: unknown;
}

/**
 * The part of a CDP `Runtime.evaluate` reply this module reads.
 *
 * Declared rather than imported: the harness talks to the WebView debugger over a raw socket, so there
 * is no generated protocol type to reach for, and only the returned value matters here.
 */
interface EvaluateResult {
  readonly result?: EvaluateRemoteObject;
}

/**
 * How long a long-press holds the touch down before releasing it.
 *
 * It has to clear **Android's** long-press threshold (400-500ms): the gesture is recognized by the
 * platform, and the `contextmenu` Obsidian's menus hang off is what the recognizer emits.
 *
 * **The margin over that threshold is what decides reliability, and 600ms left too little.** Chromium's
 * synthetic tap stamps its release `duration` after the press in frame time, while the recognizer's
 * long-press timer starts only when the press is HANDLED on the browser's UI thread. A UI thread running
 * late by more than the margin gets the release before the timer fires, and the gesture is a tap: the
 * element is clicked and no `contextmenu` is sent. Measured on the `obsidian_test` emulator (2026-10-21)
 * with the host CPU saturated and 32 busy loops in the guest, presses came through as plain `click`s, and
 * at 600ms the guest was too slow even to finish a round of eight inside the 30s eval cap. Unloaded, all
 * 64 presses at 600ms and 1500ms produced `contextmenu`. 1500ms gives about a second of margin for the
 * price of 900ms per press; it is still not a guarantee (one of 16 loaded presses at 1500ms was a tap),
 * which is why mobile `clickElement` checks for the `contextmenu` and throws when none came.
 *
 * This corrects the former reading — that Obsidian Mobile implements long-press itself, on a JavaScript
 * `touchstart` timer, so the dwell only had to clear *its* threshold. Measured against a real
 * `.nav-file-title`, a 600ms dwell between two dispatched touches opened the note instead of its menu;
 * see {@link toPointerCommands} for why the dwell alone was never going to be enough.
 */
const LONG_PRESS_DWELL_IN_MILLISECONDS = 1500;

/**
 * Resolves the hold a long press asks for. A hold that is missing, not finite, or not past Android's
 * recognition threshold falls back to the default, because a shorter one can only ever be a tap.
 *
 * @param holdInMilliseconds - The hold the renderer asked for.
 * @returns The hold to send.
 */
function resolveLongPressHold(holdInMilliseconds: number | undefined): number {
  return holdInMilliseconds === undefined || !Number.isFinite(holdInMilliseconds) || holdInMilliseconds < LONG_PRESS_DWELL_IN_MILLISECONDS ? LONG_PRESS_DWELL_IN_MILLISECONDS : Math.round(holdInMilliseconds);
}

const NO_MODIFIERS = 0;
const MODIFIER_BIT_ALT = 1;
const MODIFIER_BIT_CONTROL = 2;
const MODIFIER_BIT_META = 4;
const MODIFIER_BIT_SHIFT = 8;

/**
 * CDP's modifier bitmask, which is not the same spelling as Electron's string list.
 *
 * @see {@link https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchKeyEvent}
 */
const CDP_MODIFIER_BIT_BY_NAME = new Map<string, number>([
  ['alt', MODIFIER_BIT_ALT],
  ['control', MODIFIER_BIT_CONTROL],
  ['meta', MODIFIER_BIT_META],
  ['shift', MODIFIER_BIT_SHIFT]
]);

const KEY_CODE_BACKSPACE = 8;
const KEY_CODE_TAB = 9;
const KEY_CODE_ENTER = 13;
const KEY_CODE_ESCAPE = 27;
const KEY_CODE_ARROW_LEFT = 37;
const KEY_CODE_ARROW_UP = 38;
const KEY_CODE_ARROW_RIGHT = 39;
const KEY_CODE_ARROW_DOWN = 40;
const KEY_CODE_DELETE = 46;

/**
 * Named keys, with the `text` a real key press would produce (absent when it produces none).
 *
 * Only keys these suites actually press are listed, plus the editing keys a caller would reasonably reach
 * for next. An unknown multi-character key is a caller error, not a silent no-op — see
 * {@link toKeyCommands}.
 */
const NAMED_KEYS = new Map<string, NamedKey>([
  ['ArrowDown', { code: 'ArrowDown', windowsVirtualKeyCode: KEY_CODE_ARROW_DOWN }],
  ['ArrowLeft', { code: 'ArrowLeft', windowsVirtualKeyCode: KEY_CODE_ARROW_LEFT }],
  ['ArrowRight', { code: 'ArrowRight', windowsVirtualKeyCode: KEY_CODE_ARROW_RIGHT }],
  ['ArrowUp', { code: 'ArrowUp', windowsVirtualKeyCode: KEY_CODE_ARROW_UP }],
  ['Backspace', { code: 'Backspace', windowsVirtualKeyCode: KEY_CODE_BACKSPACE }],
  ['Delete', { code: 'Delete', windowsVirtualKeyCode: KEY_CODE_DELETE }],
  ['Enter', { code: 'Enter', text: '\r', windowsVirtualKeyCode: KEY_CODE_ENTER }],
  ['Escape', { code: 'Escape', windowsVirtualKeyCode: KEY_CODE_ESCAPE }],
  ['Tab', { code: 'Tab', text: '\t', windowsVirtualKeyCode: KEY_CODE_TAB }]
]);

const FIRST_CODE_POINT_INDEX = 0;
const DIGIT_ZERO_CODE_POINT = codePointOf('0');
const DIGIT_NINE_CODE_POINT = codePointOf('9');
const UPPERCASE_A_CODE_POINT = codePointOf('A');
const UPPERCASE_Z_CODE_POINT = codePointOf('Z');

/**
 * The CDP spelling of one named key.
 */
interface NamedKey {
  readonly code: string;
  readonly text?: string;
  readonly windowsVirtualKeyCode: number;
}

/**
 * Builds the expression the host evaluates to claim one input request before injecting it.
 *
 * CDP delivers `Runtime.bindingCalled` to **every** attached session, so each Node process holding an
 * input channel to this WebView services the same request and injects the same gesture. The claim is
 * what makes the injection exactly-once across all of them: the page is the only thing every host
 * shares, and it runs the racing evaluates one after another on its single thread, so exactly one of
 * them gets `true`.
 *
 * Optional chaining for the same reason as {@link buildResolveInputExpression}, and it is why
 * {@link checkInputClaimGranted} treats a non-`false` result as claimed: a page that has dropped the
 * namespace yields `undefined`, and injecting twice is a far better failure than never injecting.
 *
 * @param id - The request id to claim.
 * @returns A self-contained expression to pass to `Runtime.evaluate`.
 */
export function buildClaimInputExpression(id: string): string {
  return `window.__obsidianIntegrationTesting?.claimInput?.(${JSON.stringify(id)})`;
}

/**
 * Builds the expression the host evaluates to answer one input request.
 *
 * Optional chaining throughout: by the time the host answers, the page may have navigated and dropped the
 * namespace, and a `TypeError` inside this evaluate would be reported as an injection failure that already
 * succeeded.
 *
 * @param id - The request id the renderer is waiting on.
 * @param errorMessage - Why the injection failed, when it did. Omit on success.
 * @returns A self-contained expression to pass to `Runtime.evaluate`.
 */
export function buildResolveInputExpression(id: string, errorMessage?: string): string {
  return `window.__obsidianIntegrationTesting?.resolveInput?.(${JSON.stringify(id)}, ${JSON.stringify(errorMessage ?? null)})`;
}

/**
 * Reads a `Runtime.evaluate` result for {@link buildClaimInputExpression} and says whether to inject.
 *
 * **Deliberately fails OPEN.** Only a literal `false` — the page actively saying another host already
 * claimed this id — stops the injection. A missing namespace, a page mid-navigation, or any result
 * shape this does not recognize yields `true`, because a gesture injected twice is a far better
 * failure than a gesture never injected at all: the first is a doubled tap, the second is a test that
 * hangs until the renderer's timeout and reports nothing useful.
 *
 * @param result - The raw `Runtime.evaluate` result object.
 * @returns Whether this host should perform the injection.
 */
export function checkInputClaimGranted(result: unknown): boolean {
  return typeof result !== 'object' || result === null || (result as EvaluateResult).result?.value !== false;
}

/**
 * The first code point of a non-empty string.
 *
 * `String.prototype.codePointAt` is typed `number | undefined`, so every call site would otherwise carry a
 * `?? fallback` that no input can ever reach — a dead branch under the 100% coverage gate. Throwing here
 * keeps that impossible case in ONE place, where a unit test can reach it directly, instead of spreading
 * unreachable fallbacks (or coverage suppressions) across the module.
 *
 * @param text - A non-empty string.
 * @returns Its first code point.
 * @throws When `text` is empty.
 */
export function codePointOf(text: string): number {
  const codePoint = text.codePointAt(FIRST_CODE_POINT_INDEX);
  if (codePoint === undefined) {
    throw new Error('codePointOf received an empty string.');
  }

  return codePoint;
}

/**
 * Reads the text of a composition the page ended early out of a {@link buildClaimInputExpression} result.
 *
 * The renderer's claim answers a composition request with that text instead of `true` when the page ended
 * the harness's composition before the request reached it (**L88**).
 *
 * @param result - The raw `Runtime.evaluate` result object.
 * @returns The text the early-ended composition committed, or `null` when there was none.
 */
export function readEarlyEndedCompositionText(result: unknown): null | string {
  if (typeof result !== 'object' || result === null) {
    return null;
  }

  const value = (result as EvaluateResult).result?.value;
  return typeof value === 'string' ? value : null;
}

/**
 * Translates a mobile input request into the ordered CDP commands that realize it.
 *
 * **A composition the page ended early is accounted for here** (**L88**). On Android the WebView can end a
 * composition, committing its text, before the harness commits it.
 * A commit then sends only the part of its text that is still missing (nothing when the text is all
 * there). A commit whose text does not start with what was committed, and a new composition, first delete
 * the committed text with one Backspace press per grapheme, so the composition replaces it as an input method's would.
 *
 * @param request - What the renderer asked the host to inject.
 * @param earlyEndedCompositionText - The text a composition the page ended early committed, if any.
 * @returns The commands to send, in order.
 */
export function toCdpInputCommands(request: MobileInputRequest, earlyEndedCompositionText?: string): CdpInputCommand[] {
  switch (request.kind) {
    case 'commitComposition': {
      if (earlyEndedCompositionText === undefined) {
        return [{ method: 'Input.insertText', params: { text: request.text } }];
      }

      if (request.text.startsWith(earlyEndedCompositionText)) {
        const remainder = request.text.slice(earlyEndedCompositionText.length);
        return remainder ? [{ method: 'Input.insertText', params: { text: remainder } }] : [];
      }

      return [...toBackspaceCommands(earlyEndedCompositionText), { method: 'Input.insertText', params: { text: request.text } }];
    }
    case 'key': {
      return toKeyCommands(request);
    }
    case 'setComposition': {
      const { selectionEnd, selectionStart, text } = request;
      return [
        ...toBackspaceCommands(earlyEndedCompositionText ?? ''),
        { method: 'Input.imeSetComposition', params: { selectionEnd, selectionStart, text } }
      ];
    }
    default: {
      return toPointerCommands(request);
    }
  }
}

/**
 * Folds resolved modifier names into CDP's bitmask.
 *
 * Unknown names are ignored rather than throwing: the renderer's `toElectronModifiers` is exhaustive over
 * Obsidian's `Modifier` union, so an unknown name here would mean the two copies have already drifted, and
 * failing the whole gesture is a worse outcome than pressing it unmodified.
 *
 * @param modifiers - Resolved lowercase modifier names.
 * @returns The CDP modifier bitmask.
 */
export function toCdpModifiers(modifiers: readonly string[]): number {
  // Summing DISTINCT bits equals OR-ing them, and the `Set` is what makes that hold even when a caller
  // passes the same modifier twice — so the mask is built without a bitwise operator.
  const bits = new Set<number>();
  for (const modifier of modifiers) {
    const bit = CDP_MODIFIER_BIT_BY_NAME.get(modifier);
    if (bit !== undefined) {
      bits.add(bit);
    }
  }

  let bitmask = NO_MODIFIERS;
  for (const bit of bits) {
    bitmask += bit;
  }

  return bitmask;
}

/**
 * Checks whether a key press carries the text of its key.
 *
 * Ctrl, Cmd and Alt each turn a key into a shortcut that makes no text; Ctrl and Alt together are AltGr,
 * which does. Enter keeps its text under every modifier, because the text is what fires `keypress` and
 * activates a focused button. The desktop twin is `checkHasCharEvent` in `namespace-bootstrap.ts`.
 *
 * @param request - The key request.
 * @returns Whether to send the key's text.
 */
function checkHasText(request: MobileKeyInputRequest): boolean {
  const { key, modifiers } = request;
  const isAltGrOrPlain = !modifiers.includes('meta') && modifiers.includes('control') === modifiers.includes('alt');
  return key === 'Enter' || isAltGrOrPlain;
}

/**
 * Resolves a key name to its CDP spelling.
 *
 * @param key - A named key or a single printable character.
 * @returns The CDP spelling.
 */
function resolveKey(key: string): NamedKey {
  const namedKey = NAMED_KEYS.get(key);
  if (namedKey) {
    return namedKey;
  }

  // "Exactly one code point", tested without splitting the string: `fromCodePoint` round-trips only when
  // `key` is that single code point, so an astral-plane character counts as one and `'Ctrl+K'` does not.
  const codePoint = key.codePointAt(FIRST_CODE_POINT_INDEX);
  if (codePoint === undefined || String.fromCodePoint(codePoint) !== key) {
    throw new Error(
      `pressKey received an unknown key name on mobile: ${JSON.stringify(key)}. `
        + `Pass a single character or one of: ${[...NAMED_KEYS.keys()].join(', ')}.`
    );
  }

  const upperCasedCodePoint = codePointOf(key.toUpperCase());
  return {
    code: resolveKeyCode(upperCasedCodePoint),
    text: key,
    windowsVirtualKeyCode: upperCasedCodePoint
  };
}

/**
 * Resolves the physical `code` for a printable character.
 *
 * Characters outside the ASCII letter/digit rows have no stable physical key, so they get an empty
 * `code` — the `text` still carries them, which is what an editor reads.
 *
 * @param upperCasedCodePoint - The character's upper-cased code point.
 * @returns The CDP `code`, or an empty string when there is no stable one.
 */
function resolveKeyCode(upperCasedCodePoint: number): string {
  if (upperCasedCodePoint >= UPPERCASE_A_CODE_POINT && upperCasedCodePoint <= UPPERCASE_Z_CODE_POINT) {
    return `Key${String.fromCodePoint(upperCasedCodePoint)}`;
  }

  return upperCasedCodePoint >= DIGIT_ZERO_CODE_POINT && upperCasedCodePoint <= DIGIT_NINE_CODE_POINT ? `Digit${String.fromCodePoint(upperCasedCodePoint)}` : '';
}

/**
 * Builds the Backspace presses that delete a text just before the caret, one per grapheme, which is what
 * one Backspace deletes in CodeMirror.
 *
 * @param text - The text to delete.
 * @returns The commands to send, in order.
 */
function toBackspaceCommands(text: string): CdpInputCommand[] {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  return graphemes.flatMap(() => toKeyCommands({ key: 'Backspace', kind: 'key', modifiers: [] }));
}

/**
 * Builds the command sequence for a key press.
 *
 * A key that produces text is ONE `keyDown` carrying that text, which Chromium expands into `keydown`,
 * `keypress`, `beforeinput` and `input` inside a single dispatch. It used to be the desktop twin's
 * `rawKeyDown` → `char` pair, two CDP commands that reached the page 40-230 ms apart. CodeMirror's Android
 * key path read those as two keys: it replayed the trusted `keydown` as a synthetic Enter, then replayed
 * the `char`'s `beforeinput insertLineBreak` as a second one, so one `pressKey({ key: 'Enter' })` inserted
 * two line breaks. A press that produces no text (`Escape`, Ctrl+A) is a `rawKeyDown`, which fires `keydown`
 * alone, exactly as a real one does. `keyUp` fires `keyup` in both cases.
 *
 * @param request - The key request.
 * @returns The commands to send, in order.
 */
function toKeyCommands(request: MobileKeyInputRequest): CdpInputCommand[] {
  const { code, text, windowsVirtualKeyCode } = resolveKey(request.key);
  const modifiers = toCdpModifiers(request.modifiers);
  const base = { code, key: request.key, modifiers, windowsVirtualKeyCode };

  const commands: CdpInputCommand[] = [
    {
      method: 'Input.dispatchKeyEvent',
      params: text === undefined || !checkHasText(request) ? { ...base, type: 'rawKeyDown' } : { ...base, text, type: 'keyDown' }
    },
    { method: 'Input.dispatchKeyEvent', params: { ...base, type: 'keyUp' } }
  ];

  return commands;
}

/**
 * Builds the command sequence for a tap or a long-press.
 *
 * **The two gestures take different CDP routes, and that asymmetry is the whole point.**
 *
 * A tap is a trusted touch pair, which is all Chromium needs — it synthesizes `pointerdown` /
 * `touchstart` / `pointerup` / `touchend` / `click` from it, every one `isTrusted`. The release carries
 * an empty `touchPoints` list, which is CDP's spelling for "all fingers lifted".
 *
 * A long-press cannot be that same pair held apart by a dwell, because `Input.dispatchTouchEvent` injects
 * a `WebTouchEvent` **past** Android's gesture recognizer: no recognizer sees the hold, so no long-press
 * gesture is ever produced and the pair is classified as a tap however long the dwell is.
 * `Input.synthesizeTapGesture` instead goes through Chromium's synthetic-gesture controller, which builds
 * real `MotionEvent`s and feeds them to the platform recognizer — the step the dispatch route skips.
 *
 * Measured on a live emulator (2026-09-08): the dispatch pair with a 600ms dwell, aimed at a **real**
 * `.nav-file-title` in the file explorer, produced `pointerdown` / `touchstart` / `touchend` / `click` and
 * **opened the note** — a tap. No `contextmenu`, and no Obsidian menu.
 *
 * @param request - The pointer request.
 * @returns The commands to send, in order.
 */
function toPointerCommands(request: MobilePointerInputRequest): CdpInputCommand[] {
  const modifiers = toCdpModifiers(request.modifiers);

  // `synthesizeTapGesture` takes no modifier bitmask — CDP's gesture API has no parameter for one — and
  // A touch screen has no modifier keys to hold during a press, so there is nothing to carry here.
  return request.kind === 'longPress'
    ? [
      {
        method: 'Input.synthesizeTapGesture',
        params: {
          duration: resolveLongPressHold(request.holdInMilliseconds),
          gestureSourceType: 'touch',
          x: request.x,
          y: request.y
        }
      }
    ]
    : [
      {
        method: 'Input.dispatchTouchEvent',
        params: { modifiers, touchPoints: [{ x: request.x, y: request.y }], type: 'touchStart' }
      },
      {
        method: 'Input.dispatchTouchEvent',
        params: { modifiers, touchPoints: [], type: 'touchEnd' }
      }
    ];
}
