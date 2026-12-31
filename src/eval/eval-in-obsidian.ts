/**
 * @file
 *
 * Evaluates a function inside a running Obsidian instance via a pluggable transport.
 */

import type {
  App,
  Editor,
  Modifier,
  TFile
} from 'obsidian';
// eslint-disable-next-line import-x/no-namespace -- We need to reference `obsidian` module.
import type * as obsidian from 'obsidian';
import type { Promisable } from 'type-fest';

import { existsSync } from 'node:fs';
import process from 'node:process';

import type {
  ContextArguments,
  ContextId
} from '../transport/context-id.ts';
import type { ObsidianTransport } from '../transport/transport.ts';
import type { GenerateNamespaceCallParams } from './generate-function-call.ts';

import { ensureNamespaceBootstrapped } from '../namespace/namespace-bootstrap.ts';
import {
  getTransportOptions,
  getVaultPath
} from '../transport/context-provider.ts';
import { getOrCreateTransport } from '../transport/transport-factory.ts';
import { EvalResultLostError } from './eval-result-lost-error.ts';
import { generateNamespaceCall } from './generate-function-call.ts';

interface EvalErrorEnvelope {
  readonly type: 'error';
  readonly value: string;
}

interface EvalUndefinedEnvelope {
  readonly type: 'undefined';
}

interface EvalValueEnvelope {
  readonly value: unknown;
}

const NO_OUTPUT = '(no output)';

/**
 * Parameters for {@link Lib.clickElement}.
 */
export interface ClickElementParams {
  /**
   * The mouse button to press.
   *
   * @default `'left'`
   */
  readonly button?: MouseButton;

  /**
   * The element to click, or a getter that looks it up. The pointer is moved to
   * its center. This is a live renderer DOM node — the callback runs
   * in-renderer, so no cross-process serialization is needed (same as
   * {@link TypeIntoEditorParams.editor}).
   *
   * Pass a getter for an element the app may render anew before the click, such
   * as a file-explorer row right after a file is created. It is called on every
   * poll, so the new element is found again, while a plain element that was
   * replaced stays out of the document until the wait times out. `null` from
   * the getter means the element is not there yet, and the wait goes on. An
   * error it throws ends the wait at once.
   *
   * The input goes to the window that owns the element (its
   * `ownerDocument.defaultView`), so an element in a popout is driven in that
   * popout with no extra parameter.
   */
  readonly element: (() => HTMLElement | null) | HTMLElement;

  /**
   * The modifier keys to hold, using Obsidian's {@link Modifier} names. `'Mod'`
   * resolves per-platform (Cmd on macOS, Ctrl elsewhere).
   *
   * @default `[]`
   */
  readonly modifiers?: readonly Modifier[];
}

/**
 * Parameters for {@link Lib.clickMouse}.
 */
export interface ClickMouseParams {
  /**
   * The mouse button to press.
   *
   * @default `'left'`
   */
  readonly button?: MouseButton;

  /**
   * The modifier keys to hold, using Obsidian's {@link Modifier} names. `'Mod'`
   * resolves per-platform (Cmd on macOS, Ctrl elsewhere).
   *
   * @default `[]`
   */
  readonly modifiers?: readonly Modifier[];

  /**
   * The Obsidian window to click in: the main window or a popout. Pass the
   * window that owns the target, e.g. `leaf.view.containerEl.win` for a popout
   * leaf. Each Obsidian window is its own Electron web contents, so a click
   * sent to one never reaches another, and the coordinates are in the named
   * window's viewport.
   *
   * **On mobile** there are no popouts, so any window but the main one throws.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;

  /**
   * The x coordinate (web-contents DIP) to click at.
   */
  readonly x: number;

  /**
   * The y coordinate (web-contents DIP) to click at.
   */
  readonly y: number;
}

/**
 * Parameters for {@link Lib.commitComposition}.
 */
export interface CommitCompositionParams {
  /**
   * The text the composition is committed as. It replaces the composition's
   * current text, so it may differ from it, for example by carrying a
   * trailing separator.
   */
  readonly text: string;

  /**
   * The Obsidian window holding the composition: the main window or a popout.
   *
   * **On mobile** there are no popouts, so any window but the main one throws.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Common arguments automatically provided to every {@link evalInObsidian} callback.
 */
export interface CommonArguments {
  /**
   * The Obsidian {@link App} instance.
   */
  readonly app: App;

  /**
   * The fixture record, `window.__obsidianIntegrationTesting.fixtures`: the one place a test keeps a value on
   * the page to read back in a later callback or from Node with {@link getFixture}. The harness empties it after
   * every test, so a test needs no cleanup. Augment {@link IntegrationTestingFixtures} to type its keys.
   */
  readonly fixtures: IntegrationTestingFixtures;

  /**
   * The shared library bag injected into every callback — see {@link Lib}.
   *
   * Never empty: the harness pre-populates a **base** set of renderer-driving
   * helpers (trusted input — `typeIntoEditor` / `pressKey` / `moveMouse` /
   * `clickMouse` / `dragMouse` / `hoverElement` / `unhoverElement` /
   * `clickElement` — plus
   * `waitUntil`, `createNote`, `openSettingsTab` and the in-memory clipboard
   * pair `useInMemoryClipboard` / `getInMemoryClipboard`), and provider packages
   * (chiefly `@mnaoumov/obsidian-lib`) `Object.assign` their whole renderer-safe
   * library on top via {@link registerLibResolver}. A serialized closure reaches
   * every shared helper through `lib` — `lib.typeIntoEditor({ editor, text })`,
   * `lib.getFileOrNull({ app, … })` — instead of importing or hand-rolling them.
   */
  readonly lib: Lib;

  /**
   * The `obsidian` module, resolved at runtime inside the Obsidian process.
   */
  readonly obsidianModule: typeof obsidian;
}

/**
 * Parameters for {@link Lib.composeIntoEditor}.
 */
export interface ComposeIntoEditorParams {
  /**
   * How {@link ComposeIntoEditorParams.text} is split into compositions.
   *
   * - `'word'`: one composition per word, growing a character at a time. A
   *   word's trailing whitespace is part of its commit.
   * - `'character'`: one composition per character.
   *
   * @default `'word'`
   */
  readonly chunking?: 'character' | 'word';

  /**
   * The editor to compose into. It is focused, with the caret at the end of
   * the document, first. The composition goes to the window that owns it.
   */
  readonly editor: Editor;

