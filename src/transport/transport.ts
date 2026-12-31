/**
 * @file
 *
 * Defines the transport interface for communicating with a running Obsidian instance.
 */

import type { CaptureScreenshotParams } from '../capture/capture-screenshot.ts';
import type { ScreencastFrame } from '../capture/failure-artifacts-options.ts';
import type { MobileLayoutViewport } from '../desktop/mobile-layout-options.ts';

/**
 * An opaque handle identifying a console-capture window opened by
 * {@link ObsidianTransport.beginConsoleCapture} and consumed by
 * {@link ObsidianTransport.readConsoleCaptureSince}.
 */
export interface ConsoleCaptureHandle {
  /**
   * A unique marker written into the target's log stream at capture start,
   * used to slice out everything logged after this point.
   */
  readonly marker: string;
}

/**
 * A pluggable transport that evaluates JavaScript expressions inside a running
 * Obsidian instance and manages vault lifecycle.
 *
 * Implementations handle the platform-specific details:
 * - {@link DesktopCdpTransport} — Desktop Obsidian via Chrome DevTools Protocol
 *   (a harness-owned isolated instance by default, or attach to a running one)
 * - {@link AppiumTransport} — Mobile Obsidian via Appium WebView JS injection
 */
export interface ObsidianTransport {
  /**
   * Begins capturing the target's native console/error stream so a later
   * {@link ObsidianTransport.readConsoleCaptureSince} can return everything
   * logged since this call.
   *
   * Used to surface the *real* plugin-load error when Obsidian swallows it
   * before the harness's `loadPlugin` monkey-patch sees it (the error then
   * only exists in the renderer/WebView console). Optional and platform-specific:
   * implemented by {@link AppiumTransport} (tails `adb logcat`); absent on
   * {@link DesktopCdpTransport} (desktop errors are surfaced in-renderer, and a
   * developer can open DevTools directly).
   *
   * @returns An opaque handle to pass to {@link ObsidianTransport.readConsoleCaptureSince}, or `null` when unsupported.
   */
  readonly beginConsoleCapture?: () => Promise<ConsoleCaptureHandle | null>;

  /**
   * Captures a PNG screenshot of the running Obsidian instance.
   *
   * Optional and platform-specific, like the other members here. Implemented by
   * {@link DesktopCdpTransport} (CDP `Page.captureScreenshot`, optionally with
   * the viewport pinned to an exact size) and by {@link AppiumTransport}
   * (`takeScreenshot`, always the device's native framebuffer — the size knobs
   * are ignored, so a mobile capture is sized by choosing an AVD with the wanted
   * screen geometry).
   *
   * @param params - Which window to capture, and the exact size to capture it at.
   * @returns A {@link Promise} that resolves to the raw PNG bytes.
   */
  readonly captureScreenshot?: (params: CaptureScreenshotParams) => Promise<Uint8Array>;

  /**
   * Runs a full garbage collection in the renderer serving the given vault.
   *
   * What makes a leak test exact: after it, an object that nothing still references is gone, so a `WeakRef` to it
   * reads `undefined`. Optional and platform-specific: implemented by {@link DesktopCdpTransport} and, over the
   * WebView's debugger, by {@link AppiumTransport} on Android.
   *
   * @param cwd - The vault whose renderer to collect in.
   * @returns A {@link Promise} that resolves once the collection has run.
   */
  readonly collectGarbage?: (cwd: string) => Promise<void>;

  /**
   * Says what happened to the page after an evaluation came back with no result.
   *
   * The harness wrapper answers every closure with an envelope, so no result means the page that ran it went
   * away. `evalInObsidian` calls this before it throws, and puts the answer in the error. Optional: implemented by
   * {@link AppiumTransport}, which reads the page's age and namespace and the device log.
   *
   * @param evalStartedAtInMilliseconds - Host time (`Date.now()`) when the lost evaluation started.
   * @returns One paragraph for the error message.
   */
  readonly describeLostEvalResult?: (evalStartedAtInMilliseconds: number) => Promise<string>;

  /**
   * Disposes of transport resources (e.g. WebSocket connections, Appium sessions).
   */
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The factory wraps disposal to also clean up the owned instance.
  dispose?: () => Promise<void>;

