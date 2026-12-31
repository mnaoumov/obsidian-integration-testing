/**
 * @file
 *
 * Bootstraps the `window.__obsidianIntegrationTesting` namespace in the
 * Obsidian process. Extracted to its own module to avoid dependency cycles
 * between `eval-in-obsidian.ts` and the transport modules.
 */

import type { ConfigItem } from '@obsidian-typings/obsidian-public-latest';
import type {
  App,
  Modifier,
  TFile
} from 'obsidian';

import type {
  ClickElementParams,
  ClickMouseParams,
  CommitCompositionParams,
  ComposeIntoEditorParams,
  CreateNoteParams,
  DragMouseParams,
  GetInMemoryClipboardOptions,
  HoverElementParams,
  InMemoryClipboard,
  MoveMouseParams,
  OpenSettingsTabParams,
  PressKeyParams,
  SetCompositionParams,
  TypeIntoEditorParams,
  UnhoverElementParams,
  UseInMemoryClipboardOptions,
  UseVaultConfigParams,
  VaultConfigOverride,
  WaitUntilParams,
  WithVaultConfigParams
} from '../eval/eval-in-obsidian.ts';
import type { GenerateFunctionCallParams } from '../eval/generate-function-call.ts';
import type {
  ObsidianTransport,
  TransportEvalOptions
} from '../transport/transport.ts';
import type { LibResolver } from './lib-registry.ts';
import type { OptionalPageStateHolder } from './page-state.ts';

import {
  MOBILE_INPUT_BINDING_NAME,
  MOBILE_INPUT_TIMEOUT_IN_MILLISECONDS
} from '../android/mobile-input.ts';
import { generateFunctionCall } from '../eval/generate-function-call.ts';
import {
  getBootstrapVersion,
  getRegisteredLibResolvers
} from './lib-registry.ts';

interface BootstrapNamespaceParams {
  /**
   * The name of the host-installed `Runtime.addBinding` function the mobile trusted-input path calls.
   *
   * Passed in as data because the bootstrap closure may not read outer scope (**L15**), so it cannot
   * import {@link MOBILE_INPUT_BINDING_NAME} directly.
   */
  readonly inputBindingName: string;

  /**
   * How long the mobile trusted-input path waits for the host to answer one request.
   */
  readonly inputTimeoutInMilliseconds: number;

  readonly libResolvers: LibResolver[];
  readonly version: string;
}

/**
 * Ensures the `window.__obsidianIntegrationTesting` namespace is bootstrapped
 * in the Obsidian process with the current library version.
 *
 * Performs a lightweight version check via the transport. If the namespace
 * doesn't exist or has a different version, sends the full bootstrap expression
 * to register all helper functions.
 *
 * @param transport - The transport to use for evaluation.
 * @param cwd - The working directory (vault path).
 * @param timeoutInMilliseconds - Optional per-eval timeout. Forwarded to both
 *   the version check and the bootstrap eval so a hung `obsidian eval` rejects
 *   instead of blocking the caller indefinitely.
 */
export async function ensureNamespaceBootstrapped(transport: ObsidianTransport, cwd: string, timeoutInMilliseconds?: number): Promise<void> {
  const evalOptions: TransportEvalOptions = {
    cwd,
    ...(timeoutInMilliseconds !== undefined && { timeoutInMilliseconds })
  };
  const bootstrapVersion = getBootstrapVersion();
  const versionJson = JSON.stringify(bootstrapVersion);
  const versionMatchJson = await transport.evaluate(
    `JSON.stringify(window.__obsidianIntegrationTesting?.version === ${versionJson})`,
    evalOptions
  );

  if (versionMatchJson === 'true') {
    return;
  }

  const bootstrapExpression = generateFunctionCall(bootstrapNamespace, {
    inputBindingName: MOBILE_INPUT_BINDING_NAME,
    inputTimeoutInMilliseconds: MOBILE_INPUT_TIMEOUT_IN_MILLISECONDS,
    libResolvers: [...getRegisteredLibResolvers()],
    version: bootstrapVersion
  });
  await transport.evaluate(bootstrapExpression, evalOptions);
}

/* v8 ignore start -- Serialized via toString() and executed inside the Obsidian process, not in Node. Covered by integration tests. */

/**
 * Bootstraps the `window.__obsidianIntegrationTesting` namespace with all
 * helper functions. Serialized via `toString()` and sent to Obsidian once
 * per library version.
 *
 * Preserves `contexts` across version upgrades so live {@link ContextId}
 * references survive.
 *
 * Must NOT reference any outer scope — it is serialized via `toString()`.
 *
 * @param bootstrapParams - The parameters including the library version.
 */