  /**
   * Whether a document still unchanged once the wait for it ends is an error.
   *
   * By default `composeIntoEditor` returns silently then, because a
   * read-only editor rejecting the text is an expected outcome, so a test
   * that does not read the document back passes when the composition did
   * nothing (focus stolen, the composition sent elsewhere). With `true` it
   * throws, naming the text and whether the editor held focus. An empty
   * {@link ComposeIntoEditorParams.text} is never an error.
   *
   * @default `false`
   */
  readonly shouldFailOnUnchangedDocument?: boolean;

  /**
   * The text to compose.
   */
  readonly text: string;
}

/**
 * Parameters for {@link Lib.createNote}.
 */
export interface CreateNoteParams {
  /**
   * The note's content. This exact string is what the created note is read back
   * against, so it is the definition of a successful write.
   */
  readonly content: string;

  /**
   * The vault-relative path to create, extension included.
   */
  readonly path: string;
}

/**
 * Parameters for {@link Lib.dragMouse}.
 */
export interface DragMouseParams {
  /**
   * The mouse button to hold for the whole drag.
   *
   * @default `'left'`
   */
  readonly button?: MouseButton;

  /**
   * The point (web-contents DIP) where the button goes down.
   */
  readonly from: MousePoint;

  /**
   * The modifier keys to hold for the whole drag, using Obsidian's
   * {@link Modifier} names. `'Mod'` resolves per-platform (Cmd on macOS, Ctrl
   * elsewhere).
   *
   * @default `[]`
   */
  readonly modifiers?: readonly Modifier[];

  /**
   * How many held-button moves to send between {@link DragMouseParams.from}
   * and {@link DragMouseParams.to}, evenly spaced along the straight line, the
   * last one landing on `to`. More steps make a slower, smoother drag; a
   * handler that tracks the pointer's path (a canvas edge, a drag threshold)
   * needs more than one.
   *
   * @default `10`
   */
  readonly steps?: number;

  /**
   * The point (web-contents DIP) where the button is released.
   */
  readonly to: MousePoint;

  /**
   * The Obsidian window to drag in: the main window or a popout. Both points
   * are in the named window's viewport.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Parameters for {@link evalInObsidian}.
 */
export interface EvalInObsidianParams<Input extends GenericObject, Result, TContextId extends ContextId<unknown> | undefined = undefined> {
  /**
   * The function to evaluate in the Obsidian context.
   */
  readonly callback: (input: CommonArguments & ContextArguments<TContextId> & Input) => Promisable<Result>;

  /**
   * A {@link ContextId} linking this call to a persistent store on `window`
   * in the Obsidian process. The callback receives a typed `context` object
   * that survives across calls sharing the same ID.
   *
   * When omitted, `context` is a fresh empty object each call.
   */
  readonly contextId?: TContextId;

  /**
   * Additional arguments to pass to the function. Values may include functions —
   * they are serialized via `toString()`.
   */
  readonly input?: Input;

  /**
   * Skips pre-flight checks (vault registration, CLI availability).
   * Used internally by vault registration functions.
   *
   * @internal
   */
  readonly shouldSkipPreflightChecks?: boolean;

  /**
   * Override the transport for this call. When omitted, uses the transport
   * configured via the context provider (set by the framework adapter's global setup).
   */
  readonly transport?: ObsidianTransport;

  /**
   * The path to the Obsidian vault. Defaults to `process.cwd()`.
   */
  readonly vaultPath?: string;
}

/**
 * A plain object with string keys.
 */
export type GenericObject = Record<string, unknown>;

/**
 * Options for {@link Lib.getInMemoryClipboard}.
 */
export interface GetInMemoryClipboardOptions {
  /**
   * The Obsidian window whose clipboard to look up: the main window or a
   * popout.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Parameters for {@link Lib.hoverElement}.
 */
export interface HoverElementParams {
  /**
   * The element to hover. The pointer is moved to its center. This is a live
   * renderer DOM node — the callback runs in-renderer, so no cross-process
   * serialization is needed (same as {@link TypeIntoEditorParams.editor}).
   *
   * The input goes to the window that owns the element (its
   * `ownerDocument.defaultView`), so an element in a popout is driven in that
   * popout with no extra parameter.
   */
  readonly element: HTMLElement;
}

/**
 * An in-memory clipboard installed by {@link Lib.useInMemoryClipboard}.
 *
 * It replaces the clipboard of one window until {@link InMemoryClipboard.restore}
 * runs. `[Symbol.dispose]` does the same. It is set only where the renderer
 * has `Symbol.dispose` (Chromium 134 and later, so Electron 35 and later), and
 * a bundler that lowers `using` puts its helper outside the serialized
 * callback, so prefer `try`/`finally` inside an `evalInObsidian` callback.
 */
export interface InMemoryClipboard extends Disposable {
  /**
   * The path of the file the clipboard holds: the seed, until anything is
   * written, and `null` after that or without a seed.
   */
  readonly filePath: null | string;

  /**
   * The HTML the clipboard holds now: the seed, or the last HTML written.
   * Writing plain text alone clears it, as a real clipboard does.
   */
  readonly html: string;

  /**
   * Whether Electron's `clipboard` module was replaced too. It is `false` where
   * the window has no `require` (mobile), where the shell gives a renderer no
   * `clipboard` module (Electron 45, Obsidian 1.16.2), or where the module's
   * methods could not be overwritten.
   */
  readonly isElectronClipboardReplaced: boolean;

  /**
   * Whether `electron.remote.clipboard`, the main process's clipboard, was
   * replaced too. Obsidian pastes images and files through it, and copies
   * images through it on Electron 40 and later. It is `false` on mobile.
   */
  readonly isElectronRemoteClipboardReplaced: boolean;

  /**
   * The bytes of the PNG image the clipboard holds now: the seed, or the last
   * image written, and `null` when it holds none.
   */
  readonly pngImage: null | Uint8Array;

  /**
   * Puts the window's own clipboard back. Calling it again does nothing.
   */
  readonly restore: (this: void) => void;

  /**
   * The text the clipboard holds now: the seed, or the last text written.
   */
  readonly text: string;