  /**
   * Synchronous disposal for use in `process.on('exit')` handlers where
   * async work is not possible.
   *
   * Implementations should perform only synchronous cleanup here (e.g. killing
   * child processes). Async operations like unregistering vaults are skipped.
   */
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The factory wraps synchronous disposal to also clean up the owned instance.
  disposeSync?: () => void;

  /**
   * Evaluates a JavaScript expression string inside Obsidian and returns the
   * raw string result.
   *
   * The transport normalizes the output — stripping transport-specific prefixes
   * and handling transport-specific errors — so callers receive a clean result
   * string (e.g. a JSON string, or `(no output)`).
   *
   * @param expression - A self-contained JavaScript expression (typically an async IIFE).
   * @param options - Evaluation options including the working directory.
   * @returns The raw result string from Obsidian.
   */
  readonly evaluate: (expression: string, options: TransportEvalOptions) => Promise<string>;

  /**
   * Makes sure Obsidian has the files a {@link ObsidianTransport.pushFiles} call wrote, when it has that vault open.
   *
   * Obsidian's file watcher can miss a file written from outside the app, and then the file never reaches
   * `app.vault`. `TemporaryVault.syncToDevice` calls this after its push. Leaves an app that is not running, or has another vault open,
   * as it is, and brings one in the background to the front.
   * Optional: implemented by {@link AppiumTransport}, absent on {@link DesktopCdpTransport}, which pushes no files.
   *
   * @param vaultPath - The absolute path to the vault folder.
   * @param relativePaths - The vault-relative paths of the pushed files and empty folders, with `/` separators.
   */
  readonly indexPushedFiles?: (vaultPath: string, relativePaths: readonly string[]) => Promise<void>;

  /**
   * Whether this transport targets a mobile Obsidian instance.
   *
   * When `true`, desktop-only plugins (with `isDesktopOnly: true` in manifest)
   * will refuse to run integration tests.
   */
  readonly isMobile: boolean;

  /**
   * Runs transport-specific preflight checks before evaluation.
   *
   * For example, the CLI transport verifies that the vault is registered,
   * the CLI is enabled, and the CLI binary is in PATH.
   *
   * @param vaultPath - The absolute path to the vault folder.
   */
  readonly preflightCheck: (vaultPath: string) => Promise<void>;

  /**
   * Pushes files into a vault directory on the target device.
   *
   * On desktop this is a no-op (files are written to the local filesystem directly).
   * On mobile this uses the device's file transfer mechanism (e.g. Appium `pushFile`).
   *
   * @param vaultPath - The absolute path to the vault folder.
   * @param files - Map of relative file paths to content buffers.
   */
  readonly pushFiles?: (vaultPath: string, files: Record<string, Uint8Array>) => Promise<void>;

  /**
   * Reads the native console/error output captured since the matching
   * {@link ObsidianTransport.beginConsoleCapture} call.
   *
   * A bounded, post-hoc, failure-path-only dump — not a live monitor.
   *
   * @param handle - The handle returned by {@link ObsidianTransport.beginConsoleCapture} (or `null` when capture was unsupported).
   * @returns The captured console/error text, or `null` when nothing relevant was logged.
   */
  readonly readConsoleCaptureSince?: (handle: ConsoleCaptureHandle | null) => Promise<null | string>;

  /**
   * Registers a vault path so Obsidian can target it.
   *
   * On desktop: uses Electron IPC to open the vault and polls for readiness.
   * On mobile: pushes only a minimal `.obsidian` marker so the folder is recognized as a vault,
   * points the app's `localStorage` at it, and reloads.
   *
   * It does **not** carry the vault's contents across on either platform — that is
   * {@link ObsidianTransport.pushFiles}' job, which `TemporaryVault.register` runs first. A caller
   * driving a transport directly has to push before registering, or the app opens an empty vault
   * with nothing raised to say so.
   *
   * @param vaultPath - The absolute path to the vault folder.
   */
  readonly registerVault: (vaultPath: string) => Promise<void>;

  /**
   * Turns the focus emulation of the window showing the given vault off or back on. While it is off, the page reports
   * its window's real state in `document.hasFocus()` and `document.hidden`. The choice outlives a reconnect.
   *
   * Optional and platform-specific: implemented by {@link DesktopCdpTransport}, where it changes something only for a
   * hidden harness-owned instance on Windows, and absent on {@link AppiumTransport}, which emulates nothing.
   *
   * @param params - Which window, and whether to emulate.
   * @returns Whether the emulation was on before the call.
   */
  readonly setPageFocusEmulation?: (params: SetPageFocusEmulationParams) => Promise<boolean>;

