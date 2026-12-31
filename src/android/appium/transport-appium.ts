/**
 * @file
 *
 * Appium transport — evaluates expressions inside Obsidian Mobile via WebView
 * JavaScript injection. Manages vault lifecycle via localStorage and file push.
 *
 * Configured via `environmentOptions.obsidianTransport` in vitest config:
 *
 * ```typescript
 * // vitest.config.ts
 * environmentOptions: {
 *   obsidianTransport: {
 *     type: 'obsidian-android-appium',
 *     appiumUrl: 'http://localhost:4723',
 *     avdName: 'obsidian_test',
 *   },
 * }
 * ```
 *
 * For BrowserStack, set `appiumUrl` to the BrowserStack hub URL
 * — the transport itself is hub-agnostic.
 *
 * ## How vault registration works on mobile
 *
 * Obsidian Mobile stores its vault registry in the WebView's `localStorage`:
 *
 * - `mobile-external-vaults` — JSON array of registered vault paths
 * - `mobile-selected-vault` — the currently active vault path
 * - `enable-plugin-<vaultPath>` — `"true"` to enable the plugin system for the vault
 *
 * To register a vault programmatically (without UI interaction):
 *
 * 1. Push vault files to the device (e.g. `/sdcard/Documents/<Name>/.obsidian/app.json`)
 * 2. Switch to `WEBVIEW_md.obsidian` context
 * 3. Set the localStorage entries
 * 4. Call `location.reload()` — Obsidian re-reads localStorage and opens the vault
 *
 * This avoids the onboarding flow entirely.
 */

/* v8 ignore start -- Integration-time code covered by integration tests, not unit tests. */

import type { Browser } from 'webdriverio';

import { randomUUID } from 'node:crypto';
import {
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CaptureScreenshotParams } from '../../capture/capture-screenshot.ts';
import type {
  ConsoleCaptureHandle,
  ObsidianTransport,
  TransportEvalOptions
} from '../../transport/transport.ts';
import type {
  AppStartupMilestone,
  AppStartupPhase
} from '../app-startup-progress.ts';
import type { FrameworkFailure } from '../framework-failure.ts';
import type {
  FrameworkProbe,
  SystemServerIdentity
} from '../framework-readiness.ts';
import type { LostEvalPageState } from '../lost-eval-page-diagnosis.ts';
import type { MobileInputEnvelope } from '../mobile-input.ts';
import type { MobileVaultPickerSnapshot } from '../mobile-vault-picker-snapshot.ts';
import type {
  MobileVaultStartupProbeResult,
  ProbeMobileVaultStartupParams
} from '../mobile-vault-startup.ts';
import type { IndexPushedFilesInVaultResult } from '../pushed-file-index.ts';
import type { SystemThemeVerdict } from '../system-theme-readiness.ts';
import type { WebViewCdpConnection } from '../webview-cdp.ts';
import type { WebViewProbeFailure } from '../webview-probe-failure.ts';

import {
  decodeBase64Png,
  isPng
} from '../../capture/capture-screenshot.ts';
import { errorToString } from '../../error-to-string.ts';
import {
  EvalCapExceededError,
  isScriptTimeoutError
} from '../../eval/eval-cap-exceeded-error.ts';
import { DEFAULT_EVAL_CAP_IN_MILLISECONDS } from '../../eval/eval-cap.ts';
import { log } from '../../log.ts';
import { exec } from '../../process/exec.ts';
import { TEMP_VAULT_DIR_PREFIX } from '../../setup/leftover-cleanup.ts';
import { VAULT_MARKER_CONFIG } from '../../vault/headless-vault-config.ts';
import { runAdbText } from '../adb/adb.ts';
import {
  buildAndroidWriteLossReport,
  drainAndroidWriteLossRewrites,
  installAndroidWriteLossGuard
} from '../android-write-loss-guard.ts';
import {
  checkIsAppReadyAfterWindowRecovery,
  describeAppReadyAfterWindowRecoveryProbe,
  probeAppReadyAfterWindowRecovery
} from '../app-ready-after-window-recovery.ts';
import {
  buildStartupTimeoutMessage,
  checkAppStarted,
  checkLayoutReady,
  classifyAppStartupProbe,
  compareAppStartupMilestones
} from '../app-startup-progress.ts';
import {
  ACTIVITY_MANAGER_PROBE_SCRIPT,
  AndroidFrameworkFailureError,
  checkIsActivityManagerBlocked,
  parseSystemServerDeathLine,
  SYSTEM_SERVER_DEATH_QUERY
} from '../framework-failure.ts';
import {
  buildFrameworkProbeScript,
  parseFrameworkProbeOutput,
  resolveFrameworkProbeVerdict
} from '../framework-readiness.ts';
import {
  describeLostEvalPage,
  LOST_EVAL_PAGE_STATE_PROBE_EXPRESSION,
  parseLostEvalPageState,
  selectPageReplacementLogLines
} from '../lost-eval-page-diagnosis.ts';
import {
  buildClaimInputExpression,
  buildResolveInputExpression,
  checkInputClaimGranted,
  MOBILE_INPUT_BINDING_NAME,
  readEarlyEndedCompositionText,
  toCdpInputCommands
} from '../mobile-input.ts';
import {
  formatMobileVaultPickerSnapshot,
  snapshotMobileVaultPicker
} from '../mobile-vault-picker-snapshot.ts';
import { probeMobileVaultStartup } from '../mobile-vault-startup.ts';
import {
  checkIsLostBrowserError,
  findPackageUpdateKill,
  PACKAGE_UPDATE_KILL_QUERY,
  PackageUpdateKillError
} from '../package-update-kill.ts';
import {
  buildPushedFilesNotIndexedMessage,
  indexPushedFilesInVault,
  PUSHED_FILE_INDEX_ATTEMPT_COUNT,
  PUSHED_FILE_INDEX_BATCH_SIZE,
  PUSHED_FILE_INDEX_BUDGET_IN_MILLISECONDS,
  PUSHED_FILE_INDEX_RETRY_DELAY_IN_MILLISECONDS,
  selectIndexablePushedFiles
} from '../pushed-file-index.ts';
import {
  buildEmptyDeviceFileQuery,
  buildPushedFilesStillEmptyMessage,
  getDeviceFilePath,
  getHostVaultFileSize,
  parseEmptyDeviceFiles,
  PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT,
  selectLostPushedFiles
} from '../pushed-file-loss.ts';
import {
  buildSystemThemeNotSettledWarning,
  DEFAULT_SYSTEM_THEME_READY_TIMEOUT_IN_MILLISECONDS,
  resolveSystemThemeVerdict,
  SYSTEM_THEME_POLL_INTERVAL_IN_MILLISECONDS,
  SYSTEM_THEME_PROBE_SCRIPT
} from '../system-theme-readiness.ts';
import { gzipTarForToybox } from '../tar-checksum.ts';
import { connectToWebViewCdp } from '../webview-cdp.ts';
import { selectMainWebViewWindow } from '../webview-main-window.ts';
import {
  buildSessionTerminatedMessage,
  classifyWebViewProbeFailure
} from '../webview-probe-failure.ts';

/**
 * A session that takes the place of one the Android framework ended.
 */
export interface AppiumReplacementSession {
  /**
  The new session.
   */
  readonly browser: Browser;

  /**
  The `system_server` the new session runs on, or `undefined` when it could not be read.
   */
  readonly systemServerIdentity: SystemServerIdentity | undefined;
}

/**
 * Session connection info returned by {@link AppiumTransport.getSessionInfo},
 * used to reattach from another process.
 */
export interface AppiumSessionInfo {
  /**
  The device UDID (e.g. `'emulator-5554'`).
   */
  readonly deviceId: string;

  /**
  The Appium/WebDriver session ID.
   */
  readonly sessionId: string;

  /**
  The `system_server` the session runs on, when it is known.
   */
  readonly systemServerIdentity?: SystemServerIdentity;
}

/**
 * Configuration for the Appium transport.
 */
export interface AppiumTransportConfig {
  /**
   * App package (Android) or bundle ID (iOS).
   * Defaults to `'md.obsidian'`.
   */
  readonly appId?: string;

  /**
   * Timeout in milliseconds for Obsidian Mobile to get as far as `globalThis.app`
   * existing after the vault is (re)opened, before the tighter
   * {@link layoutReadyTimeoutInMilliseconds} clock starts.
   *
   * @default `180000`
   */
  readonly appStartTimeoutInMilliseconds?: number;

  /**
   * The Appium browser/driver instance.
   * Created by the consumer via e.g. WebDriverIO's `remote()`.
   */
  readonly browser: Browser;

  /**
   * The device UDID (e.g. `'emulator-5554'`).
   * Used for `adb` commands when pushing files to the device.
   */
  readonly deviceId: string;

  /**
   * Whether this transport owns the Appium session and should delete it on
   * {@link AppiumTransport.dispose}.
   *
   * `true` for sessions created via `remote()` (global setup).
   * `false` for sessions reattached via `attach()` (test workers).
   *
   * @default `true`
   */
  readonly isSessionOwner?: boolean;

  /**
   * Timeout in milliseconds for waiting for `app.workspace.layoutReady`, counted
   * from the moment {@link appStartTimeoutInMilliseconds} is satisfied — not from
   * the reload, so a cold app start is not charged against it.
   *
   * @default `90000`
   */
  readonly layoutReadyTimeoutInMilliseconds?: number;

  /**
   * Target platform. Determines WebView context naming and device file paths.
   */
  readonly platform: 'android' | 'ios';

  /**
   * Makes the device ready again after its framework restarted, and creates a new session on it.
   *
   * With it, {@link AppiumTransport.registerVault} survives one `system_server` restart. Omitted for a
   * reattached session, which belongs to another process.
   */
  readonly replaceSession?: () => Promise<AppiumReplacementSession>;

  /**
   * The per-script cap, in milliseconds, this session was given as its W3C
   * `timeouts.script` capability.
   *
   * Carried only so a script timeout can be reported with the number that
   * produced it; the capability itself is set when the session is created.
   *
   * @default `30000`
   */
  readonly scriptTimeoutInMilliseconds?: number;

  /**
   * Whether registering a vault also prunes the **other** `temp-vault-*`
   * registrations earlier runs left in Obsidian Mobile's `localStorage`.
   *
   * The device-side directories are swept before the app launches (see the
   * factory); this removes their now-dangling registry entries, which are what
   * Obsidian actually enumerates at startup. Unregistering this run's own vault
   * is unaffected — that always happens.
   *
   * @default `true`
   */
  readonly shouldSweepLeftovers?: boolean;

  /**
   * The `system_server` the session was created on. Without it a framework restart cannot be proven, so failures
   * are reported as they come.
   */
  readonly systemServerIdentity?: SystemServerIdentity | undefined;

  /**
   * How long {@link AppiumTransport.registerVault} first waits for SystemUI's theme overlays, `0` to skip.
   * See `system-theme-readiness.ts`.
   *
   * @default `240000`
   */
  readonly systemThemeReadyTimeoutInMilliseconds?: number;

  /**
   * Base path on the device where Obsidian stores vaults.
   *
   * Defaults:
   * - Android: `/sdcard/Documents/`
   * - iOS: `@md.obsidian:documents/`
   */
  readonly vaultBasePath?: string;

  /**
   * Timeout in milliseconds for waiting for the WebView context to become available.
   *
   * @default `60000`
   */
  readonly webviewTimeoutInMilliseconds?: number;
}

const NO_OUTPUT = '(no output)';
const SYSTEM_THEME_PROBE_TIMEOUT_IN_MILLISECONDS = 30_000;
const FRAMEWORK_PROBE_TIMEOUT_IN_MILLISECONDS = 15_000;
const FRAMEWORK_FAILURE_POLL_INTERVAL_IN_MILLISECONDS = 1000;

/**
 * How long a `system_server` that just died may take to show its new identity. For about 2 s after the death the
 * guest still reports the old start count, with no service registered.
 */
const FRAMEWORK_RESTART_SETTLE_TIMEOUT_IN_MILLISECONDS = 30_000;

/**
 * How long the setup waits for the watchdog to restart a blocked framework. The kill came 75 s after the silence began
 * on a CI emulator and 103 s after it on a one-core guest.
 */