  /**
   * Every text written while the clipboard was installed, oldest first. A write
   * through `navigator.clipboard.write` counts when its item carries
   * `text/plain`.
   */
  readonly writtenTexts: readonly string[];
}

/**
 * The keys of the fixture record, `window.__obsidianIntegrationTesting.fixtures`. Every key is `unknown` until a
 * test suite types it by augmenting this interface.
 *
 * @example
 * ```ts
 * declare module 'obsidian-integration-testing' {
 *   interface IntegrationTestingFixtures {
 *     myPluginLoadCount?: number;
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- An interface, so a suite can augment it with typed keys.
export interface IntegrationTestingFixtures {
  [key: string]: unknown;
}

/**
 * The shared library bag injected into every {@link evalInObsidian} callback as
 * {@link CommonArguments.lib}.
 *
 * Two layers compose into this one bag. The **base** — the harness-provided
 * renderer-driving helpers declared below (the trusted-input primitives and
 * {@link Lib.waitUntil}) — is always present. On top, provider packages register
 * a renderer-side resolver via {@link registerLibResolver} to `Object.assign`
 * their whole renderer-safe library at runtime, and augment this **augmentable**
 * interface (the `i18next` `CustomTypeOptions` idiom) via
 * `declare module 'obsidian-integration-testing'` to type it. Multiple providers
 * compose: their exports merge at runtime and their augmentations merge in the
 * type system (`interface Lib extends …`).
 *
 * @example
 * ```ts
 * declare module 'obsidian-integration-testing' {
 *   interface Lib extends (typeof import('@mnaoumov/obsidian-lib/__merged')) {}
 * }
 * ```
 */
export interface Lib {
  /**
   * Clicks the center of an element using **trusted** pointer input — Electron's
   * `sendInputEvent` on desktop, a CDP touch tap in the WebView on mobile.
   *
   * The element-relative counterpart of {@link Lib.clickMouse}, mirroring the
   * {@link Lib.moveMouse} / {@link Lib.hoverElement} split. Use
   * {@link Lib.clickMouse} directly when the point to click is **not** the
   * element's center — the markdown editor's margin, for instance, lies inside
   * `cm.scrollDOM` but outside `.cm-sizer`, so no element's center lands on it.
   *
   * **Must be awaited.** On mobile the injection is a round-trip to the host —
   * the renderer cannot produce a trusted event itself — so a missing `await`
   * would let the assertion run before the click landed.
   *
   * **It waits up to 5 s for the element to be in the document.** Give
   * {@link ClickElementParams.element} a getter when the app may render the
   * element anew before the click. Past the wait it throws a named error.
   *
   * **On mobile it waits for the element to stop moving, and refuses a covered
   * one.** The tap reaches the page about a second after its point is read,
   * and Obsidian Mobile slides a modal in with a `transform` transition that
   * can hold for over a second, so a point read too early is where the
   * control *used to be*. So the mobile path first waits (up to 5 s) until no finite
   * animation or transition runs on the element or any ancestor and its box
   * has held across two reads, then checks with `elementFromPoint` that the
   * center belongs to the element (asked of the element's own root, so a
   * target inside a shadow root is hit-tested in its own tree). It throws a named error in either case
   * rather than tapping, because a trusted tap goes to whatever is on top and
   * would otherwise land on it silently. Use {@link Lib.clickMouse} to tap a
   * point deliberately, covered or not.
   *
   * **On desktop it scrolls the element into view and waits for its center to
   * be its own.** A center outside the window's viewport is scrolled into view
   * (`scrollIntoView`, centered); then it waits (up to 5 s) until the center
   * belongs to the element, by the same `elementFromPoint` check asked of the
   * element's own document or shadow root, and its box has held across two
   * reads. Past that it throws a named error that says what covers the center,
   * or that the element has no box or stays outside the viewport, instead of
   * clicking whatever is there. {@link Lib.clickMouse} stays the blind click.
   *
   * **On mobile a `'right'` long-press must produce a `contextmenu`, or it
   * throws.** Android's recognizer can take a held touch for a tap when the
   * device is under load, and the page then sees a click on the element and no
   * menu. So while the gesture runs, the mobile path swallows the trusted
   * `mousedown` / `mouseup` / `click` a tap produces (a recognized long press
   * produces none), which keeps a misread press from acting on the page. It
   * then waits up to 1 s for a `contextmenu` on the element's window; when a
   * tap or nothing came instead, it presses once more with a 4 s hold, and
   * throws a named error only when that press fails too.
   * {@link Lib.clickMouse} checks nothing and swallows nothing.
   *
   * @param params - The element to click, the button to press and any modifiers
   *   to hold.
   * @returns A {@link Promise} that resolves once the click has been injected.
   */
  readonly clickElement: (this: void, params: ClickElementParams) => Promise<void>;

  /**
   * Clicks at the given web-contents coordinates using **trusted** Electron
   * pointer input, so Chromium synthesizes a real `click` (or `contextmenu`,
   * for the right button) with `isTrusted === true`.
   *
   * This is what `element.dispatchEvent(new MouseEvent('click'))` cannot do:
   * Obsidian and CodeMirror gate on `isTrusted`, so a dispatched event silently
   * exercises nothing while the test still passes whatever weaker assertion it
   * makes. Obsidian 1.13.7's markdown viewport (margin) menu, for example,
   * opens from a `cm.scrollDOM` `contextmenu` listener guarded by
   * `e.isTrusted`, which a dispatched event never gets past.
   *
   * It is the low-level primitive: a single trusted `mouseMove` → `mouseDown` →
   * `mouseUp` at one point, with no waiting for any effect (callers poll their
   * own readiness signal). The leading move is what puts the pointer over the
   * hit-test target before the button goes down. Prefer
   * {@link Lib.clickElement} for element-relative clicks.
   *
   * A real context menu actually opens, so a suite driving a right click must
   * close it (or remove the leftover `.menu` element) before the next test.
   *
   * It clicks in the main window unless {@link ClickMouseParams.window} names a
   * popout. {@link Lib.clickElement} needs no such parameter: it clicks in the
   * window that owns its element.
   *
   * **On mobile** the button model does not survive the port: touch has no
   * buttons, so `'left'` (the default) is a **tap**, `'right'` is the
   * **long-press** that opens Obsidian Mobile's context menu, and `'middle'`
   * throws — there is no gesture for it, and inventing one would be worse than
   * saying so. The coordinates are CSS pixels in the WebView's own viewport,
   * which is what CDP takes, so `devicePixelRatio` never enters the picture.
   *
   * **Must be awaited** — see {@link Lib.clickElement}.
   *
   * @param params - The web-contents DIP coordinates to click at, the button to
   *   press and any modifiers to hold.
   * @returns A {@link Promise} that resolves once the click has been injected.
   */
  readonly clickMouse: (this: void, params: ClickMouseParams) => Promise<void>;