function bootstrapNamespace(bootstrapParams: GenerateFunctionCallParams<BootstrapNamespaceParams>): void {
  interface IntegrationTestingHolder {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Bootstrapping installs or replaces the window namespace.
    __obsidianIntegrationTesting: IntegrationTestingNamespaceState;
  }

  interface IntegrationTestingNamespaceState {
    readonly contexts: Record<string, Record<string, unknown>>;

    /**
     * The fixture record (L104): values a test or a probe plugin keeps on the page to read back later. The
     * harness empties it after every test, and a re-bootstrap keeps it, so a probe a plugin wrote before the
     * namespace was bootstrapped survives.
     */
    readonly fixtures: Record<string, unknown>;
    readonly libResolvers: LibResolver[];
    readonly obsidianModule?: unknown;

    /**
     * The harness's own page state: what a helper installs on the page and reads back in a later evaluation,
     * such as the in-memory clipboard or the parent-liveness socket. The harness keeps every page global of
     * its own here rather than as a top-level `window` property. Unlike `fixtures` it is not emptied after a
     * test, and a re-bootstrap keeps it, since some of it is set before the first bootstrap.
     */
    readonly state: Record<string, unknown>;
    readonly version: string;
  }

  interface IntegrationTestingNamespace extends IntegrationTestingNamespaceState {
    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: trivial — reads
     * `window.app`, which every closure already receives directly as its `app`
     * arg, so there is nothing general-purpose to share.
     */
    readonly app: App;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. It is the renderer half of
     * the mobile trusted-input channel's **exactly-once** guarantee (**L39**).
     *
     * CDP broadcasts `Runtime.bindingCalled` to **every** attached session, so every Node process
     * holding an input channel to this WebView services the same request — and each one injects the
     * full gesture. With two processes attached (a Vitest main process and its worker, which is the
     * ordinary consumer shape) one `clickElement` therefore arrived as TWO taps, and one `pressKey` as
     * two key presses. Measured 2026-09-10: two pids servicing request `id=1` in the same millisecond.
     *
     * The claim is made in the PAGE rather than in any host because the page is the only thing all the
     * hosts share. JavaScript is single-threaded, so two `Runtime.evaluate` calls racing for the same
     * id are serialized and exactly one sees `true`.
     *
     * A composition request's claim also carries the text of a composition the PAGE ended before the
     * request reached it. On Android the WebView can end a composition, committing its text, before the
     * harness commits it (**L88**). The host uses that text to send only what is still missing, so the text
     * does not land twice.
     *
     * @param id - The request id to claim.
     * @returns `false` for every caller after the first. The first gets `true`, or, for a composition
     * request after the page ended the harness's composition early, the text that composition committed.
     */
    readonly claimInput: (id: string) => boolean | string;

    /**
     * Empties the fixture record in place, so a reference a probe kept still reaches it.
     */
    readonly clearFixtures: () => void;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. It
     * owns the harness test window's lifecycle via Electron (`window.electronWindow`),
     * which is the harness's concern, not a general utility.
     */
    readonly destroyCurrentWindow: () => Promise<void>;

    /**
     * Synced with `@mnaoumov/obsidian-lib` (mirror `workspace.ts`) — see L17.
     */
    readonly ensureLayoutReady: () => Promise<void>;

    /**
     * Synced with `@mnaoumov/typescript-lib` (mirror `error.ts`) — see L17.
     */
    readonly errorToString: (error: unknown) => string;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. This
     * is the harness's own eval plumbing (builds the `lib` bag, resolves the
     * module, invokes the closure, envelopes the result) — meaningless outside
     * the harness.
     */
    readonly evalWrapper: (nsParams: EvalWrapperParams) => Promise<string>;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. It is
     * the harness's one-time bootstrap that resolves the `obsidian` module for
     * the process; closures obtain it directly via their `obsidianModule` arg.
     */
    readonly getObsidianModule: () => Promise<unknown>;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. Raw
     * Electron IPC (`window.electron.ipcRenderer.sendSync`) is a harness/transport
     * primitive, not a general-purpose helper.
     */
    readonly ipcSendSync: (nsParams: IpcSendSyncParams) => Promise<void>;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. It is
     * part of the harness's vault-path handshake with the Node side, not a
     * general utility.
     */
    readonly pollVaultBasePath: () => Promise<string>;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: transport-only. It is the renderer end of the
     * mobile trusted-input channel (**L39**) — the host calls it over CDP to answer a request this
     * closure is awaiting, so it is meaningless outside the harness.
     *
     * @param id - The request id being answered.
     * @param errorMessage - Why the injection failed, or `null` on success.
     */
    readonly resolveInput: (id: string, errorMessage: null | string) => void;

    /**
     * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib`: niche/trivial — a
     * one-line `localStorage.setItem` wrapper used only by the harness.
     */
    readonly setLocalStorageItem: (nsParams: SetLocalStorageItemParams) => Promise<void>;

    /**
     * The deliberate seam `@mnaoumov/obsidian-lib` reads on mobile — the one namespace member that exists for
     * another package rather than for the harness. Its **L17** mirror (`desktop-trusted-input.ts`) can
     * reach a trusted event on desktop by itself, but on mobile the injection has to come from the Node
     * side over the harness's CDP channel (**L39**), and `@mnaoumov/obsidian-lib` must never import this
     * package at runtime (its own peer-dependency rule). So it reads these off
     * `window.__obsidianIntegrationTesting` instead, declaring the shape locally.
     *
     * These are the **same function objects** `evalWrapper` puts in a closure's `lib` bag, not wrappers:
     * each already branches on `Platform.isMobileApp` internally, so the mobile semantics live in exactly one
     * place and one seam serves both platforms.
     */
    readonly trustedInput: TrustedInputHelpers;
  }

  // What a click aimed at an element's center would reach instead of it, and the point it was aimed at.
  interface CenterCover {
    readonly hitElement: Element | null;
    readonly x: number;
    readonly y: number;
  }

  // The element `clickElement` settled on, and the box whose center it clicks.
  interface ClickTarget {
    readonly element: HTMLElement;
    readonly rect: DOMRect;
  }

  // One lookup of the element to click. `problem` is empty when the element is in the document.
  interface ClickTargetLookup {
    readonly element: HTMLElement | null;
    readonly hint: string;
    readonly problem: string;
  }

  interface EvalWrapperParams {
    readonly callback: (functionArguments: Record<string, unknown>) => unknown;
    readonly contextId?: string;
    readonly input: Record<string, unknown>;
  }

  // The `*Like` views below are deliberately local, not `obsidian-typings`
  // types: each probes a member that `obsidian-typings` declares always-present
  // but that is absent at runtime on old Obsidian versions or during boot, so
  // the optional view is what lets the code detect its absence without a false
  // `no-unnecessary-condition`. A precise `obsidian-typings` type cannot
  // express that absence.
  //
  // Old Obsidian versions (e.g. 0.6.x) predate `getBasePath()` and expose only
  // the `basePath` property.
  interface FileSystemAdapterLike {
    readonly basePath?: string;
    readonly getBasePath?: () => string;
  }

  interface IpcSendSyncParams {
    readonly channel: string;
    readonly channelArguments: unknown[];
  }

  // Community-plugin API members that old Obsidian versions (e.g. 0.6.x) lack.
  // `obsidian-typings` declares them as always-present, so probe through this
  // optional-member view to detect their runtime absence without a false
  // `no-unnecessary-condition`.
  interface PluginsLike {
    readonly isEnabled?: () => boolean;
    readonly loadPlugin?: (id: string) => Promise<void>;
    readonly manifests?: unknown;
    readonly unloadPlugin?: (id: string) => Promise<void>;
  }

  interface SetLocalStorageItemParams {
    readonly key: string;
    readonly value: string;
  }

  // The shape of the `trustedInput` seam. Every member is one of the L17-synced helpers, exposed as the
  // same function object `evalWrapper` puts in a closure's `lib` bag.
  interface TrustedInputHelpers {
    readonly clickElement: (clickParams: ClickElementParams) => Promise<void>;
    readonly clickMouse: (clickParams: ClickMouseParams) => Promise<void>;
    readonly hoverElement: (hoverParams: HoverElementParams) => Promise<void>;
    readonly moveMouse: (moveParams: MoveMouseParams) => Promise<void>;
    readonly pressKey: (pressParams: PressKeyParams) => Promise<void>;
    readonly typeIntoEditor: (typeParams: TypeIntoEditorParams) => Promise<void>;
    readonly unhoverElement: (unhoverParams: UnhoverElementParams) => Promise<void>;
  }

  // `Vault.configDir` is declared always-present by `obsidian-typings`, but old
  // Obsidian versions (e.g. 0.9.10) leave it undefined at runtime. Probe through
  // this optional-member view so a `?? '.obsidian'` default is not flagged as an
  // unnecessary condition.
  interface VaultLike {
    // eslint-disable-next-line unicorn/name-replacements -- Structural mirror of Obsidian's own `Vault.configDir`; the name has to match for the probe to read it.
    readonly configDir?: string;
  }

  // `window.app` / `app.workspace` are declared always-present, but are transiently
  // undefined during boot and after an owned-window reload. Probe through these
  // optional-member views so the readiness check can guard them without a false
  // `no-unnecessary-condition`.
  interface WorkspaceLike {
    readonly layoutReady?: boolean;
  }

  interface AppLike {
    readonly workspace?: WorkspaceLike;
  }

  // `Editor.cm` is declared always-present as a CodeMirror 6 `EditorView`; the probe tolerates an editor
  // whose `cm` has no `dom`.
  interface EditorLike {
    readonly cm?: EditorViewLike;
  }

  interface EditorViewLike {
    readonly composing?: boolean;
    readonly dom?: Node;
  }

  type CurrentWebContents = ReturnType<Window['electron']['remote']['getCurrentWebContents']>;

  // The Electron modifier-key names `sendInputEvent` accepts (e.g. 'meta', 'control', 'shift', 'alt').
  // Derived from the web-contents type so it stays in sync with the Electron typings.
  type ElectronModifier = NonNullable<Parameters<CurrentWebContents['sendInputEvent']>[0]['modifiers']>[number];

  interface ObsidianModuleWithPlatform {
    readonly Platform: ObsidianPlatform;
  }

  interface ObsidianPlatform {
    readonly isMacOS: boolean;
    readonly isMobileApp: boolean;
  }

  /**
   * A trusted-input request handed to the host over the `Runtime.addBinding` channel.
   *
   * Structurally identical to `MobileInputRequest` in `mobile-input.ts`, redeclared here because this
   * closure is serialized via `toString()` and cannot import (**L15**). The two are one wire format; change
   * them together.
   */
  type MobileInputRequest = MobileCommitCompositionInputRequest | MobileKeyInputRequest | MobilePointerInputRequest | MobileSetCompositionInputRequest;

  interface MobileCommitCompositionInputRequest {
    readonly kind: 'commitComposition';
    readonly text: string;
  }

  interface MobileSetCompositionInputRequest {
    readonly kind: 'setComposition';
    readonly selectionEnd: number;
    readonly selectionStart: number;
    readonly text: string;
  }

  interface MobileKeyInputRequest {
    readonly key: string;
    readonly kind: 'key';
    readonly modifiers: readonly string[];
  }

  interface MobilePointerInputRequest {
    readonly holdInMilliseconds?: number;
    readonly kind: 'longPress' | 'tap';
    readonly modifiers: readonly string[];
    readonly x: number;
    readonly y: number;
  }

  interface PendingInput {
    readonly reject: (error: Error) => void;
    readonly resolve: () => void;
  }

  // What the page did while one mobile composition request was being injected (L88).
  interface CompositionFlight {
    // The texts of compositions the page ended after the claim and before the injection's own input.
    readonly endedTexts: string[];
    // The `inputType` of every `beforeinput` while the request was being injected.
    readonly inputTypes: Set<string>;
    readonly kind: 'commitComposition' | 'setComposition';
  }

  // The argument of Electron's `clipboard.write`, as far as the in-memory clipboard keeps it.
  interface ElectronClipboardData {
    readonly html?: string;
    readonly image?: NativeImageLike;
    readonly text?: string;
  }

  // The part of `require('electron')` the in-memory clipboard reaches.
  interface ElectronModuleLike {
    readonly clipboard?: object;
    readonly nativeImage: NativeImageModuleLike;
    readonly remote?: ElectronRemoteLike;
  }

  // The part of `electron.remote` the in-memory clipboard reaches.
  interface ElectronRemoteLike {
    readonly clipboard?: object;
  }

  // A window, with the `require` Obsidian Desktop gives it.
  interface InMemoryClipboardHolderWindow extends Window {
    readonly ClipboardItem: typeof ClipboardItem;
    readonly require?: (id: string) => unknown;
  }

  // One write to an in-memory clipboard. It replaces everything the clipboard held.
  interface InMemoryClipboardEntry {
    readonly html?: string;
    readonly pngImage?: Uint8Array;
    readonly text?: string;
  }

  // What an in-memory clipboard holds.
  interface InMemoryClipboardState {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: each write clears it.
    filePath: null | string;
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: each write replaces it.
    html: string;
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: each write replaces it.
    pngImage: null | Uint8Array<ArrayBuffer>;
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: each write replaces it.
    text: string;
    readonly writtenTexts: string[];
  }

  // The part of Electron's `NativeImage` the in-memory clipboard calls.
  interface NativeImageLike {
    readonly toPNG: () => Uint8Array;
  }

  // The part of Electron's `nativeImage` module the in-memory clipboard calls.
  interface NativeImageModuleLike {
    readonly createEmpty: () => NativeImageLike;
    readonly createFromBuffer: (buffer: Uint8Array) => NativeImageLike;
  }

  // The members of the harness page state this bootstrap installs.
  interface PageState {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: the installed clipboard is set and deleted here.
    inMemoryClipboard?: InMemoryClipboard;
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable: the installed override is set and deleted here.
    vaultConfigOverride?: VaultConfigOverride;
  }

  // A method the in-memory clipboard (or the vault config override) shadowed, and the own property that
  // Was there before, if any.
  interface SavedClipboardMethod {
    readonly descriptor: PropertyDescriptor | undefined;
    readonly name: string;
    readonly target: object;
  }

  /**
   * Delay (in ms) before invoking `electronWindow.destroy()` so the eval that
   * triggered the call has time to return its result to the caller. Without
   * it the renderer dies before the IPC reply ships, the caller waits for the
   * full eval timeout, and stale `BrowserWindow` entries pile up.
   */
  const DESTROY_DELAY_IN_MILLISECONDS = 50;

  /**
   * Interval (in ms) between polls while waiting for a trusted input event to
   * take effect (the editor document updates, or an element's `:hover` state
   * flips). Shared by every trusted-input helper.
   */
  const INPUT_POLL_INTERVAL_IN_MILLISECONDS = 50;

  /**
   * Maximum time (in ms) to wait for a trusted input event to take effect
   * before giving up (the expected outcome when the input is rejected — e.g. a
   * read-only editor, or a pointer move that never lands on the element).
   */
  const INPUT_TIMEOUT_IN_MILLISECONDS = 5000;

  /**
   * How long (in ms) a mobile long-press waits, after the host reports the gesture done, for the
   * `contextmenu` it should have produced. The event is dispatched while the touch is still held, so it is
   * normally already in by then; this only covers the renderer running the host's answer ahead of it.
   */
  const LONG_PRESS_CONTEXT_MENU_GRACE_IN_MILLISECONDS = 1000;

  /**
   * The hold (in ms) of the second long press mobile `clickElement({ button: 'right' })` makes when Android
   * took the first one (the host's default 1500ms hold) for a tap. A one-core guest under load can run its
   * UI thread late by more than the first hold's margin over the recognizer's timeout; this one leaves
   * about 3.5s of margin, and the two presses together stay well inside the 30s eval cap.
   */
  const LONG_PRESS_RETRY_HOLD_IN_MILLISECONDS = 4000;

  /**
   * The mouse-compatibility events Chromium derives from a TAP. A recognized long press produces none of
   * them, so swallowing them while a long press runs only ever cancels a press Android took for a tap.
   */
  const TAP_COMPATIBILITY_EVENT_TYPES = ['mousedown', 'mouseup', 'click'] as const;

  /**
   * Default maximum time (in ms) {@link openSettingsTab} waits for the settings
   * modal to open and for the requested tab to render, when the caller does not
   * override it.
   */
  const SETTINGS_TAB_TIMEOUT_IN_MILLISECONDS = 5000;

  /**
   * Default interval (in ms) between {@link waitUntil} predicate checks when the
   * caller does not override it.
   */
  const WAIT_UNTIL_POLL_INTERVAL_IN_MILLISECONDS = 50;

  /**
   * Default maximum time (in ms) {@link waitUntil} waits for its predicate to
   * become truthy before rejecting, when the caller does not override it.
   */
  const WAIT_UNTIL_TIMEOUT_IN_MILLISECONDS = 5000;

  /**
   * How many times {@link createNote} rewrites a note whose content did not
   * reach the filesystem before giving up.
   *
   * The Android emulator loses roughly 1 write in 110, so a single repair
   * already makes a lost note astronomically unlikely; the extra attempts cost
   * nothing when nothing is lost, and the cap is what keeps a genuinely broken
   * write from being retried forever instead of failing with a readable error.
   */
  const CREATE_NOTE_REPAIR_ATTEMPT_COUNT = 3;

  /**
   * How many times a mobile composition request is sent before a page that keeps ending the composition
   * mid-request is reported rather than repaired again (L88).
   */
  const COMPOSITION_REPAIR_ATTEMPT_COUNT = 3;

  /**
   * Prefix used by {@link errorToString}'s nested-error separator lines, matching
   * the `    at` prefix of a V8 stack-trace frame so the separators blend into
   * the surrounding stack. Kept identical to `@mnaoumov/typescript-lib`'s `errorToString`.
   */
  const STACK_TRACE_PREFIX = '    at';

  // eslint-disable-next-line no-restricted-syntax -- Approved double cast: `__obsidianIntegrationTesting` is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
  const holder = globalThis as unknown as Partial<IntegrationTestingHolder>;
  const existingContexts = holder.__obsidianIntegrationTesting?.contexts ?? {};
  // A probe plugin may have created the namespace holding only `fixtures` before the first bootstrap (L104).
  const existingFixtures = holder.__obsidianIntegrationTesting?.fixtures ?? {};
  const existingObsidianModule = holder.__obsidianIntegrationTesting?.obsidianModule;
  // Helpers that run without a bootstrap (the parent-liveness watchdog, the Android write-loss guard) set
  // Page state before the first one, so it is carried over like `fixtures`.
  const existingState = holder.__obsidianIntegrationTesting?.state ?? {};
  // Warn at most once per bootstrap that `obsidianModule` is `null` on this version.
  let hasWarnedMissingObsidianModule = false;
  // The resolution in flight, so concurrent first calls share one temporary plugin.
  let pendingObsidianModule: Promise<unknown> | undefined;

  // In-flight mobile input requests, keyed by request id, awaiting the host's answer via `resolveInput`.
  const pendingInputs = new Map<string, PendingInput>();
  let nextInputId = 0;

  // Request ids already claimed by some host, so a second attached host does not inject the gesture a
  // second time — see `claimInput`. Ids are monotonic within a page, so this only grows as fast as the
  // run drives input, and it dies with the page.
  const claimedInputIds = new Set<string>();

  // Each composition request in flight, so `claimInput` can tell a composition request apart and the
  // requester can read what the page did while it was injected.
  const compositionFlights = new Map<string, CompositionFlight>();
  // The composition request between its claim and its answer, whose events the listeners record.
  let activeCompositionFlight: CompositionFlight | null = null;
  // Whether a composition the harness opened is still open, as far as the harness knows.
  let isHarnessCompositionOpen = false;
  // The text of a harness composition the page ended before the harness committed it (L88).
  let earlyEndedCompositionText: null | string = null;
  let areCompositionListenersInstalled = false;

  const ns: IntegrationTestingNamespace = {
    get app() {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- `app` getter reads `window.app` which is set by Obsidian.
      return globalThis.app;
    },

    claimInput(this: IntegrationTestingNamespace, id: string): boolean | string {
      if (claimedInputIds.has(id)) {
        return false;
      }

      claimedInputIds.add(id);
      const compositionFlight = compositionFlights.get(id);
      if (compositionFlight === undefined) {
        return true;
      }

      const endedText = earlyEndedCompositionText;
      earlyEndedCompositionText = null;
      // From here on a `compositionend` is the injection's own: a commit ends the composition by design.
      isHarnessCompositionOpen = compositionFlight.kind === 'setComposition';
      activeCompositionFlight = compositionFlight;
      return endedText ?? true;
    },

    clearFixtures(this: IntegrationTestingNamespace): void {
      for (const key of Object.keys(this.fixtures)) {
        Reflect.deleteProperty(this.fixtures, key);
      }
    },

    contexts: existingContexts,

    async destroyCurrentWindow(this: IntegrationTestingNamespace): Promise<void> {
      await this.ensureLayoutReady();
      await sleep(0);
      const electronWindow = globalThis.electronWindow;
      globalThis.setTimeout(() => {
        electronWindow.destroy();
      }, DESTROY_DELAY_IN_MILLISECONDS);
    },

    async ensureLayoutReady(this: IntegrationTestingNamespace): Promise<void> {
      await new Promise<void>((resolve) => {
        this.app.workspace.onLayoutReady(resolve);
      });
    },

    errorToString(this: IntegrationTestingNamespace, error: unknown): string {
      return errorToStringImpl(error);
    },

    async evalWrapper(this: IntegrationTestingNamespace, params): Promise<string> {
      // `getObsidianModule` turns community plugins on itself, since its temp-plugin
      // trick needs them, so every closure runs with restricted mode off.
      const obsidianModule = await this.getObsidianModule();
      // Avoid `??=`: old Obsidian's Chromium (e.g. 0.6.x on Chromium 80) predates
      // ES2021 logical-assignment and cannot parse it in this serialized bootstrap.
      let context: Record<string, unknown> = {};
      if (params.contextId) {
        const existingContext = this.contexts[params.contextId];
        if (existingContext) {
          context = existingContext;
        } else {
          this.contexts[params.contextId] = context;
        }
      }
      // The injected `lib` bag: base helpers from the harness, then providers on top.
      // Resolvers run in-renderer (they read renderer globals a provider published).
      // Rebuilding per eval keeps `lib` fresh and tolerant of a late-loaded provider.
      const lib = {
        clickElement,
        clickMouse,
        commitComposition,
        composeIntoEditor,
        createNote,
        dragMouse,
        getInMemoryClipboard,
        getVaultConfigOverride,
        hoverElement,
        moveMouse,
        openSettingsTab,
        pressKey,
        setComposition,
        typeIntoEditor,
        unhoverElement,
        useInMemoryClipboard,
        useVaultConfig,
        waitUntil,
        withVaultConfig
      };
      for (const resolveLib of this.libResolvers) {
        Object.assign(lib, resolveLib());
      }
      const fullArguments = { ...params.input, app: this.app, context, fixtures: this.fixtures, lib, obsidianModule };
      try {
        const result = await params.callback(fullArguments);
        return result === undefined ? JSON.stringify({ type: 'undefined' }) : JSON.stringify({ value: result });
      } catch (evalError) {
        return JSON.stringify({ type: 'error', value: this.errorToString(evalError) });
      }
    },

    fixtures: existingFixtures,

    async getObsidianModule(this: IntegrationTestingNamespace): Promise<unknown> {
      if (this.obsidianModule) {
        return this.obsidianModule;
      }

      // Several early `evalInObsidian` calls can arrive before the first resolution
      // finishes; they share it rather than each loading a temporary plugin. Not
      // `??=`: this bootstrap must parse on Chromium 80 (Obsidian 0.6.x).
      const pending = pendingObsidianModule ?? loadObsidianModule(this).finally(() => {
        pendingObsidianModule = undefined;
      });
      pendingObsidianModule = pending;
      return await pending;
    },
    async ipcSendSync(this: IntegrationTestingNamespace, params): Promise<void> {
      await this.ensureLayoutReady();
      globalThis.electron.ipcRenderer.sendSync(params.channel, ...params.channelArguments);
    },

    libResolvers: bootstrapParams.libResolvers,

    obsidianModule: existingObsidianModule,

    async pollVaultBasePath(this: IntegrationTestingNamespace): Promise<string> {
      // `window.app`, its `workspace`, and layout can all be transiently
      // unavailable during boot or right after an owned-window reload, and old
      // Obsidian predates `Workspace.onLayoutReady`. This runs inside the transport's
      // readiness poll, which retries on throw, so check `window.app` FIRST and bail
      // cleanly until it, its workspace, and layout are all ready — never dereference
      // an undefined `window.app`.
      // eslint-disable-next-line no-restricted-syntax -- window.app/workspace are runtime-optional during boot.
      const app = this.app as unknown as AppLike | undefined;
      if (!app?.workspace) {
        throw new Error('Owned vault is not ready yet (window.app/workspace not initialized).');
      }
      // Old Obsidian predates `Workspace.onLayoutReady` but has `layoutReady === true`
      // by the time a window is up; only wait via `ensureLayoutReady` when it is not
      // yet ready (modern versions early in boot), so the missing method is never hit.
      if (!app.workspace.layoutReady) {
        await this.ensureLayoutReady();
      }

      // eslint-disable-next-line no-restricted-syntax -- DataAdapter is actually FileSystemAdapter at runtime on desktop.
      const adapter = this.app.vault.adapter as unknown as FileSystemAdapterLike;
      // Old Obsidian versions (e.g. 0.6.x) predate the `getBasePath()` method but
      // expose the `basePath` property; the method exists from ~0.9.20 onward.
      const basePath = adapter.getBasePath ? adapter.getBasePath() : (adapter.basePath ?? '');
      return JSON.stringify(basePath);
    },

    resolveInput(this: IntegrationTestingNamespace, id: string, errorMessage: null | string): void {
      const pending = pendingInputs.get(id);
      if (!pending) {
        return;
      }

      pendingInputs.delete(id);
      // The injection is over, so later events are no longer this request's.
      if (activeCompositionFlight !== null && activeCompositionFlight === compositionFlights.get(id)) {
        activeCompositionFlight = null;
      }

      if (errorMessage === null) {
        pending.resolve();
        return;
      }

      pending.reject(new Error(errorMessage));
    },

    async setLocalStorageItem(this: IntegrationTestingNamespace, params): Promise<void> {
      await this.ensureLayoutReady();
      localStorage.setItem(params.key, params.value);
    },

    state: existingState,

    // The same function objects `evalWrapper` puts in a closure's `lib` bag — deliberately not re-derived
    // and not wrapped, so `@mnaoumov/obsidian-lib` gets exactly the harness's behavior on both platforms.
    trustedInput: {
      clickElement,
      clickMouse,
      hoverElement,
      moveMouse,
      pressKey,
      typeIntoEditor,
      unhoverElement
    },

    version: bootstrapParams.version
  };

  // eslint-disable-next-line no-restricted-syntax -- Approved double cast: `__obsidianIntegrationTesting` is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
  (globalThis as unknown as Partial<IntegrationTestingHolder>).__obsidianIntegrationTesting = ns;

  async function typeIntoEditor(typeParams: TypeIntoEditorParams): Promise<void> {
    const { editor, text } = typeParams;
    const valueBeforeTyping = editor.getValue();
    const targetWindow = getEditorWindow(editor);

    await focusEditorAtEnd(editor);

    // Typing is pressing each character key in turn: `pressKey` injects the same trusted
    // `keyDown` -> `char` -> `keyUp` a real user produces — text lands only if the editor holds focus.
    for (const char of text) {
      await pressKey({ key: char, window: targetWindow });
    }

    // Poll until the document reflects the input or the timeout elapses, instead of a fixed settle.
    const startTime = Date.now();
    while (editor.getValue() === valueBeforeTyping && Date.now() - startTime < INPUT_TIMEOUT_IN_MILLISECONDS) {
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }
  }

  async function focusEditorAtEnd(editor: TypeIntoEditorParams['editor']): Promise<void> {
    const FOCUS_SETTLE_DELAY_IN_MILLISECONDS = 300;

    // Focus the editor and place the caret at the end of the document.
    editor.focus();
    const lastLine = editor.lastLine();
    editor.setCursor(lastLine, editor.getLine(lastLine).length);

    // Let any focus trap (a `setTimeout(0)` re-focus) fire before typing, so stolen focus is detected.
    await sleep(FOCUS_SETTLE_DELAY_IN_MILLISECONDS);
  }

  /*
   * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib` (L17), and left out of the `trustedInput` seam,
   * like `dragMouse`: a composition is driven to make it observable to a test.
   */
  async function composeIntoEditor(composeParams: ComposeIntoEditorParams): Promise<void> {
    const { chunking = 'word', editor, shouldFailOnUnchangedDocument = false, text } = composeParams;
    const valueBeforeComposing = editor.getValue();
    const targetWindow = getEditorWindow(editor);
    // eslint-disable-next-line no-restricted-syntax -- Approved double cast: probes an optional-member view of `Editor.cm`, as `getEditorWindow` does.
    const editorView = (editor as unknown as EditorLike).cm;

    await focusEditorAtEnd(editor);

    // A word's trailing whitespace belongs to its commit, the way a keyboard commits a word with its space.
    const chunks = text.match(chunking === 'character' ? /./gsu : /\S+\s*|\s+/gu) ?? [];

    for (const chunk of chunks) {
      const composedText = chunk.trimEnd() || chunk;
      let prefix = '';
      for (const char of composedText) {
        prefix += char;
        await setComposition({ text: prefix, window: targetWindow });
      }

      await commitComposition({ text: chunk, window: targetWindow });

      // CodeMirror leaves `composing` set briefly after the commit, and a next chunk started inside that
      // window would be read as the same composition.
      const commitTime = Date.now();
      while (editorView?.composing && Date.now() - commitTime < INPUT_TIMEOUT_IN_MILLISECONDS) {
        await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
      }
    }

    // Silent on timeout by default, like `typeIntoEditor`: a read-only editor rejecting the text is an expected outcome.
    const startTime = Date.now();
    while (editor.getValue() === valueBeforeComposing && Date.now() - startTime < INPUT_TIMEOUT_IN_MILLISECONDS) {
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }

    if (!shouldFailOnUnchangedDocument || text === '' || editor.getValue() !== valueBeforeComposing) {
      return;
    }

    const activeElement = targetWindow.document.activeElement;
    const activeElementDescription = activeElement ? `${activeElement.tagName.toLowerCase()}${activeElement.className ? `.${activeElement.className}` : ''}` : 'none';
    throw new Error(
      `composeIntoEditor: the document was unchanged ${String(INPUT_TIMEOUT_IN_MILLISECONDS)} ms after composing ${JSON.stringify(text)}. The editor has focus: ${String(editor.hasFocus())}; the active element: ${activeElementDescription}.`
    );
  }

  async function setComposition(compositionParams: SetCompositionParams): Promise<void> {
    const { text } = compositionParams;
    const selectionEnd = compositionParams.selectionEnd ?? compositionParams.selectionStart ?? text.length;
    const selectionStart = compositionParams.selectionStart ?? selectionEnd;
    const targetWindow = compositionParams.window;

    if (checkIsMobile()) {
      assertMainWindowOnMobile('setComposition', targetWindow);
      await setCompositionOnMobile({ kind: 'setComposition', selectionEnd, selectionStart, text });
      return;
    }

    await sendDesktopInputCommand(targetWindow, 'Input.imeSetComposition', { selectionEnd, selectionStart, text });
  }

  async function commitComposition(compositionParams: CommitCompositionParams): Promise<void> {
    const { text } = compositionParams;
    const targetWindow = compositionParams.window;

    if (checkIsMobile()) {
      assertMainWindowOnMobile('commitComposition', targetWindow);
      await commitCompositionOnMobile(text);
      return;
    }

    await sendDesktopInputCommand(targetWindow, 'Input.insertText', { text });
  }

  /*
   * Electron's `sendInputEvent` has no IME event, so a composition goes through the window's own debugger.
   * It attaches per command and leaves a debugger someone else attached alone. Going through the target
   * window's web contents, as the other helpers do, also aims a composition at a popout correctly.
   */
  async function sendDesktopInputCommand(targetWindow: undefined | Window, method: string, commandParams: Record<string, unknown>): Promise<void> {
    const CDP_PROTOCOL_VERSION = '1.3';

    const webContentsDebugger = getTargetWebContents(targetWindow).debugger;
    const shouldAttach = !webContentsDebugger.isAttached();
    if (shouldAttach) {
      webContentsDebugger.attach(CDP_PROTOCOL_VERSION);
    }

    try {
      await webContentsDebugger.sendCommand(method, commandParams);
    } finally {
      if (shouldAttach) {
        webContentsDebugger.detach();
      }
    }
  }

  // True when this closure is running in Obsidian Mobile rather than the Electron desktop app.
  // `isMobileApp`, not `isMobile`: `app.emulateMobile(true)` sets `isMobile` on the desktop app, where the
  // input still goes through Electron and there is no WebView channel to hand it to (**L96**).
  // Reading `Platform` off the resolved obsidian module is safe here: `evalWrapper` always resolves that
  // module before any callback can run, which is the same guarantee `toElectronModifiers` relies on.
  function checkIsMobile(): boolean {
    return (ns.obsidianModule as ObsidianModuleWithPlatform).Platform.isMobileApp;
  }

  // Hands one trusted-input request to the host and waits for it to be injected.
  //
  // Mobile has no in-renderer route to a trusted event at all — `dispatchEvent` and `element.click()` are
  // `isTrusted === false` by spec — so the injection has to happen from the Node side, over a CDP
  // connection independent of the Appium session that is currently blocked awaiting this very closure
  // (see L39). `bindingName` is a host-installed global; calling it delivers the request, and the host
  // answers by calling `ns.resolveInput`.
  async function requestHostInput(request: MobileInputRequest): Promise<CompositionFlight | null> {
    const bindingName = bootstrapParams.inputBindingName;
    // eslint-disable-next-line no-restricted-syntax -- Approved cast: the binding is installed by the host at runtime via `Runtime.addBinding`, so it cannot be declared on `Window`.
    const binding = (globalThis as unknown as Record<string, unknown>)[bindingName] as ((payload: string) => void) | undefined;
    if (typeof binding !== 'function') {
      throw new TypeError(
        `Trusted input is unavailable: the host has not installed the \`${bindingName}\` channel. `
          + 'On mobile these helpers require the obsidian-integration-testing Appium transport.'
      );
    }

    nextInputId++;
    const id = String(nextInputId);
    let compositionFlight: CompositionFlight | null = null;
    if (request.kind === 'commitComposition' || request.kind === 'setComposition') {
      ensureCompositionListeners();
      compositionFlight = { endedTexts: [], inputTypes: new Set<string>(), kind: request.kind };
      compositionFlights.set(id, compositionFlight);
    }

    try {
      await sendHostInput(id, binding, request);
    } finally {
      if (activeCompositionFlight !== null && activeCompositionFlight === compositionFlight) {
        activeCompositionFlight = null;
      }

      compositionFlights.delete(id);
    }

    return compositionFlight;
  }

  async function sendHostInput(id: string, binding: (payload: string) => void, request: MobileInputRequest): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      pendingInputs.set(id, { reject, resolve });
      globalThis.setTimeout(() => {
        if (!pendingInputs.has(id)) {
          return;
        }

        pendingInputs.delete(id);
        reject(new Error(`The host did not service the trusted input request within ${String(bootstrapParams.inputTimeoutInMilliseconds)}ms.`));
      }, bootstrapParams.inputTimeoutInMilliseconds);

      binding(JSON.stringify({ id, request }));
    });
  }

  // Records a harness composition the page ends on its own. On Android the WebView can end a composition,
  // committing its text, before the harness commits it (L88). Measured on `obsidian_test` (2026-11-09):
  // CodeMirror ended 3 of 6 compositions 40 ms to 1.8 s after they opened. An end before a request's claim
  // is handed to the host, which then sends only what is still missing. An end between the claim and the
  // injection is recorded on the request's flight, and the requester repairs the document. Without either,
  // the composed text landed twice.
  function ensureCompositionListeners(): void {
    if (areCompositionListenersInstalled) {
      return;
    }

    areCompositionListenersInstalled = true;
    globalThis.addEventListener('beforeinput', ($event: InputEvent) => {
      if (activeCompositionFlight === null) {
        return;
      }

      activeCompositionFlight.inputTypes.add($event.inputType);
    }, { capture: true });

    globalThis.addEventListener('compositionend', ($event: CompositionEvent) => {
      if (activeCompositionFlight !== null && !activeCompositionFlight.inputTypes.has('insertCompositionText')) {
        activeCompositionFlight.endedTexts.push($event.data);
        return;
      }

      if (!isHarnessCompositionOpen) {
        return;
      }

      isHarnessCompositionOpen = false;
      earlyEndedCompositionText = $event.data;
    }, { capture: true });
  }

  // Runs on mobile only, so `Array.prototype.at` is safe here despite L26.
  function readLastEndedText(flight: CompositionFlight | null): null | string {
    return flight === null ? null : flight.endedTexts.at(-1) ?? null;
  }

  // Deletes a text just before the caret on mobile, one trusted Backspace per grapheme.
  async function deleteBeforeCaretOnMobile(text: string): Promise<void> {
    const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
    for (const _grapheme of graphemes) {
      await requestHostInput({ key: 'Backspace', kind: 'key', modifiers: [] });
    }
  }

  // Commits on mobile, repairing a commit the page doubled by ending the composition after the claim (L88).
  async function commitCompositionOnMobile(text: string): Promise<void> {
    for (let attempt = 1; attempt <= COMPOSITION_REPAIR_ATTEMPT_COUNT; attempt++) {
      const flight = await requestHostInput({ kind: 'commitComposition', text });
      const endedText = readLastEndedText(flight);
      if (endedText === null || !flight?.inputTypes.has('insertText')) {
        return;
      }

      if (attempt >= COMPOSITION_REPAIR_ATTEMPT_COUNT) {
        throw new Error(
          `commitComposition: the page ended the composition while the commit was being sent, ${String(attempt)} times in a row, `
            + `so ${JSON.stringify(endedText)} and ${JSON.stringify(text)} both landed.`
        );
      }

      // The ended composition committed `endedText`, and the commit then inserted `text` after it.
      await deleteBeforeCaretOnMobile(endedText + text);
    }

    // Unreachable: the last attempt either returns or throws.
  }

  // Sets a composition on mobile, repairing one the page split by ending the old composition after the claim (L88).
  async function setCompositionOnMobile(request: MobileSetCompositionInputRequest): Promise<void> {
    for (let attempt = 1; attempt <= COMPOSITION_REPAIR_ATTEMPT_COUNT; attempt++) {
      const flight = await requestHostInput(request);
      const endedText = readLastEndedText(flight);
      if (endedText === null) {
        return;
      }

      if (attempt >= COMPOSITION_REPAIR_ATTEMPT_COUNT) {
        throw new Error(
          `setComposition: the page ended the composition while the next one was being sent, ${String(attempt)} times in a row, `
            + `so ${JSON.stringify(endedText)} stayed in the document before ${JSON.stringify(request.text)}.`
        );
      }

      // The old composition committed `endedText`, and a new one holding `request.text` opened after it.
      await commitCompositionOnMobile(request.text);
      await deleteBeforeCaretOnMobile(endedText + request.text);
    }

    // Unreachable: the last attempt either returns or throws.
  }

  // A pointer helper that has no touch analog is a hard error, never a silent no-op: `:hover` does not
  // exist on touch, so a test that "hovered" and then asserted would pass while exercising nothing —
  // exactly the false-confidence failure the trusted-input work exists to end.
  // eslint-disable-next-line unicorn/consistent-function-scoping -- It cannot move to the outer scope: this whole function is serialized via `toString()` and may not reference anything outside itself (L15).
  function throwUnsupportedOnMobile(helperName: string): never {
    throw new Error(
      `\`${helperName}\` has no meaning on mobile: touch input has no hover state. `
        + 'Branch on `Platform.isDesktopApp`, or drive the element with `clickElement` instead.'
    );
  }

  // Describes an element for an error message: its tag and classes, which is what a reader greps for.
  function describeElement(element: Element | null): string {
    const classNames = [...(element?.classList ?? [])].map((className) => `.${className}`).join('');
    const suffix = classNames ? ` ${classNames}` : '';
    return element ? `<${element.tagName.toLowerCase()}${suffix}>` : 'nothing';
  }

  // The finite animations and transitions now moving the element or any ancestor of it. An infinite one (a
  // spinner) never ends, so waiting on it would only ever time out, and it is left out.
  function getMovingAnimations(element: Element): Animation[] {
    return typeof document.getAnimations === 'function'
      ? document.getAnimations().filter((animation) => {
        const effect = animation.effect;
        const isActive = animation.playState === 'running' || animation.pending;
        const isOnElementOrAncestor = effect instanceof KeyframeEffect && effect.target instanceof Element
          && checkIsShadowIncludingInclusiveAncestor(effect.target, element);
        return isActive && isOnElementOrAncestor && effect.getComputedTiming().endTime !== Infinity;
      })
      : [];
  }

  // `Node.contains` stops at a shadow root, so a host sliding in would not count as moving an element inside
  // its shadow tree. This walks up through each shadow root to its host, the ancestry the layout follows.
  function checkIsShadowIncludingInclusiveAncestor(ancestor: Node, node: Node): boolean {
    let current: Node | null = node;
    while (current) {
      if (current === ancestor) {
        return true;
      }

      current = current instanceof ShadowRoot ? current.host : current.parentNode;
    }

    return false;
  }

  /*
   * Looks the element to click up, once per poll. A getter is asked again every time, so an element the app
   * rendered anew since the last poll is found again. A plain element cannot come back once its replacement
   * is in the document, so its hint names the getter.
   */
  function lookUpClickTarget(source: ClickElementParams['element']): ClickTargetLookup {
    const isGetter = typeof source === 'function';
    const element = isGetter ? source() : source;
    if (!element) {
      return { element: null, hint: '', problem: 'its getter found no element' };
    }

    if (element.isConnected) {
      return { element, hint: '', problem: '' };
    }

    return isGetter
      ? {
        element,
        hint: 'The getter has to look the element up on every call, not return one that was found before.',
        problem: 'the element its getter returned is not in the document'
      }
      : {
        element,
        hint: 'It was removed, or rendered anew after it was looked up. Pass a getter, `element: () => HTMLElement | null`, to look it up again on every poll.',
        problem: 'it is not in the document'
      };
  }

  function describeMissedClick(lookup: ClickTargetLookup, verb: string): string {
    const target = lookup.element ? describeElement(lookup.element) : 'its target';
    return `\`clickElement\` did not ${verb} ${target}: ${lookup.problem}, still after ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms. ${lookup.hint}`.trimEnd();
  }

  /*
   * Waits until the element is in the document and nothing is moving it, so a mobile tap lands where the
   * element will be rather than where it was. The tap is injected from the host and reaches the page ~1 s
   * after this returns, which is long enough for a sliding modal to carry its controls away from the point
   * that was read.
   *
   * The signal is the ANIMATIONS, not the rect. Measured on the `obsidian_test` emulator (2026-09-24):
   * Obsidian Mobile opens a modal at `translateY(115px)` with a `transform` transition that reports
   * `running` while the box does not move at all — for ~100 ms normally, and for over 1.5 s on the first
   * modal after a boot. A rule of "the rect has held still" is satisfied throughout that hold, at the wrong
   * point. The rect is still required to hold across two reads, for layout that moves without animating.
   */
  async function waitForElementToSettle(source: ClickElementParams['element']): Promise<ClickTarget> {
    const startTime = Date.now();
    let previousElement: HTMLElement | null = null;
    let previousRectKey = '';

    for (;;) {
      const lookup = lookUpClickTarget(source);
      const { element } = lookup;
      if (!element || lookup.problem) {
        if (Date.now() - startTime >= INPUT_TIMEOUT_IN_MILLISECONDS) {
          throw new Error(describeMissedClick(lookup, 'tap'));
        }

        previousElement = null;
        await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
        continue;
      }

      const rect = element.getBoundingClientRect();
      const rectKey = `${String(rect.left)},${String(rect.top)},${String(rect.width)},${String(rect.height)}`;
      const movingAnimations = getMovingAnimations(element);

      if (movingAnimations.length === 0 && element === previousElement && rectKey === previousRectKey) {
        return { element, rect };
      }

      if (Date.now() - startTime >= INPUT_TIMEOUT_IN_MILLISECONDS) {
        const reasons = movingAnimations.map((animation) => {
          const effect = animation.effect as KeyframeEffect;
          let name = 'animation';
          if (animation instanceof CSSTransition) {
            name = `transition of \`${animation.transitionProperty}\``;
          } else if (animation instanceof CSSAnimation) {
            name = `animation \`${animation.animationName}\``;
          }
          return `a ${name} on ${describeElement(effect.target)}`;
        });
        const cause = reasons.length > 0 ? `${reasons.join(', ')} was running` : 'its box kept changing, or it kept being rendered anew';
        throw new Error(
          `\`clickElement\` did not tap ${describeElement(element)}: it was still moving after ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms (${cause}). `
            + 'A tap aimed at it now would land where it used to be.'
        );
      }

      previousElement = element;
      previousRectKey = rectKey;
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }
  }

  /*
   * What a pointer event aimed at the element's center would reach instead of the element, or `null` when
   * that point belongs to the element (or something inside it). A trusted event goes to whatever is on top,
   * so a covered element would otherwise have its cover clicked instead — `.modal-bg`, say, which closes the
   * modal — while `clickElement` resolved as though it had clicked.
   *
   * The hit test is asked of the element's OWN tree. `document.elementFromPoint` retargets a hit inside a
   * shadow root to the shadow host, which the element does not contain, so every shadow-DOM target used to
   * be refused however unobstructed it was. A `ShadowRoot` answers `elementFromPoint` retargeted to its own
   * tree instead, and a light-DOM cover over the host is still not inside the element, so it still refuses.
   * Outside a shadow root the question goes to the element's own document, never the main window's: a
   * popout element sits in the popout's viewport.
   */
  function findCenterCover(element: HTMLElement, rect: DOMRect): CenterCover | null {
    const CENTER_DIVISOR = 2;
    const x = rect.left + rect.width / CENTER_DIVISOR;
    const y = rect.top + rect.height / CENTER_DIVISOR;
    const root = element.getRootNode();
    const hitElement = (root instanceof ShadowRoot ? root : element.ownerDocument).elementFromPoint(x, y);
    return hitElement && element.contains(hitElement) ? null : { hitElement, x, y };
  }

  function describeCenterCover(element: HTMLElement, cover: CenterCover, verb: string): string {
    return `\`clickElement\` did not ${verb} ${describeElement(element)}: the point at its center (${String(Math.round(cover.x))}, ${String(Math.round(cover.y))}) belongs to `
      + `${describeElement(cover.hitElement)}, so the ${verb} would land there instead. `
      + `Wait until the element is on top, or use \`clickMouse\` to ${verb} that point deliberately.`;
  }

  // Mobile refuses at once, because `waitForElementToSettle` has already waited for the element to stop moving.
  function assertCenterHitsElement(element: HTMLElement, rect: DOMRect): void {
    const cover = findCenterCover(element, rect);
    if (cover) {
      throw new Error(describeCenterCover(element, cover, 'tap'));
    }
  }

  /*
   * The desktop counterpart of the mobile settle-and-hit-test. Waits, for at most
   * `INPUT_TIMEOUT_IN_MILLISECONDS`, until the element is in the document, its center is inside its
   * window's viewport and belongs to the element, and its box has held still across two reads, then returns
   * the element and that box. A center outside the viewport is scrolled into view first (`scrollIntoView`,
   * centered): a trusted click there reaches nothing of the element at all. Past the bound it throws, naming what was wrong and, for a covered center, what
   * covers it.
   *
   * Desktop used to click the center blindly. On a 1024x800 Linux runner a settings row below the visible
   * part of a dialog took the click on the `.modal-bg` backdrop, the focus stayed in the search box, and the
   * test failed five seconds later on a save that never happened, far from the cause. `clickMouse` stays the
   * blind click, for a point meant to be clicked whatever is on top of it.
   */
  async function waitForCenterToBeOwn(source: ClickElementParams['element']): Promise<ClickTarget> {
    const CENTER_DIVISOR = 2;
    const startTime = Date.now();
    let previousElement: HTMLElement | null = null;
    let previousRectKey = '';
    let hasScrolled = false;

    for (;;) {
      const lookup = lookUpClickTarget(source);
      const { element } = lookup;
      if (!element || lookup.problem) {
        if (Date.now() - startTime >= INPUT_TIMEOUT_IN_MILLISECONDS) {
          throw new Error(describeMissedClick(lookup, 'click'));
        }

        previousElement = null;
        await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
        continue;
      }

      const targetWindow = getElementWindow(element);
      const rect = element.getBoundingClientRect();
      const rectKey = `${String(rect.left)},${String(rect.top)},${String(rect.width)},${String(rect.height)}`;
      const x = rect.left + rect.width / CENTER_DIVISOR;
      const y = rect.top + rect.height / CENTER_DIVISOR;
      let problem = '';
      let cover: CenterCover | null = null;

      if (rect.width === 0 || rect.height === 0) {
        problem = 'it has no box (it is hidden, for example with `display: none`, or has no size)';
      } else if (x < 0 || y < 0 || x >= targetWindow.innerWidth || y >= targetWindow.innerHeight) {
        problem = `the point at its center (${String(Math.round(x))}, ${String(Math.round(y))}) is outside its window's `
          + `${String(targetWindow.innerWidth)}x${String(targetWindow.innerHeight)} viewport${hasScrolled ? ', even after scrolling it into view' : ''}`;
        element.scrollIntoView({ block: 'center', inline: 'center' });
        hasScrolled = true;
      } else {
        cover = findCenterCover(element, rect);
        if (!cover && (element !== previousElement || rectKey !== previousRectKey)) {
          problem = 'its box kept changing, or it kept being rendered anew';
        }
      }

      if (!cover && !problem) {
        return { element, rect };
      }

      if (Date.now() - startTime >= INPUT_TIMEOUT_IN_MILLISECONDS) {
        throw new Error(
          cover
            ? `${describeCenterCover(element, cover, 'click')} It was still covered after ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms.`
            : `\`clickElement\` did not click ${describeElement(element)}: ${problem}, still after ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms, `
              + 'so a click at its center would not reach it. Use `clickMouse` to click a point deliberately, whatever is there.'
        );
      }

      previousElement = element;
      previousRectKey = rectKey;
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }
  }

  /*
   * The Electron web contents trusted input is injected into. Every Obsidian window, the main one and each
   * popout, is its own web contents, and `remote.getCurrentWebContents()` answers for the window whose
   * `electron` bridge it is called through. So asking the TARGET window's own bridge is what aims the input
   * there; asking the main window's always delivered it to the main window, whatever the caller meant.
   * Measured on Obsidian 1.14: a popout's `electron.remote.getCurrentWebContents()` is the popout's (id 2
   * beside the main window's 1), and a key sent through it fires `keydown` in the popout only.
   */
  function getTargetWebContents(targetWindow: undefined | Window): CurrentWebContents {
    if (targetWindow === undefined || checkIsMainWindow(targetWindow)) {
      return globalThis.electron.remote.getCurrentWebContents();
    }

    const { electron } = targetWindow as Partial<Pick<Window, 'electron'>>;
    if (!electron) {
      throw new Error(
        'Trusted input cannot reach this window: it has no Electron bridge (`window.electron`). '
          + 'Pass an Obsidian window, the main one or a popout (`leaf.view.containerEl.win`), not an iframe\'s.'
      );
    }

    return electron.remote.getCurrentWebContents();
  }

  function checkIsMainWindow(targetWindow: Window): boolean {
    return targetWindow === getMainWindow();
  }

  function getMainWindow(): Window {
    // eslint-disable-next-line no-restricted-syntax -- Approved double cast: `globalThis` IS the main window in the renderer; the cast only gives it the `Window` type.
    return globalThis as unknown as Window;
  }

  // The window that owns an element, which is the window its viewport coordinates belong to.
  function getElementWindow(element: Element): Window {
    return element.ownerDocument.defaultView ?? getMainWindow();
  }

  // The window that owns an editor's DOM, so typing into an editor in a popout goes to that popout.
  // `cm` is declared always-present, but a pre-CodeMirror-6 editor has no `dom` on it, and every Obsidian
  // that old predates popouts, so the main window is the right answer there.
  function getEditorWindow(editor: TypeIntoEditorParams['editor']): Window {
    // eslint-disable-next-line no-restricted-syntax -- Approved double cast: probes an optional-member view of `Editor.cm`, which old versions lack in this shape.
    const editorDom = (editor as unknown as EditorLike).cm?.dom;
    return editorDom?.ownerDocument?.defaultView ?? getMainWindow();
  }

  // Obsidian Mobile has no popout windows, so a window other than the main one names somewhere the input
  // cannot go. Delivering it to the main window instead would be the silent misdirection this parameter
  // exists to end.
  function assertMainWindowOnMobile(helperName: string, targetWindow: undefined | Window): void {
    if (targetWindow === undefined || checkIsMainWindow(targetWindow)) {
      return;
    }

    throw new Error(
      `\`${helperName}\` was given a window other than the main one, and Obsidian Mobile has no popout windows. `
        + 'Omit `window` on mobile.'
    );
  }

  // Maps Obsidian's `Modifier` names to Electron's lowercase `sendInputEvent` modifier names.
  // Names 'Meta', 'Alt', 'Shift' lowercase directly; 'Ctrl' -> 'control'; 'Mod' resolves per-platform.
  // Shared by every trusted-input helper, so a key press and a click cannot disagree on `'Mod'`.
  function toElectronModifiers(modifiers: readonly Modifier[]): ElectronModifier[] {
    // 'Mod' is Obsidian's platform-agnostic modifier: Cmd (meta) on macOS, Ctrl elsewhere.
    // Reading `Platform.isMacOS` off the resolved obsidian module is safe here:
    // `evalWrapper` always resolves that module before any callback can run.
    const isMacOS = (ns.obsidianModule as ObsidianModuleWithPlatform).Platform.isMacOS;

    return modifiers.map((modifier): ElectronModifier => {
      switch (modifier) {
        case 'Alt': {
          return 'alt';
        }
        case 'Ctrl': {
          return 'control';
        }
        case 'Meta': {
          return 'meta';
        }
        case 'Mod': {
          return isMacOS ? 'meta' : 'control';
        }
        case 'Shift': {
          return 'shift';
        }
        default: {
          // Exhaustiveness guard: adding a `Modifier` member without a case above becomes a compile error.
          const unknownModifier: never = modifier;
          throw new Error(`Unknown modifier: ${String(unknownModifier)}`);
        }
      }
    });
  }

  async function clickMouse(clickParams: ClickMouseParams): Promise<void> {
    const SINGLE_CLICK_COUNT = 1;

    const { button = 'left', modifiers = [], x, y } = clickParams;
    const targetWindow = clickParams.window;

    const electronModifiers = toElectronModifiers(modifiers);
    const roundedX = Math.round(x);
    const roundedY = Math.round(y);

    if (checkIsMobile()) {
      assertMainWindowOnMobile('clickMouse', targetWindow);

      // Touch has no buttons. A left click is a tap; a right click is the long-press that opens Obsidian
      // Mobile's context menu, so it is hidden behind the same name rather than a separate helper. A
      // middle click has no gesture at all, and inventing one would be worse than saying so.
      if (button === 'middle') {
        throw new Error('`clickMouse({ button: \'middle\' })` has no meaning on mobile: touch input has no middle button.');
      }

      await requestHostInput({
        kind: button === 'right' ? 'longPress' : 'tap',
        modifiers: electronModifiers,
        x: roundedX,
        y: roundedY
      });
      return;
    }

    const webContents = getTargetWebContents(targetWindow);

    // A trusted click is mouseMove -> mouseDown -> mouseUp at one point.
    // Chromium synthesizes the `click` (or `contextmenu`) DOM event from that sequence.
    // The leading move is what puts the pointer over the hit-test target before the button goes down.
    webContents.sendInputEvent({ modifiers: electronModifiers, type: 'mouseMove', x: roundedX, y: roundedY });
    webContents.sendInputEvent({
      button,
      clickCount: SINGLE_CLICK_COUNT,
      modifiers: electronModifiers,
      type: 'mouseDown',
      x: roundedX,
      y: roundedY
    });
    webContents.sendInputEvent({
      button,
      clickCount: SINGLE_CLICK_COUNT,
      modifiers: electronModifiers,
      type: 'mouseUp',
      x: roundedX,
      y: roundedY
    });
  }

  /*
   * Intentionally NOT mirrored in `@mnaoumov/obsidian-lib` (L17), for the reason `openSettingsTab` is not:
   * a drag is driven to make a gesture observable to a test, and no production code has a reason to
   * import it. It is therefore also left out of the `trustedInput` seam, which carries the synced set only.
   */
  async function dragMouse(dragParams: DragMouseParams): Promise<void> {
    const DEFAULT_STEP_COUNT = 10;
    const SINGLE_CLICK_COUNT = 1;

    const { button = 'left', from, modifiers = [], steps = DEFAULT_STEP_COUNT, to } = dragParams;
    const targetWindow = dragParams.window ?? getMainWindow();

    if (checkIsMobile()) {
      throw new Error(
        '`dragMouse` is not supported on mobile: it injects mouse events, and Obsidian Mobile has only touch input. '
          + 'Branch on `Platform.isDesktopApp`.'
      );
    }

    if (!Number.isSafeInteger(steps) || steps < 1) {
      throw new Error(`\`dragMouse\` needs a whole number of steps of at least 1, got ${String(steps)}.`);
    }

    const webContents = getTargetWebContents(targetWindow);
    const electronModifiers = toElectronModifiers(modifiers);
    // A move with no `*ButtonDown` modifier reports `buttons === 0`, which a drag handler reads as the
    // button having been released: Electron takes the held button from the modifiers, not from `button`.
    const heldModifiers: ElectronModifier[] = [...electronModifiers, `${button}ButtonDown` as const];
    const fromX = Math.round(from.x);
    const fromY = Math.round(from.y);
    const toX = Math.round(to.x);
    const toY = Math.round(to.y);

    // One frame between events, so Chromium does not coalesce the moves into one and a handler that works
    // per frame sees the path. The window is off-screen, never minimized (L15), so its frames keep coming.
    async function nextFrame(): Promise<void> {
      await new Promise<void>((resolve) => {
        targetWindow.requestAnimationFrame(() => {
          resolve();
        });
      });
    }

    webContents.sendInputEvent({ modifiers: electronModifiers, type: 'mouseMove', x: fromX, y: fromY });
    webContents.sendInputEvent({
      button,
      clickCount: SINGLE_CLICK_COUNT,
      modifiers: electronModifiers,
      type: 'mouseDown',
      x: fromX,
      y: fromY
    });

    for (let step = 1; step <= steps; step++) {
      await nextFrame();
      const fraction = step / steps;
      webContents.sendInputEvent({
        modifiers: heldModifiers,
        type: 'mouseMove',
        x: Math.round(fromX + (toX - fromX) * fraction),
        y: Math.round(fromY + (toY - fromY) * fraction)
      });
    }

    await nextFrame();
    webContents.sendInputEvent({
      button,
      clickCount: SINGLE_CLICK_COUNT,
      modifiers: electronModifiers,
      type: 'mouseUp',
      x: toX,
      y: toY
    });
  }

  async function clickElement(clickParams: ClickElementParams): Promise<void> {
    const CENTER_DIVISOR = 2;

    const { button = 'left', modifiers = [] } = clickParams;

    // Viewport coords equal web-contents DIP coords for the full-window `BrowserWindow`, and equal CDP's
    // page coordinates in the mobile WebView — so neither path needs a device-pixel conversion.
    const { element, rect } = checkIsMobile()
      ? await waitForElementToSettle(clickParams.element)
      : await waitForCenterToBeOwn(clickParams.element);
    if (checkIsMobile()) {
      assertCenterHitsElement(element, rect);
    }

    // The rect is in the viewport of the window that owns the element, so the click goes to that window.
    const targetWindow = getElementWindow(element);

    const centerX = rect.left + rect.width / CENTER_DIVISOR;
    const centerY = rect.top + rect.height / CENTER_DIVISOR;

    if (checkIsMobile() && button === 'right') {
      assertMainWindowOnMobile('clickElement', targetWindow);
      const electronModifiers = toElectronModifiers(modifiers);
      await longPressAndExpectContextMenu(element, targetWindow, async (holdInMilliseconds) => {
        await requestHostInput({
          ...(holdInMilliseconds !== undefined && { holdInMilliseconds }),
          kind: 'longPress',
          modifiers: electronModifiers,
          x: Math.round(centerX),
          y: Math.round(centerY)
        });
      });
      return;
    }

    await clickMouse({
      button,
      modifiers,
      window: targetWindow,
      x: centerX,
      y: centerY
    });
  }

  /*
   * Runs a mobile long-press and refuses to report it as done unless a `contextmenu` followed. Android's
   * gesture recognizer decides whether a held touch is a long press, and when it decides otherwise the
   * page sees a plain tap. On a one-core guest under load that happens often enough to fail a suite twice
   * in a row (a Reading-view link, 2026-11-04), so the press is made safe to repeat and is repeated once:
   *
   * 1. While the presses run, the trusted `mousedown` / `mouseup` / `click` a tap derives are swallowed in
   *    the capture phase. A recognized long press produces none of them, so this cancels exactly the tap a
   *    misread press would have been: a link is not followed, a file is not opened.
   * 2. A press answered by a click, or by nothing within the grace, is made again with a longer hold.
   * 3. Only when the second press fails too does it throw, saying what each press produced.
   *
   * Both listeners sit on the window in the capture phase, ahead of any handler that stops propagation.
   */
  async function longPressAndExpectContextMenu(
    element: HTMLElement,
    targetWindow: Window,
    longPress: (holdInMilliseconds: number | undefined) => Promise<void>
  ): Promise<void> {
    const state = { contextMenuCount: 0, tapCount: 0 };
    function contextMenuListener(): void {
      state.contextMenuCount++;
    }

    function tapListener($event: Event): void {
      if (!$event.isTrusted) {
        return;
      }

      $event.preventDefault();
      $event.stopImmediatePropagation();
      if ($event.type === 'click') {
        state.tapCount++;
      }
    }

    const holds = [undefined, LONG_PRESS_RETRY_HOLD_IN_MILLISECONDS];
    const outcomes: string[] = [];

    targetWindow.addEventListener('contextmenu', contextMenuListener, { capture: true });
    for (const type of TAP_COMPATIBILITY_EVENT_TYPES) {
      targetWindow.addEventListener(type, tapListener, { capture: true });
    }

    try {
      for (const holdInMilliseconds of holds) {
        const tapCountBefore = state.tapCount;
        // A gesture the host failed to inject keeps its own error; only the missing `contextmenu` is reported here.
        await longPress(holdInMilliseconds);
        try {
          await waitUntil({
            intervalInMilliseconds: INPUT_POLL_INTERVAL_IN_MILLISECONDS,
            predicate: () => state.contextMenuCount > 0 || state.tapCount > tapCountBefore,
            timeoutInMilliseconds: LONG_PRESS_CONTEXT_MENU_GRACE_IN_MILLISECONDS
          });
        } catch {
          // Neither a `contextmenu` nor a tap within the grace: recorded below, and pressed again.
        }

        if (state.contextMenuCount > 0) {
          return;
        }

        const holdLabel = `${String(holdInMilliseconds ?? 'default')} ms hold`;
        outcomes.push(state.tapCount > tapCountBefore ? `${holdLabel}: taken for a tap (its click was swallowed)` : `${holdLabel}: nothing`);
      }

      throw new Error(
        `\`clickElement({ button: 'right' })\` long-pressed ${describeElement(element)} ${String(holds.length)} times, but no \`contextmenu\` followed: `
          + `${outcomes.join('; ')}. Android took the gesture for a tap, and no context menu opened. The taps' mouse events were swallowed, `
          + 'so the page did not act on them.'
      );
    } finally {
      targetWindow.removeEventListener('contextmenu', contextMenuListener, { capture: true });
      for (const type of TAP_COMPATIBILITY_EVENT_TYPES) {
        targetWindow.removeEventListener(type, tapListener, { capture: true });
      }
    }
  }

  /**
   * Presses Enter into a CodeMirror editor on mobile, so it inserts exactly one line break (L14).
   *
   * CDP delivers the press as `RawKeyDown` then `Char`. CodeMirror's Android path lets the `keydown` through
   * and acts on the next frame: when the DOM changed it reads the change, and when it did not it dispatches
   * an Enter of its own, an untrusted `keydown`. On a starved guest that frame can run between the two
   * halves, so CodeMirror's Enter lands first and the `Char`'s native line break is then read as a second
   * Enter. That doubled one press in five on a one-core guest. So while the press is in flight, a trusted
   * `keypress` that arrives after CodeMirror's own Enter has its default prevented, which cancels the
   * native line break; in the usual order the `keypress` comes first and nothing is touched.
   *
   * @param electronModifiers - The modifiers, already resolved.
   */
  async function pressCodeMirrorEnterOnMobile(electronModifiers: readonly string[]): Promise<void> {
    const KEY_LISTENER_OPTIONS = { capture: true } as const;
    let hasDispatchedOwnEnter = false;
    function keydownListener($event: KeyboardEvent): void {
      if (!$event.isTrusted && $event.key === 'Enter') {
        hasDispatchedOwnEnter = true;
      }
    }
    function keypressListener($event: KeyboardEvent): void {
      if ($event.isTrusted && $event.key === 'Enter' && hasDispatchedOwnEnter) {
        $event.preventDefault();
      }
    }
    globalThis.addEventListener('keydown', keydownListener, KEY_LISTENER_OPTIONS);
    globalThis.addEventListener('keypress', keypressListener, KEY_LISTENER_OPTIONS);
    try {
      await requestHostInput({ key: 'Enter', kind: 'key', modifiers: electronModifiers });
      // The `Char` half can still be queued when the host's command returns; two frames let it arrive.
      await nextAnimationFrame();
      await nextAnimationFrame();
    } finally {
      globalThis.removeEventListener('keydown', keydownListener, KEY_LISTENER_OPTIONS);
      globalThis.removeEventListener('keypress', keypressListener, KEY_LISTENER_OPTIONS);
    }
  }

  async function nextAnimationFrame(): Promise<void> {
    await new Promise<void>((resolve) => {
      globalThis.requestAnimationFrame(() => {
        resolve();
      });
    });
  }

  /**
   * Checks whether a desktop key press carries a `char` event (L14).
   *
   * Chromium inserts the text of a `char` whatever modifiers it carries, so a `char` sent with Ctrl+A types
   * an `a` whenever nothing handles the `keydown`. Ctrl, Cmd and Alt each turn a key into a shortcut; Ctrl
   * and Alt together are AltGr, which does make text. Enter keeps its `char` under every modifier: it is what
   * fires `keypress` and activates a focused button. The Android twin is `checkHasText` in `mobile-input.ts`.
   *
   * @param key - The Electron key name.
   * @param electronModifiers - The modifiers, already resolved.
   * @returns Whether to send the `char` event.
   */
  function checkHasCharEvent(key: string, electronModifiers: readonly ElectronModifier[]): boolean {
    const isEnter = key === 'Enter' || key === 'Return';
    const isAltGrOrPlain = !electronModifiers.includes('meta') && electronModifiers.includes('control') === electronModifiers.includes('alt');
    return isEnter || isAltGrOrPlain;
  }

  async function pressKey(pressParams: PressKeyParams): Promise<void> {
    const { key, modifiers = [] } = pressParams;
    const targetWindow = pressParams.window;

    const electronModifiers = toElectronModifiers(modifiers);

    if (checkIsMobile()) {
      assertMainWindowOnMobile('pressKey', targetWindow);
      const focusedElement = document.activeElement;
      if (key === 'Enter' && focusedElement instanceof Element && focusedElement.closest('.cm-content') !== null) {
        await pressCodeMirrorEnterOnMobile(electronModifiers);
        return;
      }
      await requestHostInput({ key, kind: 'key', modifiers: electronModifiers });
      return;
    }

    const webContents = getTargetWebContents(targetWindow);

    // A trusted key press is keyDown -> char -> keyUp: keyDown fires `keydown`, char fires
    // `keypress`/`beforeinput`/`input`, keyUp fires `keyup` — the full real key pipeline. A press that
    // makes no text has no char, as on a real keyboard.
    webContents.sendInputEvent({ keyCode: key, modifiers: electronModifiers, type: 'keyDown' });
    if (checkHasCharEvent(key, electronModifiers)) {
      webContents.sendInputEvent({ keyCode: key, modifiers: electronModifiers, type: 'char' });
    }
    webContents.sendInputEvent({ keyCode: key, modifiers: electronModifiers, type: 'keyUp' });
  }

  async function hoverElement(hoverParams: HoverElementParams): Promise<void> {
    const CENTER_DIVISOR = 2;

    const { element } = hoverParams;

    if (checkIsMobile()) {
      throwUnsupportedOnMobile('hoverElement');
    }

    // Viewport coords equal web-contents DIP coords for the full-window `BrowserWindow`.
    const rect = element.getBoundingClientRect();
    await moveMouse({
      window: getElementWindow(element),
      x: rect.left + rect.width / CENTER_DIVISOR,
      y: rect.top + rect.height / CENTER_DIVISOR
    });

    // Poll until the real `:hover` state has actually taken, instead of a fixed settle.
    const startTime = Date.now();
    while (!element.matches(':hover') && Date.now() - startTime < INPUT_TIMEOUT_IN_MILLISECONDS) {
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }

    if (!element.matches(':hover')) {
      throw new Error(
        `The pointer was moved to the center of the element, but it never matched \`:hover\` within ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms. `
          + 'Most often the center belongs to something on top of the element, or the element moved after its box was read.'
      );
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- Async to match its mobile-capable siblings and to keep one `Promise<void>` shape across the trusted-input set; the desktop body is genuinely synchronous.
  async function moveMouse(moveParams: MoveMouseParams): Promise<void> {
    if (checkIsMobile()) {
      throwUnsupportedOnMobile('moveMouse');
    }

    const webContents = getTargetWebContents(moveParams.window);
    webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(moveParams.x), y: Math.round(moveParams.y) });
  }

  async function unhoverElement(unhoverParams: UnhoverElementParams): Promise<void> {
    const CENTER_DIVISOR = 2;
    const OUTSIDE_OFFSET_IN_PIXELS = 1;

    const { element } = unhoverParams;

    if (checkIsMobile()) {
      throwUnsupportedOnMobile('unhoverElement');
    }

    /*
     * Move to a point just outside the element's box. When flush against the viewport's left edge, use just
     * past the right edge. A full-viewport-width element should use `moveMouse` directly instead.
     *
     * The edge is SNAPPED away from the box before the offset is applied, and that is the whole correctness
     * of this function. A layout box rarely lands on a whole pixel, and `moveMouse` rounds — so subtracting
     * one from a fractional left edge rounds straight back onto the element's own pixel column and the
     * pointer never leaves. Measured on a bar whose `left` was 859.796875: the plain `left - 1` becomes 859
     * and `:hover` never clears, while `Math.floor(left) - 1` becomes 858 and it clears in 26 ms. Snapping
     * first means the offset is a whole pixel of real clearance instead of whatever the fraction leaves.
     */
    const rect = element.getBoundingClientRect();
    const x = rect.left >= OUTSIDE_OFFSET_IN_PIXELS
      ? Math.floor(rect.left) - OUTSIDE_OFFSET_IN_PIXELS
      : Math.ceil(rect.right) + OUTSIDE_OFFSET_IN_PIXELS;
    const y = rect.top + rect.height / CENTER_DIVISOR;
    await moveMouse({ window: getElementWindow(element), x, y });

    // Poll until the real `:hover` state has actually cleared, instead of a fixed settle.
    const startTime = Date.now();
    while (element.matches(':hover') && Date.now() - startTime < INPUT_TIMEOUT_IN_MILLISECONDS) {
      await sleep(INPUT_POLL_INTERVAL_IN_MILLISECONDS);
    }

    if (element.matches(':hover')) {
      throw new Error(
        `The pointer was moved outside the element's box, but it still matched \`:hover\` after ${String(INPUT_TIMEOUT_IN_MILLISECONDS)}ms. `
          + 'An element that spans the full viewport has no point outside its box to move to — use `moveMouse` to a known empty coordinate instead.'
      );
    }
  }

  async function createNote(noteParams: CreateNoteParams): Promise<TFile> {
    const { content, path } = noteParams;

    const file = await ns.app.vault.create(path, content);

    // Read the file back rather than trusting `file.stat`. `stat` is precisely
    // the field that lies here: on a lost write it reports the full byte count
    // while the filesystem holds zero bytes.
    for (let attempt = 0; attempt <= CREATE_NOTE_REPAIR_ATTEMPT_COUNT; attempt++) {
      const actualContent = await ns.app.vault.read(file);
      if (actualContent === content) {
        return file;
      }

      if (attempt === CREATE_NOTE_REPAIR_ATTEMPT_COUNT) {
        throw new Error(
          `createNote could not write "${path}": expected ${String(content.length)} characters, `
            + `the vault holds ${String(actualContent.length)} after ${String(CREATE_NOTE_REPAIR_ATTEMPT_COUNT)} repair attempts.`
        );
      }

      // A rewrite of the same content lands correctly — measured. This is the
      // whole workaround.
      await ns.app.vault.modify(file, content);
    }

    // Unreachable: the loop either returns or throws on its last iteration.
    throw new Error(`createNote could not write "${path}".`);
  }

  async function openSettingsTab(openParams: OpenSettingsTabParams): Promise<string[]> {
    const { tabId, timeoutInMilliseconds = SETTINGS_TAB_TIMEOUT_IN_MILLISECONDS } = openParams;

    const setting = ns.app.setting;

    /*
     * A FALLBACK for a vault that does not carry the harness's `settingsPopoutWindow: false` default —
     * And it MUST happen before `open()`.
     *
     * With the default in place `open()` attaches `containerEl` to this document itself, and this branch
     * Never fires (measured, `owned-instance-worker-attach.integration.test.ts`). Without it Obsidian
     * Ships the key `true`, `shouldUsePopout()` returns it, and `open()` puts the modal in a SECOND
     * Electron window instead — leaving this document with nothing while returning without throwing.
     * Pre-attaching keeps `containerEl` reachable here, which is enough for a caller that reads rows off
     * The tab; it is NOT enough for a screenshot, whose frame is of this window. Only the vault-level
     * Default fixes that, so this is a floor rather than the fix.
     *
     * Attaching AFTERWARDS is useless either way: whatever the modal rendered on open has already gone
     * Where it went.
     */
    if (!document.body.contains(setting.containerEl)) {
      document.body.append(setting.containerEl);
    }

    // Both lists are populated before `open()`, so an unknown id can be rejected up front — with the
    // ids that DO exist — instead of spending the whole timeout looking exactly like the modal-does-
    // not-render symptom this helper exists to rule out. Plugin tabs live in `pluginTabs`, not
    // `settingTabs`, so both are searched.
    const knownTabs = [...setting.settingTabs, ...setting.pluginTabs];
    if (knownTabs.every((tab) => tab.id !== tabId)) {
      throw new Error(
        `openSettingsTab: no settings tab with id "${tabId}". Available ids: ${knownTabs.map((tab) => tab.id).join(', ')}.`
      );
    }

    setting.open();
    setting.openTabById(tabId);

    // Poll the modal's own state rather than sleeping: a fixed delay is either too short on a loaded
    // machine or wasted time. A rendered tab is the requested one AND has content.
    await waitUntil({
      message: `the "${tabId}" settings tab to render`,
      predicate: () => {
        const currentTab = setting.activeTab;
        return !!currentTab && currentTab.id === tabId && currentTab.containerEl.childElementCount > 0;
      },
      timeoutInMilliseconds
    });

    const activeTab = setting.activeTab;
    if (!activeTab) {
      throw new Error('openSettingsTab: the settings modal reported no active tab after it rendered.');
    }

    // Not every tab renders `.setting-item-name` rows (Hotkeys does not), so an empty array is a valid
    // answer here — the render itself was already proven by the poll above.
    return [...activeTab.containerEl.querySelectorAll('.setting-item-name')].map((nameEl) => nameEl.textContent);
  }

  function getInMemoryClipboard(clipboardOptions?: GetInMemoryClipboardOptions): InMemoryClipboard | null {
    const targetWindow = (clipboardOptions?.window ?? globalThis) as InMemoryClipboardHolderWindow;
    return getPageState(targetWindow).inMemoryClipboard ?? null;
  }

  function useInMemoryClipboard(clipboardOptions?: UseInMemoryClipboardOptions): InMemoryClipboard {
    const targetWindow = (clipboardOptions?.window ?? globalThis) as InMemoryClipboardHolderWindow;

    // A clipboard a failed test left installed must not answer the next one, and two installs must not
    // Stack, where the second would save the first's fakes as the "originals" it restores.
    const pageState = getPageState(targetWindow);
    pageState.inMemoryClipboard?.restore();

    const state: InMemoryClipboardState = {
      filePath: clipboardOptions?.filePath ?? null,
      html: clipboardOptions?.html ?? '',
      pngImage: clipboardOptions?.pngImage ? new Uint8Array(clipboardOptions.pngImage) : null,
      text: clipboardOptions?.text ?? '',
      writtenTexts: []
    };

    // A real clipboard holds one entry, so writing text alone drops the HTML, the image and the file that were there.
    function writeEntry(entry: InMemoryClipboardEntry): void {
      state.filePath = null;
      state.html = entry.html ?? '';
      state.pngImage = entry.pngImage ? new Uint8Array(entry.pngImage) : null;
      state.text = entry.text ?? '';
      if (entry.text !== undefined) {
        state.writtenTexts.push(entry.text);
      }
    }

    // The items may be this window's, or `@electron/remote` proxies of the main process's (Obsidian copies an
    // Image that way on Electron 44 and later).
    async function writeItems(items: readonly ClipboardItem[]): Promise<void> {
      let entry: InMemoryClipboardEntry = {};
      for (const item of items) {
        const text = await readClipboardItemType(item, 'text/plain');
        const html = await readClipboardItemType(item, 'text/html');
        const imageBlob = item.types.includes('image/png') ? await item.getType('image/png') : null;
        entry = {
          ...entry,
          ...(text !== null && { text }),
          ...(html !== null && { html }),
          ...(imageBlob && { pngImage: new Uint8Array(await imageBlob.arrayBuffer()) })
        };
      }
      writeEntry(entry);
    }

    function getBlobs(): Map<string, Blob> {
      const blobs = new Map<string, Blob>();
      if (state.text !== '') {
        blobs.set('text/plain', new Blob([state.text], { type: 'text/plain' }));
      }
      if (state.html !== '') {
        blobs.set('text/html', new Blob([state.html], { type: 'text/html' }));
      }
      if (state.pngImage) {
        blobs.set('image/png', new Blob([state.pngImage], { type: 'image/png' }));
      }
      return blobs;
    }

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- `navigator.clipboard` is missing in an insecure context, though the DOM lib declares it.
    const navigatorSavedMethods = targetWindow.navigator.clipboard
      ? replaceMethods(targetWindow.navigator.clipboard, {
        read(): Promise<ClipboardItem[]> {
          const blobs = getBlobs();
          return Promise.resolve(blobs.size === 0 ? [] : [new targetWindow.ClipboardItem(Object.fromEntries(blobs))]);
        },
        readText(): Promise<string> {
          return Promise.resolve(state.text);
        },
        write: writeItems,
        writeText(text: string): Promise<void> {
          writeEntry({ text });
          return Promise.resolve(undefined);
        }
      })
      : null;

    // Windows' name for a copied file's path. Electron 44 and later wrap it in a type name of their own.
    const FILE_NAME_FORMAT = 'FileNameW';
    const MODERN_FILE_NAME_FORMAT = `electron application/osclipboard;format="${FILE_NAME_FORMAT}"`;

    function requireNode(id: string): unknown {
      return targetWindow.require?.(id);
    }

    function encodeFileName(filePath: string): Uint8Array<ArrayBuffer> {
      const { Buffer: NodeBuffer } = requireNode('buffer') as typeof import('node:buffer');
      return NodeBuffer.from(`${filePath}\0`, 'utf16le');
    }

    function getFileUrl(filePath: string): string {
      return (requireNode('url') as typeof import('node:url')).pathToFileURL(filePath).href;
    }

    function getFormats(): string[] {
      return [...getBlobs().keys(), ...(state.filePath === null ? [] : ['text/uri-list'])];
    }

    // The synchronous clipboard of Electron 43 and earlier, in the renderer and in the main process alike.
    const legacyMethods = {
      availableFormats(): string[] {
        return getFormats();
      },
      clear(): void {
        writeEntry({});
      },
      has(format: string): boolean {
        return getFormats().includes(format);
      },
      read(format: string): string {
        if (state.filePath !== null && ['public.file-url', 'text/uri-list'].includes(format)) {
          return getFileUrl(state.filePath);
        }
        if (format === 'text/plain') {
          return state.text;
        }
        return format === 'text/html' ? state.html : '';
      },
      readBuffer(format: string): Uint8Array {
        const { Buffer: NodeBuffer } = requireNode('buffer') as typeof import('node:buffer');
        if (format === FILE_NAME_FORMAT && state.filePath !== null) {
          return encodeFileName(state.filePath);
        }
        return format === 'image/png' && state.pngImage ? NodeBuffer.from(state.pngImage) : NodeBuffer.alloc(0);
      },
      readHTML(): string {
        return state.html;
      },
      readImage(): NativeImageLike {
        const { Buffer: NodeBuffer } = requireNode('buffer') as typeof import('node:buffer');
        const { nativeImage } = requireNode('electron') as ElectronModuleLike;
        return state.pngImage ? nativeImage.createFromBuffer(NodeBuffer.from(state.pngImage)) : nativeImage.createEmpty();
      },
      readText(): string {
        return state.text;
      },
      write(data: ElectronClipboardData): void {
        const { image, ...entry } = data;
        writeEntry(image ? { ...entry, pngImage: image.toPNG() } : entry);
      },
      writeHTML(markup: string): void {
        writeEntry({ html: markup });
      },
      writeImage(image: NativeImageLike): void {
        writeEntry({ pngImage: image.toPNG() });
      },
      writeText(text: string): void {
        writeEntry({ text });
      }
    };

    // The promise-based clipboard the main process has from Electron 44.
    const modernMethods = {
      clear(): Promise<void> {
        writeEntry({});
        return Promise.resolve(undefined);
      },
      has(format: string): Promise<boolean> {
        return Promise.resolve(getFormats().includes(format));
      },
      read(): Promise<unknown[]> {
        const blobs = getBlobs();
        if (state.filePath !== null) {
          blobs.set('text/uri-list', new Blob([getFileUrl(state.filePath)], { type: 'text/uri-list' }));
          blobs.set(MODERN_FILE_NAME_FORMAT, new Blob([encodeFileName(state.filePath)]));
        }
        if (blobs.size === 0) {
          return Promise.resolve([]);
        }
        // A plain object, since a renderer's `ClipboardItem` need not accept Electron's own type names.
        return Promise.resolve([{
          getType(type: string): Promise<Blob> {
            const blob = blobs.get(type);
            return blob ? Promise.resolve(blob) : Promise.reject(new Error(`The in-memory clipboard holds no ${type}.`));
          },
          types: [...blobs.keys()]
        }]);
      },
      readText(): Promise<string> {
        return Promise.resolve(state.text);
      },
      write: writeItems,
      writeImage(image: NativeImageLike): Promise<void> {
        writeEntry({ pngImage: image.toPNG() });
        return Promise.resolve(undefined);
      },
      writeText(text: string): Promise<void> {
        writeEntry({ text });
        return Promise.resolve(undefined);
      }
    };

    const electronClipboard = getElectronClipboard(targetWindow);
    const electronSavedMethods = electronClipboard ? replaceMethods(electronClipboard, legacyMethods) : null;

    const remoteSavedMethods = replaceElectronRemoteClipboard(targetWindow, legacyMethods, modernMethods);

    if (navigatorSavedMethods === null && electronSavedMethods === null) {
      restoreMethods(remoteSavedMethods);
      throw new Error('useInMemoryClipboard: the window has neither `navigator.clipboard` nor Electron\'s `clipboard` module to replace.');
    }

    let isRestored = false;
    function restore(): void {
      if (isRestored) {
        return;
      }
      isRestored = true;
      restoreMethods(remoteSavedMethods);
      restoreMethods(electronSavedMethods ?? []);
      restoreMethods(navigatorSavedMethods ?? []);
      if (pageState.inMemoryClipboard === clipboard) {
        delete pageState.inMemoryClipboard;
      }
    }

    const clipboardBase = {
      get filePath(): null | string {
        return state.filePath;
      },
      get html(): string {
        return state.html;
      },
      isElectronClipboardReplaced: electronSavedMethods !== null,
      isElectronRemoteClipboardReplaced: remoteSavedMethods.length > 0,
      get pngImage(): null | Uint8Array {
        return state.pngImage;
      },
      restore,
      get text(): string {
        return state.text;
      },
      get writtenTexts(): readonly string[] {
        return [...state.writtenTexts];
      }
    };
    // `Symbol.dispose` is missing on the Chromium of Obsidian before Electron 35, so it is set only where it exists.
    if (typeof Symbol.dispose === 'symbol') {
      Object.defineProperty(clipboardBase, Symbol.dispose, { configurable: true, value: restore });
    }
    const clipboard = clipboardBase as InMemoryClipboard;
    pageState.inMemoryClipboard = clipboard;
    return clipboard;
  }

  // Replaces `electron.remote.clipboard`. Obsidian's code runs in the main window and reads that window's
  // `electron.remote`, whichever window is pasted into, so the main window's is replaced beside the target's.
  // `electron.remote.clipboard` is a non-configurable getter, and the object it returns is a proxy of the main
  // Process's, where an assigned method would land. So `electron.remote` is replaced by an object that inherits
  // Everything else from it.
  function replaceElectronRemoteClipboard(targetWindow: object, legacyMethods: object, modernMethods: object): SavedClipboardMethod[] {
    const savedMethods: SavedClipboardMethod[] = [];
    for (const holderWindow of new Set<object>([globalThis, targetWindow])) {
      const electronModule = Reflect.get(holderWindow, 'electron') as ElectronModuleLike | undefined;
      const remote = electronModule?.remote;
      const remoteClipboard = remote?.clipboard;
      if (!electronModule || !remote || !remoteClipboard) {
        continue;
      }
      // Electron 44 dropped `readImage` with the rest of the synchronous methods.
      const methods = 'readImage' in remoteClipboard ? legacyMethods : modernMethods;
      savedMethods.push(
        ...(replaceMethods(electronModule, {
          // A copy, because Obsidian puts its own `writeImage` on the clipboard on Electron 44 and later.
          remote: Object.create(remote, { clipboard: { configurable: true, enumerable: true, value: { ...methods } } })
        }) ?? [])
      );
    }
    return savedMethods;
  }

  async function readClipboardItemType(item: ClipboardItem, type: string): Promise<null | string> {
    if (!item.types.includes(type)) {
      return null;
    }
    const blob = await item.getType(type);
    return await blob.text();
  }

  function getElectronClipboard(targetWindow: InMemoryClipboardHolderWindow): null | object {
    if (typeof targetWindow.require !== 'function') {
      return null;
    }
    try {
      const electronModule = targetWindow.require('electron') as ElectronModuleLike | undefined;
      return electronModule?.clipboard ?? null;
    } catch {
      return null;
    }
  }

  // Drops a call a debounced member has queued.
  // `vault.reloadConfig` and `vault.requestSaveConfig` are Obsidian `Debouncer`s on current builds, with `cancel`.
  // Older builds hold plain functions, so the member is read by name and `cancel` is called only when present.
  // eslint-disable-next-line unicorn/consistent-function-scoping -- It cannot move to the outer scope: this whole function is serialized via `toString()` and may not reference anything outside itself (L15).
  function cancelQueuedCall(target: object, name: string): void {
    const debounced: unknown = Reflect.get(target, name);
    if (typeof debounced !== 'function') {
      return;
    }
    const cancel: unknown = Reflect.get(debounced, 'cancel');
    if (typeof cancel === 'function') {
      cancel.call(debounced);
    }
  }

  // Shadows each named method with an own property, recording what was there. Returns `null`, having
  // Undone its partial work, when the target refuses a property.
  function replaceMethods(target: object, replacements: Record<string, unknown>): null | SavedClipboardMethod[] {
    const savedMethods: SavedClipboardMethod[] = [];
    try {
      for (const [name, value] of Object.entries(replacements)) {
        savedMethods.push({ descriptor: Object.getOwnPropertyDescriptor(target, name), name, target });
        Object.defineProperty(target, name, { configurable: true, value, writable: true });
      }
      return savedMethods;
    } catch {
      restoreMethods(savedMethods);
      return null;
    }
  }

  function restoreMethods(savedMethods: readonly SavedClipboardMethod[]): void {
    for (const savedMethod of [...savedMethods].reverse()) {
      if (savedMethod.descriptor) {
        Object.defineProperty(savedMethod.target, savedMethod.name, savedMethod.descriptor);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Removing the shadowing own property puts the prototype's method back.
        delete (savedMethod.target as Record<string, unknown>)[savedMethod.name];
      }
    }
  }

  /**
   * The harness page state of a window, under its namespace. A popout window was never bootstrapped, so its
   * namespace and state are created here when missing.
   *
   * @param targetWindow - The window whose page state is wanted.
   * @returns The window's page state.
   */
  function getPageState(targetWindow: object): PageState {
    // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the namespace is our internal Window augmentation, kept local so it does not leak into consumer types.
    const stateHolder = targetWindow as unknown as OptionalPageStateHolder<PageState>;
    const namespace = stateHolder.__obsidianIntegrationTesting ?? {};
    stateHolder.__obsidianIntegrationTesting = namespace;
    const pageState = namespace.state ?? {};
    namespace.state = pageState;
    return pageState;
  }

  function getVaultConfigOverride(): null | VaultConfigOverride {
    return getPageState(globalThis).vaultConfigOverride ?? null;
  }

  async function useVaultConfig(vaultConfigParams: UseVaultConfigParams): Promise<VaultConfigOverride> {
    const pageState = getPageState(globalThis);

    // An override a failed test left installed must not stack under a new one, where the new one would
    // Record the old one's values as the ones to put back.
    await pageState.vaultConfigOverride?.restore();

    const vault = ns.app.vault;
    // Obsidian's `reloadConfig` is a debouncer (500 ms) the vault holds as an own property. A reload it
    // Already queued would still run after the replacement below, so it is dropped first.
    cancelQueuedCall(vault, 'reloadConfig');
    let heldReloadCount = 0;
    const savedReloadConfig = replaceMethods(vault, {
      reloadConfig(): Promise<void> {
        heldReloadCount++;
        // eslint-disable-next-line typescript-dev-toolkit/prefer-noop-async -- This closure is serialized and cannot import `noopAsync`.
        return Promise.resolve();
      }
    });
    if (savedReloadConfig === null) {
      throw new Error('useVaultConfig: `vault.reloadConfig` could not be replaced.');
    }

    const values = { ...vaultConfigParams.values };
    // `app.vault.config` holds only the keys changed from Obsidian's defaults, so a key it lacks is
    // Restored by deleting it, not by writing `getConfig`'s default (L48).
    const savedEntries = Object.keys(values).map((key) => ({
      // eslint-disable-next-line prefer-object-has-own -- `Object.hasOwn` is ES2022; this bootstrap must parse on Chromium 80 (L26).
      isPresent: Object.prototype.hasOwnProperty.call(vault.config, key),
      key,
      value: vault.getConfig(key as ConfigItem)
    }));

    let restorePromise: null | Promise<void> = null;
    function restore(): Promise<void> {
      // Not `??=`: this bootstrap must parse on Chromium 80 (Obsidian 0.6.x, L26).
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- See the line above.
      if (restorePromise === null) {
        restorePromise = restoreValues();
      }
      return restorePromise;
    }

    async function restoreValues(): Promise<void> {
      try {
        for (const savedEntry of savedEntries) {
          vault.setConfig(savedEntry.key as ConfigItem, savedEntry.isPresent ? savedEntry.value : undefined);
        }
        // Saved before `reloadConfig` is let through, so a reload that runs later finds nothing on disk
        // Newer than memory. The debounced save `setConfig` queued would write the same, so it is dropped.
        await vault.saveConfig();
        cancelQueuedCall(vault, 'requestSaveConfig');
      } finally {
        restoreMethods(savedReloadConfig ?? []);
        if (pageState.vaultConfigOverride === override) {
          delete pageState.vaultConfigOverride;
        }
      }
    }

    const overrideBase = {
      get heldReloadCount(): number {
        return heldReloadCount;
      },
      restore,
      values
    };
    // `Symbol.asyncDispose` is missing on the Chromium of Obsidian before Electron 35, so it is set only where it exists.
    if (typeof Symbol.asyncDispose === 'symbol') {
      Object.defineProperty(overrideBase, Symbol.asyncDispose, { configurable: true, value: restore });
    }
    const override = overrideBase as VaultConfigOverride;
    // eslint-disable-next-line require-atomic-updates -- Deliberately replaces whatever override was installed: the previous one was restored above.
    pageState.vaultConfigOverride = override;

    try {
      for (const [key, value] of Object.entries(values)) {
        vault.setConfig(key as ConfigItem, value);
      }
      // On disk at once, rather than by the debounced save a second later, which is then dropped.
      await vault.saveConfig();
      cancelQueuedCall(vault, 'requestSaveConfig');
    } catch (error) {
      await restore();
      throw error;
    }

    return override;
  }

  async function withVaultConfig<T>(withParams: WithVaultConfigParams<T>): Promise<T> {
    const override = await useVaultConfig({ values: withParams.values });
    try {
      return await withParams.callback();
    } finally {
      await override.restore();
    }
  }

  async function loadObsidianModule(namespace: IntegrationTestingNamespace): Promise<unknown> {
    // The temp-plugin trick below resolves `require('obsidian')`, which only
    // works inside a plugin-load context. It needs the community-plugin registry
    // (`loadPlugin` + `manifests`), which FIRST appears in Obsidian 0.9.7; the
    // 0.6.4-0.9.6 band has no registry and cannot run it, so return `null` (not
    // `undefined`) - app-only closures (`callback({ app })`) still run.
    // eslint-disable-next-line no-restricted-syntax -- probe the runtime-optional community-plugin API.
    const plugins = namespace.app.plugins as unknown as PluginsLike;
    if (!plugins.loadPlugin || !plugins.manifests) {
      if (!hasWarnedMissingObsidianModule) {
        hasWarnedMissingObsidianModule = true;
        console.warn('[obsidian-integration-testing] `obsidianModule` is `null`: this Obsidian version predates the community-plugin API (added in 0.9.7), so the `obsidian` module cannot be resolved. App-only closures (`callback({ app })`) still work.');
      }
      return null;
    }

    // `loadPlugin` returns `undefined` at once, running nothing, while restricted
    // mode is on, and a fresh vault starts in it. A direct
    // `getObsidianModule()` call (not through `evalWrapper`) used to reach the
    // trick in that state and throw. `isEnabled`/`setEnable` arrived with the
    // registry, but are probed anyway in case a version has one without the other.
    if (plugins.isEnabled && !plugins.isEnabled()) {
      await namespace.app.plugins.setEnable(true);
    }

    const SLICE_START = 2;
    const randomSuffix = String(Math.random()).slice(SLICE_START);
    const temporaryModuleName = `get-obsidian-module-${randomSuffix}`;
    // Old versions (e.g. 0.9.10) leave `vault.configDir` undefined; fall back to
    // Obsidian's default config dir so the temp plugin still gets a valid path,
    // loads, and its `require('obsidian')` resolves the module.
    // eslint-disable-next-line no-restricted-syntax -- configDir is runtime-optional on old versions.
    const configDirectory = (namespace.app.vault as unknown as VaultLike).configDir ?? '.obsidian';
    const pluginsDirectory = `${configDirectory}/plugins`;
    const directory = `${pluginsDirectory}/${temporaryModuleName}`;
    namespace.app.plugins.manifests[temporaryModuleName] = {
      author: '',
      description: '',
      // eslint-disable-next-line unicorn/name-replacements -- `dir` is Obsidian's own `PluginManifest` member name.
      dir: directory,
      id: temporaryModuleName,
      isDesktopOnly: false,
      minAppVersion: '',
      name: temporaryModuleName,
      version: ''
    };
    // `adapter.mkdir` is not recursive, and an old version on a fresh vault may not
    // have the config/plugins dirs yet — create the chain so `loadPlugin` finds the
    // temp plugin at `<configDir>/plugins/<id>`.
    if (!(await namespace.app.vault.adapter.exists(configDirectory))) {
      await namespace.app.vault.adapter.mkdir(configDirectory);
    }
    if (!(await namespace.app.vault.adapter.exists(pluginsDirectory))) {
      await namespace.app.vault.adapter.mkdir(pluginsDirectory);
    }
    await namespace.app.vault.adapter.mkdir(directory);

    const pluginFunctionBody = 'const r=require,e=exports;const m=r(\'obsidian\');window.__obsidianIntegrationTesting.obsidianModule=m;e.default=m.Plugin;';
    await namespace.app.vault.adapter.write(`${directory}/main.js`, pluginFunctionBody);

    await namespace.app.plugins.loadPlugin(temporaryModuleName);
    // Clean up by hand, NOT with `uninstallPlugin`: that is `disablePluginAndSave`,
    // which requests a save of `enabledPlugins` to `community-plugins.json`. A call
    // made while the vault is still opening runs before `plugins.initialize` has
    // read that file, so the set is still empty, and the debounced save erased the
    // vault's enabled-plugin list before Obsidian ever loaded it. Unloading, dropping
    // the manifest and removing the folder touch no plugin configuration. The module
    // is already captured, so a failed folder removal only leaves an empty plugin
    // folder with no `manifest.json`, which `loadManifests` skips.
    if (plugins.unloadPlugin) {
      await namespace.app.plugins.unloadPlugin(temporaryModuleName);
    }
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- The temporary plugin's id is generated per call.
    delete namespace.app.plugins.manifests[temporaryModuleName];
    try {
      await namespace.app.vault.adapter.rmdir(directory, true);
    } catch (rmdirError) {
      console.warn(`[obsidian-integration-testing] Could not remove the temporary plugin folder ${directory}:`, rmdirError);
    }

    if (namespace.obsidianModule) {
      return namespace.obsidianModule;
    }

    throw new Error(`Failed to load obsidian module: \`app.plugins.loadPlugin('${temporaryModuleName}')\` returned without running the temporary plugin's main.js (community plugins enabled: ${String(plugins.isEnabled?.())}).`);
  }

  async function waitUntil(waitParams: WaitUntilParams): Promise<void> {
    const {
      intervalInMilliseconds = WAIT_UNTIL_POLL_INTERVAL_IN_MILLISECONDS,
      message,
      predicate,
      timeoutInMilliseconds = WAIT_UNTIL_TIMEOUT_IN_MILLISECONDS
    } = waitParams;

    const startTime = Date.now();
    while (!(await predicate())) {
      if (Date.now() - startTime >= timeoutInMilliseconds) {
        const suffix = message === undefined ? '' : `: ${message}`;
        throw new Error(`waitUntil timed out after ${String(timeoutInMilliseconds)} milliseconds${suffix}`);
      }
      await sleep(intervalInMilliseconds);
    }
  }

  function errorToStringImpl(error: unknown): string {
    if (!(error instanceof Error)) {
      return String(error);
    }

    let message = error.stack ?? `${error.name}: ${error.message}`;
    if (error.cause !== undefined) {
      message = appendNestedError(message, error.cause, 'Caused by:');
    }
    if (error instanceof AggregateError) {
      const aggregatedErrors: readonly unknown[] = error.errors;
      for (const [index, aggregatedError] of aggregatedErrors.entries()) {
        message = appendNestedError(message, aggregatedError, `Aggregated error #${String(index + 1)}:`);
      }
    }
    return message;
  }

  function appendNestedError(message: string, nestedError: unknown, title: string): string {
    let result = `${message}\n${generateStackTraceLine(title)}`;
    for (const line of errorToStringImpl(nestedError).split('\n')) {
      if (!line.trim()) {
        continue;
      }
      result += line.startsWith(STACK_TRACE_PREFIX)
        ? `\n${line}`
        : `\n${generateStackTraceLine(line)}`;
    }
    return result;
  }

  function generateStackTraceLine(title: string): string {
    return `${STACK_TRACE_PREFIX} --- ${title} --- (0)`;
  }
}

/* v8 ignore stop */