const WATCHDOG_RESTART_TIMEOUT_IN_MILLISECONDS = 180_000;

/**
 * How long the deletion of a session that is being replaced may take. The session is usually gone already.
 */
const REPLACED_SESSION_DELETE_TIMEOUT_IN_MILLISECONDS = 15_000;
const APP_STATE_NOT_RUNNING = 1;
const APP_STATE_FOREGROUND = 4;
const WEBVIEW_CONTEXT_PREFIX = 'WEBVIEW_md.obsidian';
const WEBVIEW_POLL_INTERVAL_IN_MILLISECONDS = 500;
const DEFAULT_WEBVIEW_POLL_TIMEOUT_IN_MILLISECONDS = 60_000;
const LAYOUT_READY_POLL_INTERVAL_IN_MILLISECONDS = 500;
const DEFAULT_LAYOUT_READY_POLL_TIMEOUT_IN_MILLISECONDS = 90_000;
const DEFAULT_APP_START_POLL_TIMEOUT_IN_MILLISECONDS = 180_000;
const APP_RESTART_DELAY_IN_MILLISECONDS = 2000;
/*
 * How often the startup poll may try to re-attach ChromeDriver after its window closed. A recovery that
 * falls back to re-selecting the context runs `getContexts()`, measured at ~17s on a cold guest (L19), so
 * it is not repeated on every 500ms poll; a page that is merely mid-reload gets a few probes first.
 */
const WINDOW_RECOVERY_INTERVAL_IN_MILLISECONDS = 5000;

/**
 * How often, and how many times, the app-start poll may write a lost registration again from the picker
 * and reload. A reload takes a few seconds to replace the page, and a probe made before it does still sees
 * the old picker, so restores are spaced rather than made on every poll.
 */
const REGISTRATION_RESTORE_INTERVAL_IN_MILLISECONDS = 10_000;
const MAX_REGISTRATION_RESTORES = 3;

type AppiumTransportProbeStartupParams = ProbeMobileVaultStartupParams;

interface BuildPickerProbeParamsParams {
  readonly deviceVaultPath: string;
  readonly phase: AppStartupPhase;
  readonly state: PickerRecoveryState;
}

/**
 * What the app-start poll has done on the picker so far.
 */
interface PickerRecoveryState {
  readonly hasOpenedVault: boolean;
  readonly lastRestoreAt: number;
  readonly restoreCount: number;
}

/**
 * Decides which picker actions the next startup probe may take.
 *
 * @param params - The requested vault, the phase, and what was done so far.
 * @returns The probe's parameters.
 */
function buildPickerProbeParams(params: BuildPickerProbeParamsParams): ProbeMobileVaultStartupParams {
  const { deviceVaultPath, phase, state } = params;
  return {
    deviceVaultPath,
    shouldRecoverPicker: phase === 'app-start' && !state.hasOpenedVault,
    shouldRestoreRegistration: state.restoreCount < MAX_REGISTRATION_RESTORES
      && Date.now() - state.lastRestoreAt >= REGISTRATION_RESTORE_INTERVAL_IN_MILLISECONDS
  };
}

/**
 * Records a picker action a startup probe reported.
 *
 * @param state - What was done so far.
 * @param action - The action the probe reported.
 * @returns The state after the action.
 */
function notePickerAction(state: PickerRecoveryState, action: MobileVaultStartupProbeResult['pickerAction']): PickerRecoveryState {
  if (action === 'opened-vault') {
    return { ...state, hasOpenedVault: true };
  }
  return action === 'restored-registration' ? { ...state, lastRestoreAt: Date.now(), restoreCount: state.restoreCount + 1 } : state;
}

const DEFAULT_APP_ID = 'md.obsidian';
const ADB_VAULT_REMOVE_TIMEOUT_IN_MILLISECONDS = 30_000;
const ADB_MARKER_READ_TIMEOUT_IN_MILLISECONDS = 30_000;
/**
 * How often a long `adb`-only operation pings the Appium session: well inside
 * the 300 s `newCommandTimeout` after which Appium ends an idle session.
 */
const SESSION_KEEP_ALIVE_INTERVAL_IN_MILLISECONDS = 60_000;
/*
 * Extra budget granted to the ONE eval that follows a cap overrun, on top of the cap itself. The
 * abandoned closure keeps running in the guest, and Appium serializes commands per session, so the next
 * command waits out whatever is left of it. Sized at the default cap again — derived from it rather than
 * restated, so the two cannot drift — which is a pragmatic ceiling rather than a proof: a closure can
 * outrun any number picked here. It does not need to be a proof, because a guest that is still busy after
 * it simply produces another overrun on the next eval, which is granted the grace in turn — so the session
 * recovers over successive evals instead of compounding, and every one of those evals reports the same
 * honest diagnosis.
 */
const CAP_RECOVERY_GRACE_IN_MILLISECONDS = DEFAULT_EVAL_CAP_IN_MILLISECONDS;

// --- Console capture (Layer 2 of the plugin-load error surfacing) ---
/**
 * The `logcat` tag stamped at capture start, and the prefix of the unique marker written under it.
 *
 * Process-local rather than a protocol: `beginConsoleCapture` writes it and `readConsoleCaptureSince` searches the dump for
 * the same string, both from this constant, so the value is free to change. It only has to be unlikely to occur in an
 * unrelated log line.
 */
const CONSOLE_CAPTURE_MARKER_TAG = 'OBSIDIAN_INTEGRATION_TESTING_CAPTURE';
const CONSOLE_CAPTURE_TAIL_MAX_LENGTH = 8000;
const ADB_LOG_MARKER_TIMEOUT_IN_MILLISECONDS = 5000;
const LOGCAT_DUMP_TIMEOUT_IN_MILLISECONDS = 10_000;
/**
 * How many of the newest device log lines a lost-eval diagnosis searches for a renderer going away.
 */
const LOST_EVAL_LOGCAT_LINE_COUNT = 3000;
/**
 * `adb logcat -v time` lines look like `MM-DD HH:MM:SS.mmm LEVEL/TAG( PID): message`.
 * Keep only the tags Chromium/WebView routes JS `console.*` output and uncaught
 * errors to (`chromium`, the Capacitor console bridge, and native `AndroidRuntime`).
 */