  /**
   * Commits the open IME composition, firing `compositionend`, through the
   * browser's input layer. The counterpart of {@link Lib.setComposition}.
   *
   * With no composition open the text is simply inserted, with no composition
   * events. It does not poll for any effect. **Must be awaited.**
   *
   * @param params - The committed text and the window.
   * @returns A {@link Promise} that resolves once the commit has been injected.
   */
  readonly commitComposition: (this: void, params: CommitCompositionParams) => Promise<void>;

  /**
   * Types text into an {@link Editor} through IME composition
   * (`compositionstart` / `compositionupdate` / `compositionend`), not key
   * presses, as Gboard and CJK input methods deliver it.
   *
   * It focuses the editor (caret to end), runs one composition per word or per
   * character, and polls until the document changes or a bounded timeout
   * elapses, which is the expected outcome for a read-only editor. Pass
   * {@link ComposeIntoEditorParams.shouldFailOnUnchangedDocument} to make an
   * unchanged document an error instead.
   *
   * **On Android** the composition is sent to the WebView over CDP, so it can
   * exercise only the page's and CodeMirror's composition handling, not a real
   * keyboard's `InputConnection` path. The WebView can end an open composition
   * on its own, committing its text, before the commit arrives; the harness
   * then sends only the text that is still missing, or repairs a text that
   * landed twice, so it lands once.
   *
   * @param params - The editor, the text and how to split it.
   * @returns A {@link Promise} that resolves once the text has settled.
   */
  readonly composeIntoEditor: (this: void, params: ComposeIntoEditorParams) => Promise<void>;

  /**
   * Creates a note and does not return until its content is verifiably on
   * disk, rewriting it if it is not.
   *
   * Use this instead of `app.vault.create` in any suite that may run on
   * Android. The emulator transport loses roughly **0.9 %** of `vault.create`
   * writes (measured: 7 lost in 800 creates): the file lands **0 bytes** on
   * disk while Obsidian's in-memory `TFile.stat` reports the full byte count,
   * and it does not heal on its own. A suite doing ~34 creates per run
   * therefore has a ~26 % chance of at least one lost write, and whichever test
   * loses that lottery fails on a `waitUntil` for content that was never
   * written — which is why it reads as an unrelated per-test flake rather than
   * one shared cause.
   *
   * Verification is by **reading the note back**, never by inspecting
   * `TFile.stat`: `stat` is exactly the field that lies here. A rewrite through
   * `vault.modify` with the same content lands correctly (also measured), so a
   * lost write costs a retry rather than a failure. A note whose content still
   * does not match after the bounded retries throws, naming the path and both
   * lengths, so a genuinely broken write fails loudly instead of spinning.
   *
   * Harmless everywhere else — on a transport that does not lose writes the
   * read-back matches first time and nothing is rewritten.
   *
   * @param params - The note path and content.
   * @returns A {@link Promise} resolving to the created file, once its content
   *   is confirmed.
   */
  readonly createNote: (this: void, params: CreateNoteParams) => Promise<TFile>;

  /**
   * Drags the mouse from one point to another using **trusted** Electron
   * pointer input, with the button held throughout.
   *
   * It sends a `mouseMove` to {@link DragMouseParams.from}, a `mouseDown`
   * there, {@link DragMouseParams.steps} `mouseMove`s along the straight line
   * to {@link DragMouseParams.to} that carry the held button, and a `mouseUp`
   * at `to`. Chromium turns that into real `pointerdown` → `pointermove` … →
   * `pointerup` events with `isTrusted === true` and `buttons` reporting the
   * held button, which is what a pointer-capture drag handler reads. Each move
   * waits one animation frame, so a handler that does its work per frame sees
   * every step rather than one coalesced jump.
   *
   * {@link Lib.clickMouse} cannot do this: its button goes down and up at one
   * point, so a handler that starts a drag only after the pointer has moved a
   * few pixels (Obsidian's canvas connection handles, for one) never starts.
   * A dispatched `PointerEvent` does not work either, because Obsidian's
   * handlers ignore untrusted input.
   *
   * It is a low-level primitive and waits for no effect: the caller polls for
   * what the drop should have produced, with {@link Lib.waitUntil}.
   *
   * **Desktop only — it throws on mobile.** A touch drag would need its own
   * host-side gesture, and nothing asks for one yet; a silent no-op would let a
   * test assert against a drag that never happened.
   *
   * **Must be awaited** — see {@link Lib.clickElement}.
   *
   * @param params - The two points, the button to hold, any modifiers, and how
   *   many intermediate moves to send.
   * @returns A {@link Promise} that resolves once the button has been released.
   */
  readonly dragMouse: (this: void, params: DragMouseParams) => Promise<void>;

  /**
   * Returns the in-memory clipboard {@link Lib.useInMemoryClipboard} installed
   * in a window, so a later evaluation can read what was written to it.
   *
   * @param options - The window to look in.
   * @returns The installed clipboard, or `null` when none is installed there.
   */
  readonly getInMemoryClipboard: (this: void, options?: GetInMemoryClipboardOptions) => InMemoryClipboard | null;

  /**
   * Returns the vault config override {@link Lib.useVaultConfig} installed, so
   * a later evaluation can restore it or read it.
   *
   * @returns The installed override, or `null` when none is installed.
   */
  readonly getVaultConfigOverride: (this: void) => null | VaultConfigOverride;

  /**
   * Moves the mouse pointer to the center of an element using **trusted**
   * Electron pointer input, then polls until the element actually matches
   * `:hover`.
   *
   * Because the move is trusted (see {@link Lib.moveMouse}), the real `:hover`
   * state takes effect in the CSS engine — real theme `var()` values and real
   * compositing — instead of a hand-simulated cascade. It polls the live
   * `element.matches(':hover')` state (not a fixed delay), so it is robust under
   * shared-instance load. It targets the single shared window's **global**
   * pointer, so only one element is hovered at a time.
   *
   * **Desktop only — it throws on mobile**, deliberately: touch input has no
   * hover state, so there is nothing faithful to inject. A silent no-op would
   * leave a test asserting against a hover that never happened, which is the
   * exact false-confidence failure trusted input exists to prevent. Branch on
   * `Platform.isDesktopApp`, or drive the element with {@link Lib.clickElement}.
   *
   * @param params - The element to hover.
   * @returns A {@link Promise} that resolves once the element matches `:hover`.
   * @throws When the element never matches `:hover`. Resolving quietly there
   *   would let a test read an element that is not hovered and pass on whatever
   *   its base style happens to be.
   */
  readonly hoverElement: (this: void, params: HoverElementParams) => Promise<void>;