  /**
   * Pins the viewport of the window showing the given vault to a size and pixel ratio until it is cleared, or
   * clears it with
ull.
   *
   * Optional and platform-specific: implemented by {@link DesktopCdpTransport} (CDP
   * Emulation.setDeviceMetricsOverride), absent on {@link AppiumTransport}, whose device has a real screen. The
   * override outlives a reload and a reconnect, and a sized capture puts it back after it.
   *
   * @param params - Which window, and the viewport or
ull.
   * @returns A {@link Promise} that resolves once the override is applied.
   */
  readonly setViewportOverride?: (params: SetViewportOverrideParams) => Promise<void>;

  /**
   * Starts a screencast of the window showing the given vault, keeping its most recent frames in a bounded buffer.
   *
   * Optional and platform-specific: implemented by {@link DesktopCdpTransport} (CDP `Page.startScreencast`), absent on
   * {@link AppiumTransport}.
   *
   * @param params - Which window, and how many frames to keep.
   * @returns The running recording.
   */
  readonly startScreencast?: (params: StartScreencastParams) => Promise<ScreencastRecording>;

  /**
   * Takes the V8 coverage of every community plugin script the window showing the given vault has run since the
   * last take, and writes it as one raw take file under the plugin coverage directory's `raw/` folder.
   *
   * Optional and platform-specific: implemented by {@link DesktopCdpTransport} when the plugin coverage is on, absent
   * on {@link AppiumTransport}. A take resets the counters, so takes add up rather than overlap. Call it before a
   * reload the harness does not make itself: a reload discards every count not yet taken.
   *
   * @param cwd - The vault whose window to take from.
   * @returns The path of the file written, or `null` when the coverage is off or no plugin script ran.
   */
  readonly takePluginCoverage?: (cwd: string) => Promise<null | string>;

  /**
   * Unregisters a vault path from the running Obsidian instance.
   *
   * On desktop: closes the vault window and removes it from the registry.
   * On mobile: removes vault files from the device.
   *
   * @param vaultPath - The absolute path to the vault folder.
   */
  readonly unregisterVault: (vaultPath: string) => Promise<void>;
}

/**
 * A running screencast started by {@link ObsidianTransport.startScreencast}.
 */
export interface ScreencastRecording {
  /**
   * Returns the frames kept so far, oldest first, without stopping the recording.
   *
   * @returns The kept frames.
   */
  readonly snapshot: () => readonly ScreencastFrame[];

  /**
   * Stops the screencast. Safe to call more than once, and never throws.
   *
   * @returns The frames kept, oldest first.
   */
  readonly stop: () => Promise<readonly ScreencastFrame[]>;

  /**
   * How many frames the renderer sent in all, the dropped ones included.
   *
   * @returns The total count.
   */
  readonly totalFrameCount: () => number;
}

/**
 * Parameters for {@link ObsidianTransport.setPageFocusEmulation}.
 */
export interface SetPageFocusEmulationParams {
  /**
   * The vault whose window to change.
   */
  readonly cwd: string;

  /**
   * Whether the page behaves as focused and visible whatever its window's real state is.
   */
  readonly isOn: boolean;
}

/**
 * Parameters for {@link ObsidianTransport.setViewportOverride}.
 */
export interface SetViewportOverrideParams {
  /**
   * The vault whose window to size.
   */
  readonly cwd: string;

  /**
   * The viewport to pin, or
ull to clear the override.
   */
  readonly viewport: MobileLayoutViewport | null;
}

/**
 * Parameters for {@link ObsidianTransport.startScreencast}.
 */
export interface StartScreencastParams {
  /**
   * The vault whose window to record.
   */
  readonly cwd: string;

  /**
   * How many of the most recent frames to keep.
   */
  readonly frameCount: number;
}

/**
 * Options for {@link ObsidianTransport.evaluate}.
 */
export interface TransportEvalOptions {
  /**
   * The working directory (vault path) for the evaluation.
   */
  readonly cwd: string;

  /**
   * Timeout in milliseconds for the evaluation command.
   */
  readonly timeoutInMilliseconds?: number;
}