const CONSOLE_CAPTURE_TAG_RE = /\/(?:chromium|AndroidRuntime|Capacitor\/Console)\(/;

/**
 * Base path on an Android device where Obsidian Mobile stores its vaults.
 *
 * Exported because the transport factory sweeps leftover vaults from it before
 * a transport exists (see the repo's L31).
 */
export const DEFAULT_ANDROID_VAULT_BASE_PATH = '/sdcard/Documents/';

const DEFAULT_VAULT_BASE_PATH: Record<string, string> = {
  android: DEFAULT_ANDROID_VAULT_BASE_PATH,
  ios: '@md.obsidian:documents/'
};

/**
 * Parameters for {@link AppiumTransport.findFrameworkFailure}.
 */
interface AppiumTransportFindFrameworkFailureParams {
  /**
  Whether to ask ActivityManager for an answer too, which only a run that went silent needs.
   */
  readonly shouldCheckActivityManager: boolean;

  /**
  Whether to wait for the watchdog when the framework is blocked, rather than report the block.
   */
  readonly shouldWaitForWatchdog: boolean;
}

/**
 * Parameters for {@link AppiumTransport.waitForStartupMilestone}.
 */
interface AppiumTransportWaitForStartupMilestoneParams {
  /**
  The device vault whose live adapter must have started.
   */
  readonly deviceVaultPath: string;
  /**
  Whether the milestone just observed ends this phase.
   */
  readonly isSatisfied: (milestone: AppStartupMilestone) => boolean;

  /**
  The phase being waited out, named in the log and in the timeout message.
   */
  readonly phase: AppStartupPhase;

  /**
  This phase's budget.
   */
  readonly timeoutInMilliseconds: number;
}

/**
 * A startup probe the page answered.
 */
interface StartupProbeAnswered {
  /**
  The page's answer.
   */
  readonly probe: MobileVaultStartupProbeResult;
}

/**
 * A startup probe that could not run, and why.
 */
interface StartupProbeFailed {
  /**
  What the probe threw.
   */
  readonly error: unknown;

  /**
  What the failure says about the session.
   */
  readonly failure: WebViewProbeFailure;
}

/**
 * What one startup probe produced: the page's answer, or why it gave none.
 */
type StartupProbeOutcome = StartupProbeAnswered | StartupProbeFailed;

/**
 * Transport that communicates with Obsidian Mobile via Appium WebView JS injection.
 *
 * Evaluates expressions by switching to the `WEBVIEW_md.obsidian` context and
 * calling `execute()`. Manages vaults by writing to the WebView's `localStorage`
 * (which Obsidian uses as its vault registry on mobile) and pushing files to the device.
 */
export class AppiumTransport implements ObsidianTransport {
  /**
   * Indicates whether this transport is for a mobile platform. Always `true` for this transport.
   */
  public readonly isMobile = true;
  private readonly appId: string;
  private readonly appStartTimeoutInMilliseconds: number;
  /**
   * The driver of the current session. Replaced only by {@link replaceSession}.
   */
  private browser: Browser;
  private readonly deviceId: string;
  /**
   * The `process.on('exit')` handler that tears the channel down when nothing else will.
   */
  private disposeInputChannelOnExit: (() => void) | null = null;
  /**
   * The host half of the trusted-input channel: a CDP connection to the WebView, independent of the
   * Appium session, opened on demand on first evaluate and reused (see **L39**).
   */
  private inputChannel: null | WebViewCdpConnection = null;

  /**
   * Set once the trusted-input channel is known not to be openable here (iOS, a remote hub, no local
   * `adb`), so the attempt is not repeated on every evaluate.
   */
  private isInputChannelUnavailable = false;
  /**
   * Tracks whether the driver is currently switched to the WebView context.
   *
   * Set to `true` after a successful `switchContext(WEBVIEW_md.obsidian)`.
   * Reset to `false` when the context is known to be invalidated
   * (e.g. after `location.reload()` in {@link registerVault}).
   *
   * When `true`, {@link ensureWebViewContext} skips the expensive
   * `getContexts()` call (which runs `adb shell cat /proc/net/unix` and
   * can time out on slow emulators).
   */
  private isInWebViewContext = false;

  /**
   * Whether the previous eval ended in a cap overrun, so the next one is owed the recovery grace.
   *
   * The abandoned closure is still running in the guest, and Appium serializes commands per session, so
   * the next command queues behind whatever is left of it. See {@link AppiumTransport.evaluateWithinCap}.
   */
  private isRecoveringFromCapOverrun = false;

  private readonly isSessionOwner: boolean;

  /**
   * Set when a command answered that ChromeDriver's window is closed, so the next
   * {@link ensureWebViewContext} re-attaches it ({@link recoverWebViewWindow}) instead of
   * re-selecting the same context, which Appium treats as a no-op that keeps the dead handle.
   */
  private isWebViewWindowStale = false;
  private readonly layoutReadyTimeoutInMilliseconds: number;
  private readonly platform: 'android' | 'ios';
  private readonly replaceSessionCallback: (() => Promise<AppiumReplacementSession>) | undefined;
  private readonly scriptTimeoutInMilliseconds: number;
  private readonly shouldSweepLeftovers: boolean;
  private systemServerIdentity: SystemServerIdentity | undefined;
  private readonly systemThemeReadyTimeoutInMilliseconds: number;
  private readonly vaultBasePath: string;

  private readonly webviewTimeoutInMilliseconds: number;

  /**
   * Creates a new Appium transport.
   *
   * @param config - Appium transport configuration.
   */
  public constructor(config: AppiumTransportConfig) {
    this.browser = config.browser;
    this.deviceId = config.deviceId;
    this.isSessionOwner = config.isSessionOwner ?? true;
    this.layoutReadyTimeoutInMilliseconds = config.layoutReadyTimeoutInMilliseconds ?? DEFAULT_LAYOUT_READY_POLL_TIMEOUT_IN_MILLISECONDS;
    this.platform = config.platform;
    this.appId = config.appId ?? DEFAULT_APP_ID;
    this.appStartTimeoutInMilliseconds = config.appStartTimeoutInMilliseconds ?? DEFAULT_APP_START_POLL_TIMEOUT_IN_MILLISECONDS;
    this.replaceSessionCallback = config.replaceSession;
    this.scriptTimeoutInMilliseconds = config.scriptTimeoutInMilliseconds ?? DEFAULT_EVAL_CAP_IN_MILLISECONDS;
    this.shouldSweepLeftovers = config.shouldSweepLeftovers ?? true;
    this.systemServerIdentity = config.systemServerIdentity;
    this.systemThemeReadyTimeoutInMilliseconds = config.systemThemeReadyTimeoutInMilliseconds ?? DEFAULT_SYSTEM_THEME_READY_TIMEOUT_IN_MILLISECONDS;
    this.vaultBasePath = config.vaultBasePath ?? DEFAULT_VAULT_BASE_PATH[this.platform] ?? DEFAULT_ANDROID_VAULT_BASE_PATH;
    this.webviewTimeoutInMilliseconds = config.webviewTimeoutInMilliseconds ?? DEFAULT_WEBVIEW_POLL_TIMEOUT_IN_MILLISECONDS;
  }

  /**
   * Begins a console capture by stamping the device log with a unique marker.
   *
   * Uses `adb shell log` to write a marker into `logcat` at capture start so a
   * later {@link AppiumTransport.readConsoleCaptureSince} can slice out
   * everything the WebView logged afterwards — without the invasive `logcat -c`
   * buffer clear.
   *
   * @returns A handle carrying the unique marker.
   */
  public async beginConsoleCapture(): Promise<ConsoleCaptureHandle> {
    const marker = `${CONSOLE_CAPTURE_MARKER_TAG}_${randomUUID()}`;
    await exec(
      ['adb', '-s', this.deviceId, 'shell', 'log', '-t', CONSOLE_CAPTURE_MARKER_TAG, marker],
      { isQuiet: true, shouldIgnoreExitCode: true, timeoutInMilliseconds: ADB_LOG_MARKER_TIMEOUT_IN_MILLISECONDS }
    );
    return { marker };
  }

  /**
   * Captures a PNG screenshot of the device's screen.
   *
   * The image is always the device's native framebuffer — there is no mobile
   * equivalent of the desktop viewport override, so
   * {@link CaptureScreenshotParams.widthInPixels} /
   * {@link CaptureScreenshotParams.heightInPixels} are ignored. Size a mobile
   * capture by choosing an AVD whose screen geometry already matches what the
   * image has to be.
   *
   * @param _params - Capture parameters. Ignored on mobile: `cwd` does not select a window (vault targeting is via localStorage), and the size cannot be overridden.
   * @returns The raw PNG bytes.
   * @throws Error if the driver returns data that is not a PNG.
   */
  // eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `CaptureScreenshotParams` is one bag shared by the `captureScreenshot` of both transports, so no per-owner name can satisfy both.
  public async captureScreenshot(_params: CaptureScreenshotParams): Promise<Uint8Array> {
    const bytes = decodeBase64Png(await this.browser.takeScreenshot());
    if (!isPng(bytes)) {
      throw new Error('Appium screenshot error: takeScreenshot returned data that is not a PNG.');
    }

    return bytes;
  }

  /**
   * Runs a full garbage collection in Obsidian Mobile's WebView, through `HeapProfiler.collectGarbage` on the same
   * debugger connection the trusted-input channel uses (AGENTS.md L39).
   *
   * @param _cwd - Unused: the transport drives one WebView, whichever vault it shows.
   * @throws Error when the WebView's debugger cannot be reached (iOS, a remote hub), since a leak check that
   *   collected nothing would pass on a leak.
   */
  public async collectGarbage(_cwd: string): Promise<void> {
    await this.ensureWebViewContext();
    await this.ensureInputChannel();
    const channel = this.inputChannel;
    if (!channel?.isOpen) {
      throw new Error('Cannot collect garbage on this device: the WebView debugger connection is unavailable (it needs local adb on Android).');
    }

    await channel.send('HeapProfiler.collectGarbage');
  }

  /**
   * Says what happened to the page after an evaluation came back with no result (AGENTS.md L90).
   *
   * Asks the page the WebView shows now how old it is and whether it carries the harness namespace, and reads
   * the device log for a renderer or app process going away. Never throws: a probe that fails is reported in the
   * paragraph it returns.
   *
   * @param evalStartedAtInMilliseconds - Host time when the lost evaluation started.
   * @returns One paragraph for the error message.
   */
  public async describeLostEvalResult(evalStartedAtInMilliseconds: number): Promise<string> {
    let pageState: LostEvalPageState | null = null;
    let probeError: string | undefined;
    try {
      const raw = await this.evaluate(LOST_EVAL_PAGE_STATE_PROBE_EXPRESSION, { cwd: '' });
      pageState = parseLostEvalPageState(raw);
      if (pageState === null) {
        probeError = `the probe answered ${raw}`;
      }
    } catch (error: unknown) {
      probeError = errorToString(error);
    }

    const sinceEvalStartInMilliseconds = Date.now() - evalStartedAtInMilliseconds;

    let logLines: string[] = [];
    try {
      const dump = await exec(
        ['adb', '-s', this.deviceId, 'logcat', '-d', '-v', 'time', '-t', String(LOST_EVAL_LOGCAT_LINE_COUNT)],
        { isQuiet: true, shouldIgnoreExitCode: true, timeoutInMilliseconds: LOGCAT_DUMP_TIMEOUT_IN_MILLISECONDS }
      );
      logLines = selectPageReplacementLogLines(dump);
    } catch (error: unknown) {
      log(`[appium-transport] Could not read the device log for a lost eval: ${errorToString(error)}`);
    }

    const diagnosis = describeLostEvalPage({ logLines, pageState, sinceEvalStartInMilliseconds, ...(probeError !== undefined && { probeError }) });
    log(`[appium-transport] Eval result lost: ${diagnosis}`);
    return diagnosis;
  }

  /**
   * Ends the Appium session.
   *
   * Only deletes the session if this transport owns it. Transports created
   * via `attach()` (test workers reusing the global setup's session) skip
   * deletion so the session remains available for the owning process.
   */
  public async dispose(): Promise<void> {
    await this.disposeInputChannel();

    if (this.isSessionOwner) {
      await this.browser.deleteSession();
    }
  }

  /**
   * Synchronous teardown for `process.on('exit')` handlers.
   *
   * Only the trusted-input channel needs it: the Appium session is the owning process's to end, and an
   * abrupt exit is exactly when the async {@link AppiumTransport.dispose} never runs — which would strand
   * the adb port forward on the device.
   */
  public disposeSync(): void {
    const channel = this.inputChannel;
    this.inputChannel = null;
    this.unregisterInputChannelExitHandler();
    channel?.disposeSync();
  }

  /**
   * Evaluates a JavaScript expression inside Obsidian Mobile's WebView.
   *
   * Switches to the `WEBVIEW_md.obsidian` context, executes the expression,
   * and returns the result string.
   *
   * @param expression - The JavaScript expression to evaluate.
   * @param _options - Evaluation options (cwd is not used on mobile — vault targeting is via localStorage).
   * @returns The normalized result string.
   */
  // eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `TransportEvalOptions` is one bag shared by the `evaluate` of both transports, so no per-owner name can satisfy both.
  public async evaluate(expression: string, _options: TransportEvalOptions): Promise<string> {
    try {
      return await this.evaluateRetryingClosedWindow(expression);
    } catch (error: unknown) {
      // Not retried: the closure may have run part of the way.
      await this.throwIfFrameworkFailed(error, error instanceof EvalCapExceededError);
      throw error;
    }
  }

  /**
   * Returns the session connection info needed to reattach to this session
   * from another process (e.g. a test worker).
   *
   * @returns The session ID and device ID.
   */
  public getSessionInfo(): AppiumSessionInfo {
    return {
      deviceId: this.deviceId,
      sessionId: this.browser.sessionId,
      ...(this.systemServerIdentity !== undefined && { systemServerIdentity: this.systemServerIdentity })
    };
  }

  /**
   * Makes sure Obsidian has the pushed files in its vault, when it has that vault open (AGENTS.md L53).
   *
   * Each file is offered to Obsidian up to {@link PUSHED_FILE_INDEX_ATTEMPT_COUNT} times. Throws naming the files
   * that are on the device and still not in the vault. A file the app moved or deleted since the push is logged.
   *
   * Leaves an app that is not running alone, because its next start lists the vault. One in the background is
   * brought to the front, as every eval does.
   *
   * @param vaultPath - The host vault path the files were pushed from.
   * @param relativePaths - The vault-relative paths of the pushed files, with `/` separators.
   */
  public async indexPushedFiles(vaultPath: string, relativePaths: readonly string[]): Promise<void> {
    let pending = selectIndexablePushedFiles(relativePaths);
    if (pending.length === 0) {
      return;
    }

    const deviceVaultPath = this.getDeviceVaultPath(vaultPath);
    if (await this.browser.queryAppState(this.appId) <= APP_STATE_NOT_RUNNING) {
      log(`[appium-transport] Obsidian is not running, so the files pushed to ${deviceVaultPath} are left for its next start.`);
      return;
    }
    await this.preflightCheck(vaultPath);

    for (let attempt = 1; attempt <= PUSHED_FILE_INDEX_ATTEMPT_COUNT; attempt++) {
      if (attempt > 1) {
        await delay(PUSHED_FILE_INDEX_RETRY_DELAY_IN_MILLISECONDS);
      }

      const notIndexed: string[] = [];
      while (pending.length > 0) {
        const input = JSON.stringify({
          budgetInMilliseconds: PUSHED_FILE_INDEX_BUDGET_IN_MILLISECONDS,
          deviceVaultPath,
          relativePaths: pending.slice(0, PUSHED_FILE_INDEX_BATCH_SIZE)
        });
        const raw = await this.evaluate(`(${indexPushedFilesInVault.toString()})(${input}).then((result) => JSON.stringify(result))`, { cwd: vaultPath });
        if (raw === NO_OUTPUT) {
          throw new Error(`Obsidian gave no answer when asked to index the files pushed to ${deviceVaultPath}: its page went away.`);
        }

        const result = JSON.parse(raw) as IndexPushedFilesInVaultResult;
        if (!result.isVaultOpen) {
          log(`[appium-transport] Obsidian does not have ${deviceVaultPath} open, so the pushed files are left for its next start.`);
          return;
        }

        if (result.goneRelativePaths.length > 0) {
          log(`[appium-transport] Pushed file(s) no longer on the device, moved or deleted by the app: ${result.goneRelativePaths.join(', ')}`);
        }
        notIndexed.push(...result.notIndexedRelativePaths);
        pending = [...result.remainingRelativePaths, ...pending.slice(PUSHED_FILE_INDEX_BATCH_SIZE)];
      }

      if (notIndexed.length === 0) {
        return;
      }
      log(
        `[appium-transport] Obsidian did not take ${String(notIndexed.length)} pushed file(s) into the vault `
          + `(attempt ${String(attempt)} of ${String(PUSHED_FILE_INDEX_ATTEMPT_COUNT)}): ${notIndexed.join(', ')}`
      );
      pending = notIndexed;
    }

    throw new Error(buildPushedFilesNotIndexedMessage({
      attemptCount: PUSHED_FILE_INDEX_ATTEMPT_COUNT,
      deviceVaultPath,
      relativePaths: pending
    }));
  }

  /**
   * Verifies that the Obsidian app is running and the WebView is available.
   *
   * @param _vaultPath - Not used on mobile.
   */
  public async preflightCheck(_vaultPath: string): Promise<void> {
    log('[appium-transport] Running preflight check...');
    try {
      await this.bringAppToForeground();
      await this.ensureWebViewContext();
    } catch (error: unknown) {
      await this.throwIfFrameworkFailed(error, true);
      throw error;
    }
    log('[appium-transport] Preflight check passed.');
  }

  /**
   * Pushes vault files to the device via compressed `adb push`.
   *
   * Creates a tar.gz archive of the local vault directory, pushes it to the
   * device as a single file, and extracts it in-place. This avoids the
   * webdriver `RangeError` on large base64 payloads and is significantly
   * faster than per-file `browser.pushFile()` calls.
   *
   * The session is pinged throughout, since the push sends Appium no command
   * and a large vault outlasts Appium's idle timeout.
   *
   * @param vaultPath - The vault path (used as the vault directory name on device).
   * @param _files - Map of relative file paths to content buffers (unused — adb pushes the directory directly).
   */
  public async pushFiles(vaultPath: string, _files: Record<string, Uint8Array>): Promise<void> {
    await this.keepSessionAliveDuring(async () => {
      await this.pushVaultArchive(vaultPath);
    });
  }

  /**
   * Dumps `adb logcat` and returns the WebView console/error output logged
   * since the marker from {@link AppiumTransport.beginConsoleCapture}.
   *
   * Filters to the Chromium/WebView tags that carry JS `console.*` output and
   * uncaught errors, and caps the result length. Bounded, post-hoc,
   * failure-path-only — never a live monitor.
   *
   * @param handle - The capture handle (or `null` when capture never started).
   * @returns The captured console/error text, or `null` if nothing relevant was logged.
   */
  public async readConsoleCaptureSince(handle: ConsoleCaptureHandle | null): Promise<null | string> {
    if (!handle) {
      return null;
    }

    const dump = await exec(
      ['adb', '-s', this.deviceId, 'logcat', '-d', '-v', 'time'],
      { isQuiet: true, shouldIgnoreExitCode: true, timeoutInMilliseconds: LOGCAT_DUMP_TIMEOUT_IN_MILLISECONDS }
    );

    const markerIndex = dump.lastIndexOf(handle.marker);
    const region = markerIndex === -1 ? dump : dump.slice(markerIndex + handle.marker.length);
    const relevant = region
      .split('\n')
      .filter((line) => CONSOLE_CAPTURE_TAG_RE.test(line))
      .join('\n')
      .trim();

    return relevant ? relevant.slice(-CONSOLE_CAPTURE_TAIL_MAX_LENGTH) : null;
  }

  /**
   * Registers a vault on mobile by pushing files and configuring localStorage.
   *
   * The registration flow:
   * 1. Push a minimal `.obsidian/app.json` to the device so Obsidian recognizes the vault —
   *    **unless one is already there**, which is the usual case, since `register` pushes the
   *    whole vault first and that carries the run's real `app.json` across. See
   *    {@link pushObsidianMarker}: the marker is a truncating overwrite, so pushing it
   *    unconditionally destroyed the headless defaults it had just been handed.
   * 2. Switch to the WebView context
   * 3. Add the vault to localStorage (`mobile-external-vaults`, `mobile-selected-vault`,
   *    `enable-plugin-<path>`)
   * 4. Trigger `location.reload()` so Obsidian re-reads localStorage and opens the vault
   * 5. Wait for `globalThis.app` to exist (the app's cold start), then — on a
   *    separate, tighter budget — for `app.workspace.layoutReady`
   *
   * Existing vault registrations in localStorage are preserved (append, not
   * overwrite) — except the **harness's own** `temp-vault-*` registrations from
   * earlier runs, which are pruned when {@link AppiumTransportConfig.shouldSweepLeftovers}
   * is on. Their directories are already gone (the factory sweeps them before
   * the app launches), and it is this registry — not the filesystem — that
   * Obsidian enumerates at startup, so leaving them is what makes each failed
   * run slow the next one down.
   *
   * When the Android framework restarts on the way, the session is replaced and the vault is registered once more
   * (AGENTS.md L112). The vault's files are on the device's storage, which the restart does not touch.
   *
   * @param vaultPath - The absolute path to the vault on the host machine.
   */
  public async registerVault(vaultPath: string): Promise<void> {
    try {
      await this.registerVaultOnce(vaultPath);
      return;
    } catch (error: unknown) {
      if (error instanceof PackageUpdateKillError) {
        throw error;
      }

      const failure = await this.findFrameworkFailure({ shouldCheckActivityManager: true, shouldWaitForWatchdog: this.replaceSessionCallback !== undefined });
      if (failure === null) {
        throw error;
      }

      const frameworkError = new AndroidFrameworkFailureError({ cause: error, failure });
      if (failure.kind !== 'restarted' || this.replaceSessionCallback === undefined) {
        throw frameworkError;
      }

      log(`[appium-transport] ${frameworkError.message}\nThe run reported: ${errorToString(error)}\nReplacing the session and registering the vault once more.`);
      await this.replaceSession(this.replaceSessionCallback);
    }

    try {
      await this.registerVaultOnce(vaultPath);
    } catch (error: unknown) {
      await this.throwIfFrameworkFailed(error, true);
      throw error;
    }
  }

  /**
   * Unregisters a vault on mobile by removing it from localStorage.
   *
   * Preserves other vault registrations. If the unregistered vault was selected,
   * switches to the first remaining vault (or clears the selection).
   *
   * The vault's **files are then removed from the device over `adb`, whether or
   * not the `localStorage` step succeeded** — deliberately, because the
   * `localStorage` step goes through the WebView and a dead WebView is exactly
   * what most Android failures are. Routing the removal through the app was what
   * made every failed run leak its vault (`Vault cleanup error (non-fatal): no
   * such window`), so the filesystem-level removal must not depend on it.
   *
   * @param vaultPath - The absolute path to the vault on the host machine.
   */
  public async unregisterVault(vaultPath: string): Promise<void> {
    const deviceVaultPath = this.getDeviceVaultPath(vaultPath);

    try {
      await this.ensureWebViewContext();
      await this.reportWriteLossRewrites();

      await this.browser.execute((path: string) => {
        const existing = JSON.parse(localStorage.getItem('mobile-external-vaults') ?? '[]') as string[];
        const filtered = existing.filter((v) => v !== path);
        localStorage.setItem('mobile-external-vaults', JSON.stringify(filtered));
        localStorage.removeItem(`enable-plugin-${path}`);
        if (localStorage.getItem('mobile-selected-vault') === path) {
          if (filtered.length > 0) {
            localStorage.setItem('mobile-selected-vault', filtered[0] ?? '');
          } else {
            localStorage.removeItem('mobile-selected-vault');
          }
        }
      }, deviceVaultPath);
    } catch (error: unknown) {
      log(
        `[appium-transport] Could not deregister ${deviceVaultPath} from localStorage `
          + `(${String(error)}); removing its files anyway.`
      );
    }

    await this.removeDeviceVaultDirectory(deviceVaultPath);
  }

  /**
   * Activates the app when it is not in the foreground.
   *
   * A new session does not guarantee it: with `noReset`, Appium skips the launch when the app's process
   * exists, and a broadcast receiver alone can have started that process (an `adb install -r` does, through
   * the home-screen widgets' package-replaced receiver). Such a process has no activity and so no WebView.
   */
  private async bringAppToForeground(): Promise<void> {
    const state = await this.browser.queryAppState(this.appId);
    log(`[appium-transport] App state: ${String(state)} (need ${String(APP_STATE_FOREGROUND)}=foreground)`);
    if (state === APP_STATE_FOREGROUND) {
      return;
    }

    log(`[appium-transport] Activating app ${this.appId}...`);
    this.isInWebViewContext = false;
    await this.browser.activateApp(this.appId);
    await delay(APP_RESTART_DELAY_IN_MILLISECONDS);
  }

  /**
   * Closes the trusted-input channel, if one is open.
   */
  private async disposeInputChannel(): Promise<void> {
    const channel = this.inputChannel;
    this.inputChannel = null;
    this.unregisterInputChannelExitHandler();
    await channel?.dispose();
  }

  /**
   * Opens the trusted-input channel if it is not already open, and re-opens it if the WebView went away.
   *
   * Installs a `Runtime.addBinding` function on the page and services every call to it for the life of the
   * connection. The binding is exposed on *every* execution context of the page, so it survives the
   * `location.reload()` that {@link AppiumTransport.registerVault} performs; only a full app restart, which
   * destroys the WebView target, needs the reconnect below.
   */
  private async ensureInputChannel(): Promise<void> {
    if (this.inputChannel?.isOpen || this.isInputChannelUnavailable) {
      return;
    }

    // The channel is reachable only over local `adb`, so it does not exist on iOS or against a remote hub
    // (BrowserStack). Those are supported transports, so this stays **best-effort**: a run that never
    // drives input must not fail because the channel could not be opened. A run that *does* drive input
    // gets a legible error from the renderer's own guard, which names the missing channel.
    if (this.platform !== 'android') {
      this.isInputChannelUnavailable = true;
      return;
    }

    await this.disposeInputChannel();

    try {
      const connection = await connectToWebViewCdp({ appId: this.appId, deviceId: this.deviceId });
      await connection.send('Runtime.enable');
      await connection.send('Runtime.addBinding', { name: MOBILE_INPUT_BINDING_NAME });
      connection.on('Runtime.bindingCalled', (params) => {
        if (params['name'] !== MOBILE_INPUT_BINDING_NAME) {
          return;
        }

        const payload = params['payload'];
        // Deliberately not awaited: this runs while the renderer's `Execute Script` is still pending, and
        // that is the whole point — the request is serviced concurrently and answered by resolving the
        // renderer's promise over this same socket. It handles its own failures, so nothing reaches here.
        this.handleInputRequest(connection, typeof payload === 'string' ? payload : '').catch(() => {
          // Unreachable: `handleInputRequest` never rejects.
        });
      });

      this.inputChannel = connection;

      // Self-cleaning, deliberately: this transport can be created straight from a test worker, with no
      // `coreSetup` owning its lifecycle and therefore nothing that ever calls `dispose`/`disposeSync` —
      // which is how a run leaves its adb port forward stranded on the device (observed 2026-08-30). The
      // handler is removed again on disposal so reconnects do not stack listeners.
      this.disposeInputChannelOnExit = (): void => {
        connection.disposeSync();
      };
      process.once('exit', this.disposeInputChannelOnExit);

      log('[appium-transport] Trusted-input channel open.');
    } catch (error: unknown) {
      // Give up for the life of the transport rather than paying an `adb` round-trip on every eval.
      // A socket that merely *closed* after a successful connect is a different case — `isOpen` is false
      // there while this flag stays unset, so the reconnect above still runs.
      this.isInputChannelUnavailable = true;
      log(`[appium-transport] Trusted input is unavailable on this device: ${errorToString(error)}`);
    }
  }

  /**
   * Switches the driver to the `WEBVIEW_md.obsidian` context.
   *
   * If the context was already verified (cached via {@link isInWebViewContext}),
   * returns immediately without calling `getContexts()` — which runs
   * `adb shell cat /proc/net/unix` and can time out on slow emulators.
   *
   * Polls until the context becomes available (the app may still be loading).
   * Uses the `WEBVIEW_md.obsidian` context specifically to avoid connecting
   * to Chrome or other WebViews on the device.
   *
   * The context alone does not name a page: since Obsidian 1.16.2 the phone app's sidebars are pages of
   * their own in it, so {@link selectMainWebViewWindow} picks the app's one after every switch.
   */
  private async ensureWebViewContext(): Promise<void> {
    if (this.isWebViewWindowStale) {
      // Clears the flag before it can call back in here, so this never recurses.
      await this.recoverWebViewWindow();
      await this.waitForAppAfterWindowRecovery();
    }

    if (this.isInWebViewContext) {
      return;
    }

    const deadline = Date.now() + this.webviewTimeoutInMilliseconds;
    let lastSwitchError: unknown;
    log(`[appium-transport] Waiting for ${WEBVIEW_CONTEXT_PREFIX} context (timeout=${String(this.webviewTimeoutInMilliseconds)}ms)...`);

    while (Date.now() < deadline) {
      const contexts = await this.browser.getContexts();
      const obsidianContext = contexts.find((context): context is string => typeof context === 'string' && context.startsWith(WEBVIEW_CONTEXT_PREFIX));

      if (obsidianContext) {
        log(`[appium-transport] Found WebView context: ${obsidianContext}`);
        try {
          await this.browser.switchContext(obsidianContext);
          const { handle, windowCount } = await selectMainWebViewWindow(this.browser);
          if (windowCount > 1) {
            log(`[appium-transport] Selected Obsidian's main window ${handle} (of ${String(windowCount)}).`);
          }
          this.isInWebViewContext = true;
          return;
        } catch (error: unknown) {
          // Not worth a retry even when Appium could start a new ChromeDriver session: the relaunched Obsidian can stay
          // on a blank page for the whole app-start budget (AGENTS.md L111).
          await this.throwIfStoppedByPackageUpdate(error);
          lastSwitchError = error;
          log(`[appium-transport] Could not switch to Obsidian's page: ${String(error)}. Resetting to NATIVE_APP before retrying...`);
          try {
            await this.browser.switchContext('NATIVE_APP');
          } catch (resetError: unknown) {
            log(`[appium-transport] NATIVE_APP reset also failed: ${String(resetError)}`);
          }
        }
      }

      log(`[appium-transport] WebView not ready, available contexts: ${JSON.stringify(contexts)}. Retrying...`);
      await delay(WEBVIEW_POLL_INTERVAL_IN_MILLISECONDS);
    }

    if (lastSwitchError !== undefined) {
      throw new Error(
        `Could not switch to Obsidian's page in the ${WEBVIEW_CONTEXT_PREFIX} context within ${String(this.webviewTimeoutInMilliseconds)}ms: ${errorToString(lastSwitchError)}`,
        { cause: lastSwitchError }
      );
    }

    throw new Error(`No ${WEBVIEW_CONTEXT_PREFIX} context found within ${String(this.webviewTimeoutInMilliseconds)}ms. Is the Obsidian app fully loaded?`);
  }

  /**
   * One attempt of {@link AppiumTransport.evaluate}.
   *
   * @param expression - The JavaScript expression to evaluate.
   * @returns The normalized result string.
   */
  private async evaluateOnce(expression: string): Promise<string> {
    await this.ensureWebViewContext();
    await this.ensureInputChannel();

    try {
      /*
       * The cap is enforced HERE, on the Node side, and not by the `timeouts.script` capability the
       * Session also declares. Measured on a live emulator: the capability is accepted and reads
       * Back as 30000 in the WebView context, and nothing ever enforces it — over-cap closures in both the
       * Sleeping and the spinning shape, with and without an explicit `setTimeouts`, ran past a 60s ceiling
       * Without WebDriver raising `script timeout` even once. What actually happens past roughly half a
       * Minute is worse than a late answer: the closure COMPLETES in the guest on schedule (timers armed at
       * 30s and 40s fired within ~13ms of nominal, on a visible and focused page) and its Execute Script
       * Response never reaches this client — so the promise below simply never settles.
       *
       * A hang is the one failure mode a test author cannot act on, so the wait is bounded here.
       */
      const result = await this.evaluateWithinCap(`return (${expression})`);

      return result ?? NO_OUTPUT;
    } catch (error: unknown) {
      /*
       * A cap overrun is the one failure here that says nothing about the context: the closure outstayed
       * Its budget, the WebView is still the WebView. Resetting the flag would charge the NEXT eval a
       * ~17s `switchContext` (**L19**) to recover from something that was never lost.
       */
      if (error instanceof EvalCapExceededError) {
        throw error;
      }

      // Context may have been lost mid-execution (e.g. page reload).
      this.isInWebViewContext = false;
      if (classifyWebViewProbeFailure(error) === 'window-closed') {
        this.isWebViewWindowStale = true;
      }

      /*
       * Kept as a fast path even though this driver was measured never raising it: it costs nothing,
       * It is the correct translation if a future driver does enforce the capability, and it keeps the two
       * Transports reporting one error for one condition.
       */
      if (isScriptTimeoutError(error)) {
        throw new EvalCapExceededError({
          capInMilliseconds: this.scriptTimeoutInMilliseconds,
          cause: error,
          optionName: 'scriptTimeoutInMilliseconds',
          transportName: 'Android (Appium)'
        });
      }

      await this.throwIfStoppedByPackageUpdate(error);
      throw error;
    }
  }

  /**
   * Runs an eval, once more when it found ChromeDriver's window closed.
   *
   * @param expression - The JavaScript expression to evaluate.
   * @returns The normalized result string.
   */
  private async evaluateRetryingClosedWindow(expression: string): Promise<string> {
    try {
      return await this.evaluateOnce(expression);
    } catch (error: unknown) {
      /*
       * ChromeDriver answers `no such window` when the page it was attached to is gone, before it runs
       * The script, so the closure never started and running it again is safe. An intent that brings
       * Obsidian's activity back to the front (a share sheet, `am start`) leaves exactly that dead handle
       * (AGENTS.md L81). So the window is re-attached and the eval retried ONCE, in place: failing this
       * Eval and fixing only the next one made every caller write its own retry.
       */
      if (classifyWebViewProbeFailure(error) !== 'window-closed') {
        throw error;
      }

      log(`[appium-transport] Eval found ChromeDriver's window closed; re-attaching the WebView and retrying once: ${errorToString(error)}`);
      return await this.evaluateOnce(expression);
    }
  }

  /**
   * Runs one Execute Script under the per-eval cap, raising {@link EvalCapExceededError} if it outlasts it.
   *
   * The cap covers the script ALONE — `ensureWebViewContext` and `ensureInputChannel` run before it,
   * because a `switchContext` legitimately costs ~17s (**L19**) and charging that to a test's own budget
   * would report the harness's setup as the test's overrun.
   *
   * The abandoned request is deliberately left in flight rather than cancelled. Nothing can cancel it:
   * `Runtime.terminateExecution` over the transport's own CDP channel was measured releasing nothing,
   * and a guest-side abort hook could not even be installed in time. What the same runs did show is that
   * the session usually keeps serving — a vault read-back was answered 528ms after one such abandonment,
   * with the session free — so bounding the wait costs a test its closure, not the rest of its suite.
   *
   * @param script - The script to run, already wrapped in its `return (...)`.
   * @returns The script's result.
   */
  // eslint-disable-next-line typescript-dev-toolkit/no-undefined-return-type -- Mirrors WebdriverIO's `browser.execute`, whose script can return `undefined`.
  private async evaluateWithinCap(script: string): Promise<null | string | undefined> {
    /*
     * The eval AFTER an overrun gets a grace period on top of the cap, and this is not generosity. Appium
     * Serializes commands per session, and an abandoned closure keeps running in the guest — so the next
     * Command queues behind whatever is left of it and, on the bare cap, is capped in its turn. That is
     * Measured: with the cap firing at 30s against a 40s closure, the following vault read-back failed at
     * 30 206ms, while the same read-back issued after the closure had finished was answered in 528ms.
     *
     * Waiting on the abandoned request instead would not work: that promise is the one that never settles.
     * What frees the session is the GUEST finishing, on a schedule this side cannot know — so the grace is
     * a ceiling, not a delay. It costs nothing when the session comes back promptly, which is the norm.
     */
    const budgetInMilliseconds = this.isRecoveringFromCapOverrun
      ? this.scriptTimeoutInMilliseconds + CAP_RECOVERY_GRACE_IN_MILLISECONDS
      : this.scriptTimeoutInMilliseconds;
    this.isRecoveringFromCapOverrun = false;

    let capTimer: NodeJS.Timeout | undefined;

    const cap = new Promise<never>((_resolve, reject) => {
      capTimer = setTimeout(() => {
        this.isRecoveringFromCapOverrun = true;
        reject(
          new EvalCapExceededError({
            capInMilliseconds: budgetInMilliseconds,
            cause: new Error(`The Appium Execute Script carrying this closure did not answer within ${String(budgetInMilliseconds)}ms.`),
            optionName: 'scriptTimeoutInMilliseconds',
            transportName: 'Android (Appium)'
          })
        );
      }, budgetInMilliseconds);
    });

    try {
      return await Promise.race([
        this.browser.execute<null | string | undefined, []>(script),
        cap
      ]);
    } finally {
      if (capTimer !== undefined) {
        clearTimeout(capTimer);
      }
    }
  }

  /**
   * Finds out whether the Android framework failed since the session was created (AGENTS.md L112).
   *
   * A healthy framework costs one `adb shell` round-trip, two with
   * {@link AppiumTransportFindFrameworkFailureParams.shouldCheckActivityManager}. Services that are missing mean a
   * restart in progress, so that is polled until the new identity shows.
   *
   * @param params - What to ask, and how long to wait.
   * @returns The failure, or `null` when none is proven.
   */
  private async findFrameworkFailure(params: AppiumTransportFindFrameworkFailureParams): Promise<FrameworkFailure | null> {
    const { shouldCheckActivityManager, shouldWaitForWatchdog } = params;
    const baseline = this.systemServerIdentity;
    if (this.platform !== 'android' || baseline === undefined) {
      return null;
    }

    const start = Date.now();
    let deadline = start + FRAMEWORK_RESTART_SETTLE_TIMEOUT_IN_MILLISECONDS;
    let isBlocked = false;

    do {
      const probe = await this.probeFramework();
      if (probe === null) {
        break;
      }

      const verdict = resolveFrameworkProbeVerdict({ baseline, probe });
      if (verdict.kind === 'restarted') {
        return {
          kind: 'restarted',
          logLine: parseSystemServerDeathLine(await this.queryDevice(SYSTEM_SERVER_DEATH_QUERY)),
          restart: verdict
        };
      }

      if (verdict.kind === 'ready') {
        if (!shouldCheckActivityManager || !checkIsActivityManagerBlocked(await this.queryDevice(ACTIVITY_MANAGER_PROBE_SCRIPT))) {
          return null;
        }

        if (!shouldWaitForWatchdog) {
          return { kind: 'blocked' };
        }

        if (!isBlocked) {
          isBlocked = true;
          deadline = start + WATCHDOG_RESTART_TIMEOUT_IN_MILLISECONDS;
          log(`[appium-transport] ActivityManager does not answer on device ${this.deviceId}; waiting for Android's watchdog to restart the framework...`);
        }
      }

      await delay(FRAMEWORK_FAILURE_POLL_INTERVAL_IN_MILLISECONDS);
    } while (Date.now() < deadline);

    return isBlocked ? { kind: 'blocked' } : null;
  }

  /**
   * Converts a host-side vault path to the device-side path.
   *
   * @param vaultPath - Absolute path on the host machine.
   * @returns The device-side vault path.
   */
  private getDeviceVaultPath(vaultPath: string): string {
    return `${this.vaultBasePath}${extractVaultName(vaultPath)}`;
  }

  /**
   * Services one input request from the renderer: inject, then resolve the renderer's promise.
   *
   * Every failure path still resolves that promise — with an error message the renderer re-throws — because
   * a request that is silently dropped would hang the closure until the whole run times out, and report
   * nothing about why.
   *
   * @param connection - The channel the request arrived on.
   * @param payload - The raw JSON payload the binding was called with.
   */
  private async handleInputRequest(connection: WebViewCdpConnection, payload: string): Promise<void> {
    let requestId = '';
    try {
      const { id, request } = JSON.parse(payload) as MobileInputEnvelope;
      requestId = id;

      // Exactly-once across every attached host. `Runtime.bindingCalled` is broadcast to ALL attached
      // CDP sessions, so without this each process injects the gesture again: measured 2026-09-10, a
      // Vitest main process and its worker serviced request `id=1` in the same millisecond, and one
      // `clickElement` reached the page as two `pointerdown` / `touchstart` pairs.
      //
      // A LOSER MUST RETURN SILENTLY: the winner is the one that injects and the one that resolves the
      // renderer's promise, so answering here as well would resolve a request whose gesture this
      // process never sent.
      const claim = await connection.send('Runtime.evaluate', { expression: buildClaimInputExpression(id), returnByValue: true });
      if (!checkInputClaimGranted(claim)) {
        return;
      }

      await connection.sendAll(toCdpInputCommands(request, readEarlyEndedCompositionText(claim) ?? undefined));
      await connection.send('Runtime.evaluate', { expression: buildResolveInputExpression(id) });
    } catch (error: unknown) {
      const message = errorToString(error);
      log(`[appium-transport] Trusted input failed: ${message}`);
      if (!requestId) {
        return;
      }

      try {
        await connection.send('Runtime.evaluate', { expression: buildResolveInputExpression(requestId, message) });
      } catch {
        // The socket is gone; the renderer's own timeout is the remaining backstop.
      }
    }
  }

  /**
   * Answers whether the device already holds a usable `app.json` at the given path.
   *
   * Reads the file rather than testing for it, for the reason
   * {@link pushObsidianMarker} spells out: only output that parses as a JSON
   * **object** counts as present, so a merged stderr, an empty file, or a read that
   * failed outright all answer `false` and let the caller push. Never throws — a
   * probe that cannot answer is an answer of `false`.
   *
   * @param remoteMarker - The device-side `app.json` path.
   * @returns `true` when the device holds an `app.json` that parses as a JSON object.
   */
  private async hasDeviceAppJson(remoteMarker: string): Promise<boolean> {
    let output: string;
    try {
      output = await exec(['adb', '-s', this.deviceId, 'shell', 'cat', remoteMarker], {
        isQuiet: true,
        shouldIgnoreExitCode: true,
        timeoutInMilliseconds: ADB_MARKER_READ_TIMEOUT_IN_MILLISECONDS
      });
    } catch (error: unknown) {
      log(`[appium-transport] Could not read ${remoteMarker} (treating it as absent): ${errorToString(error)}`);
      return false;
    }

    try {
      const parsed: unknown = JSON.parse(output);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }

  /**
   * Installs the write-loss guard (see `android-write-loss-guard.ts`) in the
   * vault the page just opened.
   *
   * Here rather than in a per-worker setup file because every vault open goes
   * through {@link registerVault}'s reload, which discards the page and any guard
   * installed in it, and because this reaches every framework (L6) and every
   * consumer at once. Best-effort: a guard that cannot be installed is logged and
   * the run goes on, exactly as it did before the guard existed.
   */
  private async installWriteLossGuard(): Promise<void> {
    try {
      const result = await this.browser.execute(installAndroidWriteLossGuard);
      if (result === 'no-vault-adapter') {
        log('[appium-transport] Write-loss guard not installed: the opened vault has no adapter yet.');
      }
    } catch (error: unknown) {
      log(`[appium-transport] Could not install the write-loss guard: ${errorToString(error)}`);
    }
  }

  /**
   * Runs work that sends no Appium command, pinging the session meanwhile so
   * Appium does not end it as idle.
   *
   * Appium ends a session that receives no command for `newCommandTimeout`
   * (300 s), and a vault push talks only to `adb`. A 35,544-note vault took
   * 7.6 min to unpack on the device, after which the session was gone and setup
   * failed at the next `contexts` call with `A session is either terminated or
   * not started`. `getAppiumContext` is answered by Appium itself, so the ping
   * costs one local round-trip and changes nothing. A failed ping is logged and
   * the work goes on: the work, not the ping, decides the outcome.
   *
   * @param callback - The work to run.
   */
  private async keepSessionAliveDuring(callback: () => Promise<void>): Promise<void> {
    const interval = setInterval(() => {
      this.browser.getAppiumContext().catch((error) => {
        log(`[appium-transport] Session keep-alive ping failed: ${errorToString(error)}`);
      });
    }, SESSION_KEEP_ALIVE_INTERVAL_IN_MILLISECONDS);
    try {
      await callback();
    } finally {
      clearInterval(interval);
    }
  }

  /**
   * Lists the vault-relative paths of the files the vault push lost: empty on the device, not on the host.
   *
   * @param vaultPath - The host vault directory.
   * @param deviceVaultPath - The device-side vault directory.
   * @returns The lost files.
   */
  private async listLostPushedFiles(vaultPath: string, deviceVaultPath: string): Promise<string[]> {
    const output = await exec(['adb', '-s', this.deviceId, 'shell', ...buildEmptyDeviceFileQuery({ deviceVaultPath })], { isQuiet: true });
    return selectLostPushedFiles({
      emptyDeviceRelativePaths: parseEmptyDeviceFiles({ deviceVaultPath, output }),
      getHostFileSize: async (relativePath) => getHostVaultFileSize(vaultPath, relativePath)
    });
  }

  /**
   * Runs one framework probe.
   *
   * @returns The parsed probe, or `null` when the device did not answer.
   */
  private async probeFramework(): Promise<FrameworkProbe | null> {
    const output = await this.queryDevice(buildFrameworkProbeScript());
    // `adb` prints its own errors (`device offline`) into the output, so only what the script itself prints is an answer.
    return output.includes('count=') ? parseFrameworkProbeOutput(output) : null;
  }

  /**
   * Probes the WebView once for how far Obsidian's startup has got.
   *
   * A probe that throws is reported rather than propagated: the page is
   * mid-`location.reload()` for most of the app-start phase, and a WebView that
   * cannot answer yet is the *expected* reading there, not an error. The failure
   * is classified, because two kinds of it never improve by waiting (see
   * `webview-probe-failure.ts`), and the poll acts on those.
   *
   * @param params - The requested live adapter path, and which picker actions may be initiated.
   * @returns What the probe saw, or the classified failure when it could not run.
   */
  private async probeStartup(params: AppiumTransportProbeStartupParams): Promise<StartupProbeOutcome> {
    try {
      return { probe: await this.browser.execute(probeMobileVaultStartup, params) };
    } catch (error: unknown) {
      return { error, failure: classifyWebViewProbeFailure(error) };
    }
  }

  /**
   * Pushes again, one by one, the files the unpack left EMPTY on the device although their host copy is not
   * (see `pushed-file-loss.ts`), at most {@link PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT} times, and throws when one
   * is still empty after that. Each second push is logged, so a run never hides that it needed one.
   *
   * @param vaultPath - The host vault directory.
   * @param deviceVaultPath - The device-side vault directory.
   */
  private async pushLostFilesAgain(vaultPath: string, deviceVaultPath: string): Promise<void> {
    let lost = await this.listLostPushedFiles(vaultPath, deviceVaultPath);
    for (let attempt = 1; attempt <= PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT && lost.length > 0; attempt++) {
      log(
        `[appium-transport] The vault push left ${String(lost.length)} file(s) empty on the device; pushing them again `
          + `(attempt ${String(attempt)} of ${String(PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT)}): ${lost.join(', ')}`
      );
      for (const relativePath of lost) {
        await exec(
          ['adb', '-s', this.deviceId, 'push', join(vaultPath, ...relativePath.split('/')), getDeviceFilePath(deviceVaultPath, relativePath)],
          { isQuiet: true }
        );
      }
      await exec(['adb', '-s', this.deviceId, 'shell', 'sync'], { isQuiet: true });
      lost = await this.listLostPushedFiles(vaultPath, deviceVaultPath);
    }

    if (lost.length > 0) {
      throw new Error(buildPushedFilesStillEmptyMessage({
        attemptCount: PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT,
        deviceId: this.deviceId,
        deviceVaultPath,
        relativePaths: lost
      }));
    }
  }

  /**
   * Pushes the minimal `.obsidian/app.json` vault marker via `adb push` — but
   * only over a device that has not got one already.
   *
   * `browser.pushFile` (WebDriver base64) is an order of magnitude slower on a
   * cold or loaded emulator — measured at 9–21s per call for a 2-byte marker,
   * versus sub-second over `adb`. This mirrors {@link pushFiles}, which switched
   * to `adb` for the same reason. `mkdir -p` guarantees the parent directory.
   *
   * ### Why it has to skip rather than always push
   *
   * `adb push` is a **truncating overwrite**, not a merge, and the marker was `{}`.
   * `register` runs {@link pushFiles} first, which tars the whole host vault —
   * dotfiles included — so by the time this runs the device is already holding the
   * real `app.json` `ensureHeadlessVaultConfig` wrote for this run. Pushing the
   * marker over it threw `alwaysUpdateLinks: true` away one call after it arrived,
   * and Obsidian then opened the vault with the shipped default (off): every
   * Android rename that touched links stopped on the interactive *"Update links?"*
   * sheet, hanging the singleton `FileManager.updateQueue` behind it. That is the
   * rename wall `src/vault/headless-vault-config.ts` exists to remove, live on Android
   * only, from 6.0.0 (when this push arrived) to 16.0.1. It cost two projects
   * several runs apiece, and it surfaced as `EvalCapExceededError` naming the
   * transport cap, which sends the reader after the waiting rather than the sheet.
   *
   * The marker exists to make Obsidian **recognize** the directory as a
   * vault, and a real `app.json` does that better. So an existing one is left
   * exactly as it is. The marker's one key, {@link VAULT_MARKER_CONFIG}, keeps the
   * native mobile interface of Obsidian 1.16.0 and newer off in a vault a suite
   * registers itself, which nothing else configures.
   *
   * ### Why the probe is `cat` and not the teardown's `ls -d`
   *
   * `adb shell` merges the device's stderr into stdout on a legacy shell protocol,
   * and `ls`'s failure message *contains the path it was asked about* — so an
   * `includes(path)` test can read **absent** as **present**, skip the push, and
   * leave a genuinely unmarked vault that Obsidian will not open. Reading the file
   * instead makes the ambiguity harmless: an error message does not parse as a JSON
   * object, so anything unexpected falls through to the push, which is exactly the
   * behaviour this replaces.
   *
   * @param deviceVaultPath - The device-side vault directory path.
   */
  private async pushObsidianMarker(deviceVaultPath: string): Promise<void> {
    const remoteMarker = `${deviceVaultPath}/.obsidian/app.json`;

    if (await this.hasDeviceAppJson(remoteMarker)) {
      log(`[appium-transport] Vault marker already on the device, leaving it as it is: ${remoteMarker}`);
      return;
    }

    const localMarker = join(tmpdir(), `obsidian-marker-${randomUUID()}.json`);

    try {
      await writeFile(localMarker, JSON.stringify(VAULT_MARKER_CONFIG), 'utf-8');
      await exec(['adb', '-s', this.deviceId, 'shell', 'mkdir', '-p', `${deviceVaultPath}/.obsidian`], { isQuiet: true });
      await exec(['adb', '-s', this.deviceId, 'push', localMarker, remoteMarker], { isQuiet: true });
    } finally {
      await rm(localMarker, { force: true });
    }
  }

  /**
   * Archives the host vault, pushes it to the device and unpacks it there.
   *
   * The host `tar` writes an uncompressed archive, which {@link gzipTarForToybox}
   * gzips with every header checksum rewritten as seven octal digits: Android's
   * toybox `tar` refuses bsdtar's six-digit form once a header's byte sum reaches
   * `0o100000`, which a long non-ASCII path does (see `tar-checksum.ts`).
   *
   * While Obsidian has the vault open the unpack leaves some files empty, so {@link pushLostFilesAgain} checks
   * for them afterwards and pushes them again (see `pushed-file-loss.ts`).
   *
   * @param vaultPath - The host vault directory.
   */
  private async pushVaultArchive(vaultPath: string): Promise<void> {
    const deviceVaultPath = this.getDeviceVaultPath(vaultPath);
    const archiveBaseName = `vault-${randomUUID()}`;
    const tarName = `${archiveBaseName}.tar`;
    const archiveName = `${archiveBaseName}.tar.gz`;
    const localTar = join(tmpdir(), tarName);
    const localArchive = join(tmpdir(), archiveName);
    const remoteArchive = `/data/local/tmp/${archiveName}`;

    try {
      log(`[appium-transport] Creating archive: ${localArchive}`);
      await exec(['tar', 'cf', tarName, '-C', vaultPath, '.'], { cwd: tmpdir(), isQuiet: true });
      await gzipTarForToybox({ sourcePath: localTar, targetPath: localArchive });

      log(`[appium-transport] Pushing archive to device ${this.deviceId}...`);
      await exec(['adb', '-s', this.deviceId, 'push', localArchive, remoteArchive], { isQuiet: true });

      log(`[appium-transport] Extracting archive on device at ${deviceVaultPath}...`);
      await exec(['adb', '-s', this.deviceId, 'shell', 'mkdir', '-p', deviceVaultPath], { isQuiet: true });
      await exec(['adb', '-s', this.deviceId, 'shell', 'tar', 'xzf', remoteArchive, '-C', deviceVaultPath], { isQuiet: true });

      log('[appium-transport] Flushing filesystem buffers...');
      await exec(['adb', '-s', this.deviceId, 'shell', 'sync'], { isQuiet: true });

      log('[appium-transport] Cleaning up remote archive...');
      await exec(['adb', '-s', this.deviceId, 'shell', 'rm', remoteArchive], { isQuiet: true });

      await this.pushLostFilesAgain(vaultPath, deviceVaultPath);
    } finally {
      await rm(localTar, { force: true });
      await rm(localArchive, { force: true });
    }
  }

  /**
   * Runs a read-only shell script on the device, for a diagnosis.
   *
   * Not through `exec`: outside Windows that hands the line to the host's shell, which expands the script's
   * `$(getprop ...)` before `adb` sees it (AGENTS.md L112).
   *
   * @param script - The script.
   * @returns What it printed, or `''` when the device did not answer.
   */
  private async queryDevice(script: string): Promise<string> {
    try {
      return await runAdbText({
        commandArguments: ['shell', script],
        deviceId: this.deviceId,
        timeoutInMilliseconds: FRAMEWORK_PROBE_TIMEOUT_IN_MILLISECONDS
      });
    } catch (error: unknown) {
      log(`[appium-transport] Device ${this.deviceId} did not answer a diagnosis query: ${errorToString(error)}`);
      return '';
    }
  }

  /**
   * Re-attaches ChromeDriver to a live page after the one it was attached to closed.
   *
   * Switching to `WEBVIEW_md.obsidian` again is not enough, and the retained logs show why: Appium treats a
   * switch to the current context as a no-op, so the switch "succeeds" while ChromeDriver keeps the dead
   * handle and every later command answers `no such window`. So this first moves ChromeDriver to the live
   * window that shows Obsidian ({@link selectMainWebViewWindow}); when there is none to move to, it leaves to
   * `NATIVE_APP` and switches back, which makes Appium re-select the WebView rather than
   * short-circuit.
   *
   * Best-effort: the caller's next probe is what says whether it worked. It throws only when Android stopped Obsidian
   * for a package update ({@link throwIfStoppedByPackageUpdate}), which no recovery undoes.
   */
  private async recoverWebViewWindow(): Promise<void> {
    this.isWebViewWindowStale = false;

    /*
     * The page the trusted-input channel was attached to may be the one that closed. Dropping the channel
     * makes the next eval reconnect to the page that is there now, instead of sending input to a target
     * that never answers (a 30 s `Input.dispatchTouchEvent` timeout after a recovery, AGENTS.md L81).
     */
    await this.disposeInputChannel();

    try {
      const { handle, windowCount } = await selectMainWebViewWindow(this.browser);
      this.isInWebViewContext = true;
      log(`[appium-transport] WebView window recovery: switched ChromeDriver to window ${handle} (of ${String(windowCount)}).`);
      return;
    } catch (error: unknown) {
      log(`[appium-transport] WebView window recovery: could not switch window (${errorToString(error)}); re-selecting the context.`);
    }

    this.isInWebViewContext = false;
    try {
      await this.browser.switchContext('NATIVE_APP');
    } catch (error: unknown) {
      log(`[appium-transport] WebView window recovery: NATIVE_APP switch failed: ${errorToString(error)}`);
    }

    try {
      await this.ensureWebViewContext();
    } catch (error: unknown) {
      if (error instanceof PackageUpdateKillError) {
        throw error;
      }
      log(`[appium-transport] WebView window recovery: could not re-select the WebView context: ${errorToString(error)}`);
    }
  }

  /**
   * One attempt of {@link AppiumTransport.registerVault}.
   *
   * @param vaultPath - The absolute path to the vault on the host machine.
   */
  private async registerVaultOnce(vaultPath: string): Promise<void> {
    log(`[appium-transport] Registering vault: ${vaultPath}`);
    const deviceVaultPath = this.getDeviceVaultPath(vaultPath);

    // Push a minimal .obsidian directory so Obsidian recognizes it as a vault.
    await this.pushObsidianMarker(deviceVaultPath);

    // A theme SystemUI applies later relaunches Obsidian's activity and replaces the WebView mid-test (L91).
    await this.waitForSystemThemeSettled();

    // Switch to WebView and configure localStorage.
    await this.bringAppToForeground();
    await this.ensureWebViewContext();

    // The reload below discards the page, and with it the guard's record of what it re-wrote.
    await this.reportWriteLossRewrites();

    // Invalidate before reload — the page will navigate and the WebView
    // context may be temporarily unavailable during reload.
    this.isInWebViewContext = false;

    const stalePrefix = this.shouldSweepLeftovers ? `${this.vaultBasePath}${TEMP_VAULT_DIR_PREFIX}` : '';

    const registrationPage = await this.browser.execute(
      (path: string, prunePrefix: string) => {
        let existing = JSON.parse(localStorage.getItem('mobile-external-vaults') ?? '[]') as string[];

        if (prunePrefix) {
          const stale = existing.filter((registered) => registered !== path && registered.startsWith(prunePrefix));
          for (const registered of stale) {
            localStorage.removeItem(`enable-plugin-${registered}`);
          }
          existing = existing.filter((registered) => !stale.includes(registered));
        }

        if (!existing.includes(path)) {
          existing.push(path);
        }
        localStorage.setItem('mobile-external-vaults', JSON.stringify(existing));
        localStorage.setItem('mobile-selected-vault', path);
        localStorage.setItem(`enable-plugin-${path}`, 'true');
        const page = `${location.href} (${document.readyState})`;
        location.reload();
        return page;
      },
      deviceVaultPath,
      stalePrefix
    );
    // The registration lives in this page's storage, so which page took it is worth a line.
    log(`[appium-transport] Registration written in page ${registrationPage}; reloading.`);

    // Wait for reload + vault initialization, as two separately budgeted phases:
    // The app's cold start first, then Obsidian's own work. See `waitForAppStarted`.
    await this.waitForAppStarted(deviceVaultPath);
    await this.waitForLayoutReady(deviceVaultPath);
    await this.installWriteLossGuard();
  }

  /**
   * Removes a vault directory from the device over `adb`, and CHECKS that it is
   * actually gone.
   *
   * Best-effort: a failure is logged, not thrown, so a teardown problem never
   * masks the test result. The next run's start-of-run sweep picks up whatever
   * this could not remove.
   *
   * The check is the point. `rm -rf` runs with `shouldIgnoreExitCode`, so an
   * unremoved directory used to leave no trace at all — which is how runs that
   * passed end to end were still found to be leaking a vault apiece, invisibly,
   * until someone counted the directories on the device by hand. A leak is now
   * named in the log at the moment it happens.
   *
   * @param deviceVaultPath - The device-side vault directory path.
   */
  private async removeDeviceVaultDirectory(deviceVaultPath: string): Promise<void> {
    try {
      log(`[appium-transport] Removing vault directory from device: ${deviceVaultPath}`);
      await exec(
        ['adb', '-s', this.deviceId, 'shell', 'rm', '-rf', deviceVaultPath],
        { isQuiet: true, shouldIgnoreExitCode: true, timeoutInMilliseconds: ADB_VAULT_REMOVE_TIMEOUT_IN_MILLISECONDS }
      );

      const listing = await exec(
        ['adb', '-s', this.deviceId, 'shell', 'ls', '-d', deviceVaultPath],
        { isQuiet: true, shouldIgnoreExitCode: true, timeoutInMilliseconds: ADB_VAULT_REMOVE_TIMEOUT_IN_MILLISECONDS }
      );

      if (listing.includes(deviceVaultPath)) {
        log(
          `[appium-transport] Warning: ${deviceVaultPath} survived removal and is now leaked residue. `
            + 'The next run\'s start-of-run sweep will retry it.'
        );
      }
    } catch (error: unknown) {
      log(`[appium-transport] Vault directory removal failed (non-fatal): ${String(error)}`);
    }
  }

  /**
   * Replaces the session the framework ended, and forgets everything known about it.
   *
   * @param callback - Creates the new session.
   */
  private async replaceSession(callback: () => Promise<AppiumReplacementSession>): Promise<void> {
    await this.disposeInputChannel();

    // Best-effort and bounded: Appium may still hold the session, whose UiAutomator2 server would compete with the new one's.
    const deletion = this.browser.deleteSession().catch((error) => {
      log(`[appium-transport] Could not delete the replaced session: ${errorToString(error)}`);
    });
    await Promise.race([deletion, delay(REPLACED_SESSION_DELETE_TIMEOUT_IN_MILLISECONDS)]);

    const { browser, systemServerIdentity } = await callback();
    this.browser = browser;
    this.systemServerIdentity = systemServerIdentity;
    this.isInputChannelUnavailable = false;
    this.isInWebViewContext = false;
    this.isRecoveringFromCapOverrun = false;
    this.isWebViewWindowStale = false;
  }

  /**
   * Logs the files the write-loss guard re-wrote since the last report, so a run
   * never hides that it needed one. Best-effort, like the guard itself.
   */
  private async reportWriteLossRewrites(): Promise<void> {
    try {
      const report = buildAndroidWriteLossReport(await this.browser.execute(drainAndroidWriteLossRewrites));
      if (report) {
        log(report);
      }
    } catch (error: unknown) {
      log(`[appium-transport] Could not read the write-loss guard's rewrites: ${errorToString(error)}`);
    }
  }

  /**
   * Reads what the page shows in place of the requested vault, for a startup timeout message.
   *
   * @returns The snapshot, or `null` when the WebView could not answer.
   */
  private async snapshotPicker(): Promise<MobileVaultPickerSnapshot | null> {
    try {
      return await this.browser.execute(snapshotMobileVaultPicker);
    } catch (error: unknown) {
      log(`[appium-transport] Could not snapshot the page after the startup timeout: ${errorToString(error)}`);
      return null;
    }
  }

  /**
   * Throws {@link AndroidFrameworkFailureError} when the Android framework is behind a failure. Otherwise returns, and
   * the caller reports the error it has.
   *
   * @param error - What the run reported.
   * @param shouldCheckActivityManager - Whether a framework that is only blocked could explain the error.
   * @throws AndroidFrameworkFailureError when the framework restarted or is blocked.
   */
  private async throwIfFrameworkFailed(error: unknown, shouldCheckActivityManager: boolean): Promise<void> {
    if (error instanceof PackageUpdateKillError) {
      return;
    }

    const failure = await this.findFrameworkFailure({ shouldCheckActivityManager, shouldWaitForWatchdog: false });
    if (failure !== null) {
      throw new AndroidFrameworkFailureError({ cause: error, failure });
    }
  }

  /**
   * Throws {@link PackageUpdateKillError} when the driver's error is what a force-stop leaves behind and the device log
   * says Android stopped Obsidian for a package update (AGENTS.md L111). Otherwise returns, and the caller reports the
   * error it has.
   *
   * @param error - What the driver reported.
   * @throws PackageUpdateKillError when a package update is the cause.
   */
  private async throwIfStoppedByPackageUpdate(error: unknown): Promise<void> {
    const isBrowserLost = classifyWebViewProbeFailure(error) === 'session-terminated' || checkIsLostBrowserError(errorToString(error));
    if (this.platform !== 'android' || !isBrowserLost) {
      return;
    }

    let output: string;
    try {
      output = await exec(['adb', '-s', this.deviceId, 'shell', PACKAGE_UPDATE_KILL_QUERY], {
        isQuiet: true,
        shouldIgnoreExitCode: true,
        timeoutInMilliseconds: LOGCAT_DUMP_TIMEOUT_IN_MILLISECONDS
      });
    } catch (queryError: unknown) {
      log(`[appium-transport] Could not read the device log for a lost session: ${errorToString(queryError)}`);
      return;
    }

    const kill = findPackageUpdateKill({ appId: this.appId, output });
    if (kill) {
      throw new PackageUpdateKillError({ cause: error, kill });
    }
  }

  /**
   * Drops the `process.on('exit')` handler that would otherwise close an already-closed channel, and would
   * stack a listener per reconnect.
   */
  private unregisterInputChannelExitHandler(): void {
    if (!this.disposeInputChannelOnExit) {
      return;
    }

    process.off('exit', this.disposeInputChannelOnExit);
    this.disposeInputChannelOnExit = null;
  }

  /**
   * After {@link recoverWebViewWindow}, waits until the page ChromeDriver now holds has Obsidian's `app`,
   * its plugin registry and a laid-out workspace.
   *
   * A closed window is often a page being replaced, so the recovered one can still be loading. An eval run
   * there failed inside the harness's wrapper with `Cannot read properties of undefined (reading
   * 'plugins')`, which surfaced as a test failure (AGENTS.md L81). The budget is the app-start one, since a
   * replaced page can mean an app cold start. A window that closes again is recovered again, at most every
   * {@link WINDOW_RECOVERY_INTERVAL_IN_MILLISECONDS}, and an ended session fails at once.
   *
   * @throws Error when the page is not ready within the app-start budget.
   */
  private async waitForAppAfterWindowRecovery(): Promise<void> {
    const start = Date.now();
    const deadline = start + this.appStartTimeoutInMilliseconds;
    let lastRecoveryAt = start;
    let lastDescription = 'the WebView did not answer the probe';
    let pollCount = 0;

    while (Date.now() < deadline) {
      pollCount++;
      let probe: unknown;
      try {
        probe = await this.browser.execute(probeAppReadyAfterWindowRecovery);
      } catch (error: unknown) {
        const failure = classifyWebViewProbeFailure(error);
        if (failure === 'session-terminated') {
          await this.throwIfStoppedByPackageUpdate(error);
          throw new Error(`The Appium session ended while waiting for Obsidian after a WebView window recovery: ${errorToString(error)}`, {
            cause: error
          });
        }
        if (failure === 'window-closed' && Date.now() - lastRecoveryAt >= WINDOW_RECOVERY_INTERVAL_IN_MILLISECONDS) {
          log(`[appium-transport] The recovered WebView window closed too (${errorToString(error)}); recovering again.`);
          await this.recoverWebViewWindow();
          lastRecoveryAt = Date.now();
        }
      }

      if (checkIsAppReadyAfterWindowRecovery(probe)) {
        if (pollCount > 1) {
          log(`[appium-transport] Obsidian is ready in the recovered WebView window after ${String(Date.now() - start)}ms (${String(pollCount)} probe(s)).`);
        }
        this.isInWebViewContext = true;
        return;
      }

      const description = describeAppReadyAfterWindowRecoveryProbe(probe);
      if (description !== lastDescription || pollCount === 1) {
        log(`[appium-transport] Waiting for Obsidian in the recovered WebView window: ${description} (elapsed=${String(Date.now() - start)}ms).`);
      }
      lastDescription = description;
      await delay(LAYOUT_READY_POLL_INTERVAL_IN_MILLISECONDS);
    }

    throw new Error(
      `After a WebView window recovery, Obsidian Mobile was not ready within ${String(this.appStartTimeoutInMilliseconds)}ms `
        + `(${String(pollCount)} probe(s)); last reading: ${lastDescription}.`
    );
  }

  /**
   * Polls until `globalThis.app` exists in the WebView — the app has finished
   * its cold start and Obsidian's own boot has begun.
   *
   * This is the **first** of the two budgets spent after `location.reload()`,
   * and the generous one. Everything it pays for is outside Obsidian's control:
   * the WebView reloading, and a guest that may still be optimizing packages.
   * Keeping it separate is the point of the split — the old single wall clock
   * started here and left the tight layout budget paying for a cold start.
   *
   * @param deviceVaultPath - The requested live adapter path.
   */
  private async waitForAppStarted(deviceVaultPath: string): Promise<void> {
    log(`[appium-transport] Waiting for the app to start (timeout=${String(this.appStartTimeoutInMilliseconds)}ms)...`);
    await this.waitForStartupMilestone({
      deviceVaultPath,
      isSatisfied: checkAppStarted,
      phase: 'app-start',
      timeoutInMilliseconds: this.appStartTimeoutInMilliseconds
    });
  }

  private async waitForLayoutReady(deviceVaultPath: string): Promise<void> {
    log(`[appium-transport] Waiting for layout ready (timeout=${String(this.layoutReadyTimeoutInMilliseconds)}ms)...`);
    await this.waitForStartupMilestone({
      deviceVaultPath,
      isSatisfied: checkLayoutReady,
      phase: 'layout-ready',
      timeoutInMilliseconds: this.layoutReadyTimeoutInMilliseconds
    });
  }

  /**
   * Polls the WebView until a startup phase's milestone is satisfied, tracking
   * the evidence that tells a slow Obsidian from a contended guest.
   *
   * Each poll costs exactly one `browser.execute` round-trip — deliberately not
   * an {@link ensureWebViewContext} call, whose `getContexts()` runs
   * `adb shell cat /proc/net/unix` and was measured at ~17s per **L19**. The
   * round-trip is timed, and the slowest one is reported on timeout: a phase
   * that ran out after a handful of probes each taking tens of seconds was
   * starved by the guest, not by Obsidian.
   *
   * @param params - The phase, its budget, and the predicate that ends it.
   */
  private async waitForStartupMilestone(params: AppiumTransportWaitForStartupMilestoneParams): Promise<void> {
    const { deviceVaultPath, isSatisfied, phase, timeoutInMilliseconds } = params;
    const start = Date.now();
    const deadline = start + timeoutInMilliseconds;

    let furthestMilestone: AppStartupMilestone = 'no-webview';
    let pollCount = 0;
    let slowestRoundTripInMilliseconds = 0;
    let pickerRecovery: PickerRecoveryState = { hasOpenedVault: false, lastRestoreAt: -Infinity, restoreCount: 0 };
    let lastProbe: MobileVaultStartupProbeResult | undefined;
    let lastWindowRecoveryAt = -Infinity;
    let windowRecoveryCount = 0;

    while (Date.now() < deadline) {
      const roundTripStart = Date.now();
      const outcome = await this.probeStartup(buildPickerProbeParams({ deviceVaultPath, phase, state: pickerRecovery }));
      const probe = 'probe' in outcome ? outcome.probe : undefined;

      if ('failure' in outcome && outcome.failure === 'session-terminated') {
        await this.throwIfStoppedByPackageUpdate(outcome.error);
        throw new Error(
          buildSessionTerminatedMessage({ deviceVaultPath, elapsedInMilliseconds: Date.now() - start, error: outcome.error, phase }),
          { cause: outcome.error }
        );
      }

      if ('failure' in outcome && outcome.failure === 'window-closed' && Date.now() - lastWindowRecoveryAt >= WINDOW_RECOVERY_INTERVAL_IN_MILLISECONDS) {
        windowRecoveryCount++;
        log(
          `[appium-transport] Phase "${phase}": ChromeDriver's WebView window is closed (${errorToString(outcome.error)}); `
            + `recovering (attempt ${String(windowRecoveryCount)}).`
        );
        await this.recoverWebViewWindow();
        lastWindowRecoveryAt = Date.now();
      }

      if (probe) {
        lastProbe = probe;
        pickerRecovery = notePickerAction(pickerRecovery, probe.pickerAction);
        if (probe.pickerAction !== 'waiting') {
          log(`[appium-transport] Picker recovery: ${probe.pickerAction} (${deviceVaultPath}).`);
        }
      }
      const milestone = classifyAppStartupProbe(probe);
      const roundTripInMilliseconds = Date.now() - roundTripStart;

      pollCount++;
      slowestRoundTripInMilliseconds = Math.max(slowestRoundTripInMilliseconds, roundTripInMilliseconds);
      if (compareAppStartupMilestones(milestone, furthestMilestone) > 0) {
        furthestMilestone = milestone;
      }

      if (isSatisfied(milestone)) {
        log(`[appium-transport] Phase "${phase}" satisfied after ${String(Date.now() - start)}ms (${String(pollCount)} probe(s)).`);
        this.isInWebViewContext = true;
        return;
      }

      log(
        `[appium-transport] Phase "${phase}" not satisfied yet: ${milestone} `
          + `(elapsed=${String(Date.now() - start)}ms, round-trip=${String(roundTripInMilliseconds)}ms). Retrying...`
      );
      await delay(LAYOUT_READY_POLL_INTERVAL_IN_MILLISECONDS);
    }

    const pageSnapshot = lastProbe?.hasApp === true ? '' : ` ${formatMobileVaultPickerSnapshot(await this.snapshotPicker())}`;
    throw new Error(
      `${
        buildStartupTimeoutMessage({
          elapsedInMilliseconds: Date.now() - start,
          milestone: furthestMilestone,
          phase,
          pollCount,
          slowestRoundTripInMilliseconds,
          timeoutInMilliseconds
        })
      } Requested vault: ${deviceVaultPath}; live vault: ${lastProbe?.vaultPath ?? '(none)'}; picker action: ${lastProbe?.pickerAction ?? '(none)'}; `
        + `WebView window recoveries: ${String(windowRecoveryCount)}; registration restores: ${String(pickerRecovery.restoreCount)}.${pageSnapshot}`
    );
  }

  /**
   * Polls until `app.workspace.layoutReady` is `true` in the WebView.
   *
   * The **second** budget, and the tight one: by the time it starts, the app is
   * already up, so all it covers is Obsidian opening the vault and loading
   * plugins — ~1s in practice, ≤8.4s under heavy host stress (**L19**).
   *
   * @param deviceVaultPath - The requested live adapter path.
   */
  /**
   * Waits until SystemUI has applied its wallpaper theme overlays, so applying them cannot relaunch Obsidian's
   * activity once a test is talking to its WebView. Best-effort: a budget that runs out is a logged warning.
   * See `system-theme-readiness.ts` (AGENTS.md L91).
   */
  private async waitForSystemThemeSettled(): Promise<void> {
    if (this.platform !== 'android') {
      return;
    }

    const timeoutInMilliseconds = this.systemThemeReadyTimeoutInMilliseconds;
    if (timeoutInMilliseconds <= 0) {
      log(`[appium-transport] Skipping the system-theme wait on device ${this.deviceId} (timeout is 0).`);
      return;
    }

    const start = Date.now();
    const deadline = start + timeoutInMilliseconds;
    let lastVerdict: null | SystemThemeVerdict = null;
    let hasLoggedWait = false;

    while (Date.now() < deadline) {
      try {
        const output = await exec(['adb', '-s', this.deviceId, 'shell', SYSTEM_THEME_PROBE_SCRIPT], {
          isQuiet: true,
          shouldIgnoreExitCode: true,
          timeoutInMilliseconds: SYSTEM_THEME_PROBE_TIMEOUT_IN_MILLISECONDS
        });
        lastVerdict = resolveSystemThemeVerdict(output);
      } catch (error: unknown) {
        lastVerdict = { kind: 'unreadable', output: errorToString(error) };
      }

      const elapsed = String(Date.now() - start);
      if (lastVerdict.kind === 'settled' || lastVerdict.kind === 'no-theme-overlays') {
        if (hasLoggedWait) {
          log(`[appium-transport] SystemUI's theme overlays on device ${this.deviceId} are applied after ${elapsed}ms.`);
        }
        return;
      }

      if (!hasLoggedWait) {
        hasLoggedWait = true;
        const state = lastVerdict.kind === 'pending'
          ? `disabled: ${lastVerdict.disabledOverlayNames.join(', ')}`
          : `the overlay list answered "${lastVerdict.output}"`;
        log(
          `[appium-transport] Waiting for SystemUI to apply its theme overlays on device ${this.deviceId} before opening the vault (${state}; `
            + `timeout: ${String(timeoutInMilliseconds)}ms): applying them relaunches Obsidian's activity and replaces its WebView.`
        );
      }

      await new Promise((resolve) => {
        setTimeout(resolve, SYSTEM_THEME_POLL_INTERVAL_IN_MILLISECONDS);
      });
    }

    log(`[appium-transport] ${buildSystemThemeNotSettledWarning({ deviceId: this.deviceId, lastVerdict, timeoutInMilliseconds })}`);
  }
}

/**
 * Returns a promise that resolves after the given delay.
 *
 * @param ms - The delay in milliseconds.
 * @returns A promise that resolves after the delay.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Extracts the vault directory name from a host-side vault path.
 *
 * @param vaultPath - Absolute path on the host machine.
 * @returns The last path segment (vault directory name).
 */
function extractVaultName(vaultPath: string): string {
  const normalized = vaultPath.replace(/[\\/]+$/, '');
  const lastSeparator = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return normalized.slice(lastSeparator + 1);
}

/* v8 ignore stop */