  /**
   * Moves the mouse pointer to the given web-contents coordinates using a
   * **trusted** Electron pointer move.
   *
   * A trusted move (injected via Electron's `webContents.sendInputEvent`)
   * updates the real pointer state in the CSS engine, so `:hover` rules
   * genuinely apply — unlike `dispatchEvent(new MouseEvent('mouseover'))`,
   * which is untrusted and never sets `:hover`. It targets the single shared
   * window's **global** pointer, so only one element is hovered at a time.
   *
   * This is the low-level primitive: it performs a single move and does **not**
   * wait for any state to settle (callers poll their own readiness signal).
   * Prefer {@link Lib.hoverElement} / {@link Lib.unhoverElement} for
   * element-relative moves; use `moveMouse` directly when an element-relative
   * target does not fit (e.g. an element spanning the full viewport width).
   *
   * **Desktop only — it throws on mobile**, for the same reason as
   * {@link Lib.hoverElement}: there is no touch pointer to move.
   *
   * It moves the pointer in the main window unless
   * {@link MoveMouseParams.window} names a popout.
   *
   * **Must be awaited** — see {@link Lib.clickElement}.
   *
   * @param params - The web-contents DIP coordinates to move to.
   * @returns A {@link Promise} that resolves once the move has been injected.
   */
  readonly moveMouse: (this: void, params: MoveMouseParams) => Promise<void>;

  /**
   * Opens Obsidian's settings modal on a given tab, and does not return until
   * that tab has actually rendered.
   *
   * **This exists because `app.setting.open()` on its own does not work from a
   * test.** `app.setting.containerEl` is built at startup but is never in the
   * document, and `open()` does not attach it — so the modal builds into a
   * detached tree, `open()` returns without throwing, and a screenshot taken
   * afterwards shows the untouched document. That is what made the settings tab
   * look impossible to capture, and got recorded as such in two plugins.
   *
   * The fix is one step, and its **order is load-bearing**: the container is
   * appended to `document.body` **before** `open()`. Attaching afterwards is too
   * late — whatever the modal drew on open has already gone into the detached
   * container, so it ends up on screen showing the wrong thing. That failure
   * looks like success until the captured frame is examined, which is the trap
   * this helper exists to remove.
   *
   * Re-attaching is idempotent, so a tab closed with `app.setting.close()` can
   * simply be re-opened.
   *
   * @param params - The tab to open and how long to wait for it to render.
   * @returns A {@link Promise} resolving to the names of the setting rows the
   *   tab rendered — both the proof it rendered and what a caller asserts on. A
   *   tab that legitimately renders no `.setting-item-name` rows (Hotkeys, say)
   *   resolves to an empty array.
   * @throws Error if no tab carries {@link OpenSettingsTabParams.tabId}, or if
   *   the tab does not render within the timeout.
   */
  readonly openSettingsTab: (this: void, params: OpenSettingsTabParams) => Promise<string[]>;

  /**
   * Presses a single key (optionally with modifiers) using **trusted** Electron
   * keyboard input, firing the full real key pipeline —
   * `keydown` → `keypress` → `beforeinput` → `input` → `keyup`.
   *
   * This is the key-press analog of {@link Lib.typeIntoEditor}: it injects a
   * trusted `keyDown` → `char` → `keyUp` sequence via Electron's
   * `webContents.sendInputEvent`, so it is delivered to the window's DOM-focused
   * element and flows through the real input pipeline — unlike
   * `dispatchEvent(new KeyboardEvent(...))`, which is untrusted (`isTrusted:
   * false`) and ignored by CodeMirror and most key handlers. Use it for special
   * keys (`'Enter'`, `'Escape'`, `'Tab'`, arrow keys) and modifier combinations
   * (`Shift+Enter`, `Ctrl+A`) that {@link Lib.typeIntoEditor} (which types
   * printable text) does not cover.
   *
   * As on a real keyboard, a key held with Ctrl, Cmd or Alt makes no text: no
   * `char` is sent, so `keypress` and the text events do not fire. Ctrl and Alt
   * together are AltGr, which makes text. Enter keeps its `char` under every
   * modifier.
   *
   * This is the low-level primitive: it injects the key press and does **not**
   * poll for any effect (a key press has no universal observable outcome —
   * `Enter` edits the document, `Escape` closes a modal, `ArrowDown` moves the
   * selection). The caller focuses the intended target first, then awaits the
   * expected effect via {@link Lib.waitUntil}. It targets the single shared
   * window's **global** focus, so only the DOM-focused element receives the key.
   *
   * It presses the key in the main window unless
   * {@link PressKeyParams.window} names a popout. Each Obsidian window is its
   * own web contents, so a key pressed in one never reaches another.
   *
   * **On mobile** the same sequence is injected through the WebView's debugger
   * (`Input.dispatchKeyEvent`), which is equally trusted. Named keys (`'Enter'`,
   * `'Escape'`, `'Tab'`, `'Backspace'`, `'Delete'`, the arrows) and single
   * printable characters are supported; any other multi-character name throws
   * rather than pressing nothing.
   *
   * **Must be awaited** — see {@link Lib.clickElement}.
   *
   * @param params - The key to press and any modifiers to hold.
   * @returns A {@link Promise} that resolves once the key press has been
   *   injected.
   */
  readonly pressKey: (this: void, params: PressKeyParams) => Promise<void>;

  /**
   * Opens an IME composition in the focused element, or replaces the text of
   * the open one, firing the real composition events. The composition stays
   * open until {@link Lib.commitComposition}, which is what a test needs to
   * assert on a state where CodeMirror's `view.composing` is set.
   *
   * The caller focuses the target first. It does not poll for any effect.
   * **Must be awaited.** See {@link Lib.composeIntoEditor} for the Android
   * limit.
   *
   * @param params - The composition's text, its selection and the window.
   * @returns A {@link Promise} that resolves once the composition has been injected.
   */
  readonly setComposition: (this: void, params: SetCompositionParams) => Promise<void>;

  /**
   * Types text into a CodeMirror {@link Editor} using **trusted** Electron
   * keyboard input.
   *
   * Typing is pressing each character key in turn: this focuses the editor
   * (caret to end) and presses every code point of `text` via
   * {@link Lib.pressKey} — the same trusted `keyDown` → `char` → `keyUp` a real
   * user produces. Each keystroke is delivered to the window's DOM-focused
   * element and flows through CodeMirror's real input pipeline, so the typed
   * text reaches the document **only if the editor genuinely holds focus**.
   * This makes "the user typed into the editor" a faithful end-to-end check,
   * unlike `dispatchEvent(new KeyboardEvent(...))` (untrusted — ignored by
   * CodeMirror) or `execCommand('insertText')` (mutates the selection even
   * when the editor is not focused, masking focus bugs as false positives).
   *
   * After injecting the keystrokes it polls until the document reflects the
   * input, or a bounded timeout elapses (the expected outcome when the editor
   * is read-only and rejects the input, or when focus was stolen).
   *
   * @param params - The editor to type into and the text to type.
   * @returns A {@link Promise} that resolves once the keystrokes have settled.
   */
  readonly typeIntoEditor: (this: void, params: TypeIntoEditorParams) => Promise<void>;

  /**
   * Moves the mouse pointer to a point just outside an element's bounding box
   * using a **trusted** Electron pointer move, then polls until the element no
   * longer matches `:hover`.
   *
   * The inverse of {@link Lib.hoverElement}. It targets the single shared
   * window's **global** pointer, so only one element is hovered at a time. When
   * an element spans the full viewport (no point outside its box is reachable),
   * use {@link Lib.moveMouse} directly to move the pointer to a known empty
   * coordinate instead.
   *
   * **Desktop only — it throws on mobile**, for the same reason as
   * {@link Lib.hoverElement}.
   *
   * @param params - The element to move the pointer away from.
   * @returns A {@link Promise} that resolves once the element no longer matches
   *   `:hover`.
   * @throws When the element keeps matching `:hover`, which is what a
   *   full-viewport element does.
   */
  readonly unhoverElement: (this: void, params: UnhoverElementParams) => Promise<void>;

  /**
   * Replaces a window's clipboard with an in-memory one until the returned
   * clipboard's `restore()` (or `[Symbol.dispose]`) runs.
   *
   * A test that uses the system clipboard has two problems. The harness keeps
   * its window hidden and unfocused, and Chromium refuses `navigator.clipboard`
   * to a document that is not focused. And the system clipboard is the
   * owner's: a test overwrites it, and anything else on the machine can
   * overwrite it between the test's write and its read.
   *
   * It replaces `navigator.clipboard`'s `writeText`, `readText`, `write` and
   * `read` in the window, and the `readText`, `writeText`, `readHTML`,
   * `writeHTML`, `write` and `clear` methods of Electron's `clipboard` module
   * where the window has `require`. The Electron module is shared by every
   * window of the renderer, so it is replaced for all of them.
   *
   * It also replaces `electron.remote.clipboard`, which Obsidian reads to paste
   * an image or a file, in the window and in the main window, where Obsidian's
   * code runs. Code that kept a reference to `electron.remote`, or that calls
   * `require('@electron/remote')`, still reaches the system clipboard.
   *
   * The clipboard stays installed across evaluations. Read it back from a
   * later one with {@link Lib.getInMemoryClipboard}, and restore it in a
   * `finally` or an `afterEach`: a clipboard left installed answers every
   * later test. Installing a second one in the same window restores the first.
   *
   * @param options - The seed text, HTML, image and file, and the window.
   * @returns The installed clipboard.
   */
  readonly useInMemoryClipboard: (this: void, options?: UseInMemoryClipboardOptions) => InMemoryClipboard;

  /**
   * Sets vault config values (`app.vault.setConfig`) until the returned
   * override's `restore()` (or `[Symbol.asyncDispose]`) runs, safe from a late
   * `vault.reloadConfig`.
   *
   * A bare `setConfig` can be undone. Obsidian saves it to `app.json` about
   * 1 s later, the file watcher then queues `vault.reloadConfig` (debounced by
   * 500 ms), and on a slow device that reload can read a value saved earlier
   * and overwrite the one set since. From 1.16.2 a reload leaves keys not saved
   * yet alone, but it still drops a saved value that another program has changed
   * in `app.json`. So this helper:
   *
   * 1. holds `vault.reloadConfig` off: it cancels a reload the debouncer has
   *    already queued, then shadows it with a function that does nothing,
   *    counting the calls in {@link VaultConfigOverride.heldReloadCount};
   * 2. records whether the vault carried each key, and its value;
   * 3. sets the values and awaits `vault.saveConfig()`, so the disk matches,
   *    and drops the debounced save `setConfig` queued.
   *
   * `restore()` puts each key back (deleting one the vault did not carry),
   * awaits `vault.saveConfig()`, and only then puts `reloadConfig` back, so a
   * reload let through later finds nothing on disk newer than memory. A config
   * change made on disk by something else while the override is installed is
   * not read until the next reload after `restore()`.
   *
   * The override stays installed across evaluations: keep it on a
   * {@link ContextId}'s `context`, or read it back with
   * {@link Lib.getVaultConfigOverride}, and restore it in a `finally` or an
   * `afterEach`. Installing a second one restores the first. For a flow inside
   * one evaluation, {@link Lib.withVaultConfig} does the restore itself.
   *
   * @param params - The config values to set.
   * @returns The installed override.
   */
  readonly useVaultConfig: (this: void, params: UseVaultConfigParams) => Promise<VaultConfigOverride>;

  /**
   * Polls a predicate until it becomes truthy, or rejects once a bounded
   * timeout elapses.
   *
   * Integration-test `evalInObsidian` callbacks routinely need to wait for an
   * asynchronous effect to settle (a view to open, a DOM node to appear, a
   * setting to apply). Because the callback is serialized via `toString()` and
   * cannot import modules, it can't reuse a library's
   * `retryWithTimeout` / `runWithTimeout`. This helper is the shared, injected
   * replacement for the per-closure poll loops consumers would otherwise
   * hand-roll.
   *
   * The `predicate` may be synchronous or asynchronous — it is awaited on every
   * poll. It is checked immediately, then re-checked every
   * `intervalInMilliseconds` until it returns truthy or `timeoutInMilliseconds`
   * elapses, at which point the returned {@link Promise} rejects (the error
   * includes `message` when provided).
   *
   * @param params - The predicate to poll plus optional timeout, interval, and
   *   timeout message.
   * @returns A {@link Promise} that resolves once the predicate is truthy.
   */
  readonly waitUntil: (this: void, params: WaitUntilParams) => Promise<void>;

  /**
   * Runs a callback with vault config values set by {@link Lib.useVaultConfig},
   * and restores them afterwards, whether the callback returned or threw.
   *
   * @typeParam T - The callback's result type.
   * @param params - The config values to set and the callback to run.
   * @returns The callback's result.
   */
  readonly withVaultConfig: <T>(this: void, params: WithVaultConfigParams<T>) => Promise<T>;
}

/**
 * The mouse button a trusted click presses, in Electron's `sendInputEvent`
 * spelling.
 */
export type MouseButton = 'left' | 'middle' | 'right';

/**
 * A point in a window's viewport, in web-contents DIP (CSS pixels).
 */
export interface MousePoint {
  /**
   * The x coordinate.
   */
  readonly x: number;

  /**
   * The y coordinate.
   */
  readonly y: number;
}

/**
 * Parameters for {@link Lib.moveMouse}.
 */
export interface MoveMouseParams {
  /**
   * The Obsidian window to move the pointer in: the main window or a popout.
   * Each Obsidian window is its own Electron web contents with its own pointer,
   * and the coordinates are in the named window's viewport.
   *
   * Mobile has no pointer to move, so {@link Lib.moveMouse} throws there
   * whatever this is.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;

  /**
   * The x coordinate (web-contents DIP) to move the pointer to.
   */
  readonly x: number;

  /**
   * The y coordinate (web-contents DIP) to move the pointer to.
   */
  readonly y: number;
}

/**
 * Parameters for {@link Lib.openSettingsTab}.
 */
export interface OpenSettingsTabParams {
  /**
   * The id of the settings tab to open — a plugin id for a plugin's own tab, or
   * a core tab id (`'editor'`, `'hotkeys'`, …).
   *
   * Required, because opening the modal without naming a tab renders **nothing**
   * on a harness-owned instance: the modal restores the last tab the profile
   * used, and an isolated profile has never opened one, so `activeTab` stays
   * `null` and no row is drawn. An unknown id is rejected immediately, listing
   * the ids that do exist.
   */
  readonly tabId: string;

  /**
   * The maximum time to wait for the modal to open and for the requested tab to
   * render its content.
   *
   * @default `5000`
   */
  readonly timeoutInMilliseconds?: number;
}

/**
 * Parameters for {@link Lib.pressKey}.
 */
export interface PressKeyParams {
  /**
   * The key to press, given as an Electron Accelerator key name — e.g.
   * `'Enter'`, `'Escape'`, `'Tab'`, `'Backspace'`, `'Delete'`, an arrow key
   * (`'Up'` / `'Down'` / `'Left'` / `'Right'`), or a printable character
   * (`'a'`, `'1'`). The produced character (when the key inserts text) is the
   * literal `key` value; case-correct text belongs to
   * {@link Lib.typeIntoEditor}, not a key-press primitive. A key held with
   * Ctrl, Cmd or Alt inserts nothing, except with Ctrl and Alt together, which
   * is AltGr.
   */
  readonly key: string;

  /**
   * The modifier keys to hold while the key is pressed, using Obsidian's
   * {@link Modifier} names (the same values as an Obsidian `Hotkey`). `'Mod'`
   * resolves per-platform (Cmd on macOS, Ctrl elsewhere); each is mapped to
   * Electron's lowercase `sendInputEvent` modifier name.
   *
   * @default `[]`
   */
  readonly modifiers?: readonly Modifier[];

  /**
   * The Obsidian window to press the key in: the main window or a popout. Pass
   * the window that owns the focused target, e.g. `leaf.view.containerEl.win`
   * for a popout leaf. Each Obsidian window is its own Electron web contents,
   * so the key goes to the DOM-focused element of the window named here,
   * whichever window the OS has focused, and never reaches another window.
   *
   * **On mobile** there are no popouts, so any window but the main one throws.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Parameters for {@link Lib.setComposition}.
 */
export interface SetCompositionParams {
  /**
   * Where the selection ends inside {@link SetCompositionParams.text}, in
   * UTF-16 code units.
   *
   * @default {@link SetCompositionParams.selectionStart} when it is given, else the end of the text
   */
  readonly selectionEnd?: number;

  /**
   * Where the selection starts inside {@link SetCompositionParams.text}, in
   * UTF-16 code units.
   *
   * @default {@link SetCompositionParams.selectionEnd} when it is given, else the end of the text
   */
  readonly selectionStart?: number;

  /**
   * The composition's text. It replaces the text of a composition already
   * open. An empty string cancels the composition.
   */
  readonly text: string;

  /**
   * The Obsidian window to compose in: the main window or a popout.
   *
   * **On mobile** there are no popouts, so any window but the main one throws.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Parameters for {@link Lib.typeIntoEditor}.
 */
export interface TypeIntoEditorParams {
  /**
   * The editor to type into. It is focused (with the caret moved to the end of
   * the document) before the keystrokes are injected.
   *
   * The keystrokes go to the window that owns the editor, so an editor in a
   * popout is typed into in that popout with no extra parameter.
   */
  readonly editor: Editor;

  /**
   * The text to type. Each code point is pressed via {@link Lib.pressKey}
   * (a trusted `keyDown` → `char` → `keyUp`), exactly as a real user typing.
   */
  readonly text: string;
}

/**
 * Parameters for {@link Lib.unhoverElement}.
 */
export interface UnhoverElementParams {
  /**
   * The element to move the pointer away from. The pointer is moved to a point
   * just outside its bounding box. This is a live renderer DOM node — the
   * callback runs in-renderer, so no cross-process serialization is needed
   * (same as {@link TypeIntoEditorParams.editor}).
   *
   * The move goes to the window that owns the element, so an element in a
   * popout is driven in that popout with no extra parameter.
   */
  readonly element: HTMLElement;
}

/**
 * Options for {@link Lib.useInMemoryClipboard}.
 */
export interface UseInMemoryClipboardOptions {
  /**
   * The absolute path of the file the clipboard holds when it is installed, as
   * after copying a file in the system's file manager. Only Electron's clipboard
   * hands it out, so it has no effect on mobile.
   *
   * @default no file
   */
  readonly filePath?: string;

  /**
   * The HTML the clipboard holds when it is installed.
   *
   * @default `''`
   */
  readonly html?: string;

  /**
   * The bytes of the PNG image the clipboard holds when it is installed.
   *
   * @default no image
   */
  readonly pngImage?: Uint8Array;

  /**
   * The text the clipboard holds when it is installed.
   *
   * @default `''`
   */
  readonly text?: string;

  /**
   * The Obsidian window whose clipboard to replace: the main window or a
   * popout. Each window has its own `navigator.clipboard`.
   *
   * @default the main window (`globalThis`)
   */
  readonly window?: Window;
}

/**
 * Parameters for {@link Lib.useVaultConfig}.
 */
export interface UseVaultConfigParams {
  /**
   * The config values to set, keyed by `app.vault.setConfig` key, such as
   * `{ spellcheck: true }`. A value of `undefined` deletes the key, which
   * puts Obsidian's default back.
   */
  readonly values: Readonly<GenericObject>;
}

/**
 * Vault config values installed by {@link Lib.useVaultConfig}.
 *
 * `[Symbol.asyncDispose]` runs {@link VaultConfigOverride.restore}. It is set
 * only where the renderer has `Symbol.asyncDispose` (Chromium 134 and later,
 * so Electron 35 and later), and a bundler that lowers `await using` puts its
 * helper outside the serialized callback, so prefer `try`/`finally` inside an
 * `evalInObsidian` callback.
 */
export interface VaultConfigOverride extends AsyncDisposable {
  /**
   * How many calls to `vault.reloadConfig` were held off so far.
   */
  readonly heldReloadCount: number;

  /**
   * Puts the vault's config values back, saves them, and lets
   * `vault.reloadConfig` through again. Calling it again returns the same
   * promise.
   */
  readonly restore: (this: void) => Promise<void>;

  /**
   * The values that were set.
   */
  readonly values: Readonly<GenericObject>;
}

/**
 * Parameters for {@link Lib.waitUntil}.
 */
export interface WaitUntilParams {
  /**
   * The polling interval between predicate checks.
   *
   * @default `50`
   */
  readonly intervalInMilliseconds?: number;

  /**
   * An optional detail appended to the timeout error message, describing what
   * was being waited for.
   */
  readonly message?: string;

  /**
   * The condition to wait for. Polled immediately, then on every interval until
   * it returns a truthy value. May be synchronous or asynchronous — it is
   * awaited on each poll.
   *
   * @returns Whether the awaited condition has been met.
   */
  readonly predicate: (this: void) => boolean | Promise<boolean>;

  /**
   * The maximum time to wait before rejecting.
   *
   * @default `5000`
   */
  readonly timeoutInMilliseconds?: number;
}

/**
 * Parameters for {@link Lib.withVaultConfig}.
 *
 * @typeParam T - The callback's result type.
 */
export interface WithVaultConfigParams<T> extends UseVaultConfigParams {
  /**
   * What to run while the values are set.
   *
   * @returns The result {@link Lib.withVaultConfig} resolves to.
   */
  readonly callback: (this: void) => Promise<T> | T;
}

/**
 * Evaluates a function inside the running Obsidian instance
 * via the active transport and returns the parsed result.
 *
 * The function receives an input object that includes `app`, `obsidianModule`,
 * `context`, and any additional `input` passed by the caller.
 * It is serialized via `toString()` and invoked as an IIFE.
 * The function must be self-contained — closures over local variables will not work.
 * Pass any needed values as `input` — they are JSON-serialized and deserialized on the Obsidian side.
 *
 * The result is `JSON.stringify`'d on the Obsidian side and parsed back.
 *
 * @param params - The parameters for the function to evaluate.
 * @returns A {@link Promise} that resolves to the return value of `callback`.
 */
export async function evalInObsidian<Input extends GenericObject, Result, TContextId extends ContextId<unknown> | undefined = undefined>(
  params: EvalInObsidianParams<Input, Result, TContextId>
): Promise<Result> {
  /**
   * Discriminated envelope returned by the registered `evalWrapper` from inside the Obsidian process.
   *
   * - `EvalErrorEnvelope` — `callback` threw; `value` is the serialized error.
   * - `EvalUndefinedEnvelope` — `callback` returned `undefined`.
   * - `EvalValueEnvelope` — `callback` returned a JSON-serializable value.
   */
  type EvalResultEnvelope =
    | EvalErrorEnvelope
    | EvalUndefinedEnvelope
    | EvalValueEnvelope;
  const { callback, contextId, input = {}, shouldSkipPreflightChecks = false, transport: transportOverride, vaultPath } = params;
  const cwd = vaultPath ?? getVaultPath() ?? process.cwd();

  // Check: Vault path exists on disk.
  if (vaultPath !== undefined && !existsSync(vaultPath)) {
    throw new Error(`Vault path does not exist: ${vaultPath}`);
  }

  const transport = transportOverride ?? await getOrCreateTransport(getTransportOptions());

  if (!shouldSkipPreflightChecks) {
    await transport.preflightCheck(cwd);
  }

  await ensureNamespaceBootstrapped(transport, cwd);

  const namespaceCallParams: GenerateNamespaceCallParams = {
    callback,
    input,
    ...(contextId !== undefined && { contextId: String(contextId) })
  };

  const expression = generateNamespaceCall(namespaceCallParams);

  const evalStartedAtInMilliseconds = Date.now();
  const resultString = await transport.evaluate(expression, { cwd });

  // The wrapper answers every closure with an envelope, an `undefined` result included, so no output means the
  // Page that ran it went away before it answered (AGENTS.md L90). Returning `undefined` here handed the test a
  // Value that failed later, naming nothing.
  if (resultString === '' || resultString === NO_OUTPUT) {
    const elapsedInMilliseconds = Date.now() - evalStartedAtInMilliseconds;
    const diagnosis = transport.describeLostEvalResult ? await transport.describeLostEvalResult(evalStartedAtInMilliseconds) : null;
    throw new EvalResultLostError({ diagnosis, elapsedInMilliseconds });
  }

  let envelope: EvalResultEnvelope;
  try {
    envelope = JSON.parse(resultString) as EvalResultEnvelope;
  } catch {
    throw new Error(`evalInObsidian: Obsidian returned non-JSON output: ${resultString}`);
  }

  if ('type' in envelope) {
    if (envelope.type === 'error') {
      // Rewrite bare-origin localhost stack frames like "(http://localhost/:915:32)"
      // so Vitest's source-map resolver won't extract "/" as the file path and crash
      // with EISDIR when it tries to readFileSync on the root directory.
      const sanitizedDetail = envelope.value
        .replaceAll(/\(https?:\/\/localhost\/:(?<line>\d)/g, '(obsidian-webview:$<line>');
      throw new Error(`evalInObsidian: Error inside Obsidian:\n${sanitizedDetail}`);
    }

    return undefined as Result;
  }

  return envelope.value as Result;
}
