/**
 * @file
 *
 * Discriminated union types for configuring the Obsidian transport
 * via vitest `environmentOptions`.
 */

import type { SystemServerIdentity } from '../android/framework-readiness.ts';
import type { FailureArtifactsTransportOptions } from '../capture/failure-artifacts-options.ts';
import type { PluginCoverageTransportOptions } from '../plugin-coverage/plugin-coverage-options.ts';

/**
 * Transport options for Android testing via Appium WebView injection.
 */
export interface ObsidianAndroidAppiumTransportOptions extends FailureArtifactsTransportOptions, PluginCoverageTransportOptions {
  /**
   * App package (Android) or bundle ID (iOS).
   * Defaults to `'md.obsidian'`
   */
  readonly appId?: string;

  /**
   * Timeout in milliseconds for an auto-started Appium server to load its
   * drivers and start listening, counted from the first line Appium prints.
   *
   * Only applies when the harness auto-starts the Appium server. A cold load of
   * the uiautomator2 driver reads about 3,400 files and was measured at 360s on
   * a host at 100% CPU, against 36s once the files were cached, so this budget
   * is wider than {@link appiumStartTimeoutInMilliseconds}.
   *
   * @default `600000`
   */
  readonly appiumDriverLoadTimeoutInMilliseconds?: number;

  /**
   * Timeout in milliseconds for the auto-started Appium server to become ready
   * (its `/status` endpoint to respond).
   *
   * Only applies when the harness auto-starts the Appium server
   * ({@link shouldAutoStartAppium}); ignored when attaching to an
   * already-running server. This budget covers only the launch, until Appium
   * prints its first line; loading its drivers after that has its own budget,
   * {@link appiumDriverLoadTimeoutInMilliseconds}.
   *
   * @default `180000`
   */
  readonly appiumStartTimeoutInMilliseconds?: number;

  /**
   * The Appium server URL (e.g. `'http://localhost:4723'`).
   */
  readonly appiumUrl: string;

  /**
   * Timeout in milliseconds for Obsidian Mobile to get as far as `globalThis.app`
   * existing after the vault is (re)opened.
   *
   * The first of the two budgets the transport spends after `location.reload()`.
   * It covers the app's own cold start — the WebView reloading and Obsidian's
   * bundle coming up — which on a cold or contended guest can take minutes, and
   * is not work {@link layoutReadyTimeoutInMilliseconds} should be sized for.
   * Only once `globalThis.app` appears does that far tighter clock start.
   *
   * Splitting the two is what stops a first run after a machine restart from
   * failing by design: the old single 90s wall clock started at the reload, so a
   * cold app start spent it before Obsidian had begun laying anything out.
   *
   * @default `180000`
   */
  readonly appStartTimeoutInMilliseconds?: number;

  /**
   * The Android AVD (Android Virtual Device) name.
   *
   * The transport factory launches `emulator -avd <avdName>` as a background
   * process and polls until the device appears. The emulator is killed
   * on transport disposal.
   *
   * Run `emulator -list-avds` to see available AVD names.
   */
  readonly avdName: string;

  /**
   * The device UDID to reuse (e.g. `'emulator-5554'`).
   *
   * Populated automatically by the global setup after the Appium session is
   * established. When present alongside {@link sessionId}, the transport
   * factory skips emulator startup and attaches to the existing session.
   */
  readonly deviceId?: string;

  /**
   * Timeout in milliseconds for waiting, after `sys.boot_completed`, for the
   * emulator to become idle before the Appium session is established.
   *
   * `sys.boot_completed` fires *before* the guest is actually idle: package
   * optimization and system services keep churning, so establishing the session
   * immediately makes every one of UiAutomator2's serialized `adb` round-trips
   * contend with that work and inflates session establishment ~3x. The factory
   * instead waits until the boot animation has stopped and the package manager
   * is serving, proceeding early once idle or after this budget (best-effort — a
   * timeout logs a warning and proceeds). Set `0` to skip the wait.
   *
   * Applies to a **reused** device as well as a harness-started one. A device
   * that is merely present in `adb devices` can still be mid-`dex2oat`, and
   * skipping the gate there is what left a run polling a churning guest until
   * {@link layoutReadyTimeoutInMilliseconds} ran out.
   *
   * @default `60000`
   */
  readonly deviceIdleTimeoutInMilliseconds?: number;

  /**
   * Budget in milliseconds for an auto-started emulator to appear in
   * `adb devices` and report `sys.boot_completed`, one clock for both. Must be a
   * positive safe integer.
   *
   * When omitted it scales with the guest core count the emulator is launched
   * with (see {@link emulatorCpuCount}): `600000` at one core, where measured
   * cold boots ran ~250-290 s, and `300000` at two or more, sized for the
   * ~90-220 s measured at four. A reused device's boot wait uses this value
   * too, or `300000`.
   *
   * @default `600000` at one guest core, `300000` otherwise
   */
  readonly emulatorBootTimeoutInMilliseconds?: number;

  /**
   * Guest CPU count for an auto-started emulator, capped by BULK_CORES when set,
   * though that cap never goes below 2: a one-core Android guest does not run
   * Obsidian reliably. An explicit `1` here is still honored. Both values must be
   * positive safe integers. Reused devices are unchanged.
   *
   * @default `4`
   */
  readonly emulatorCpuCount?: number;

  /**
   * DNS servers for an auto-started emulator, passed as one comma-separated argument.
   * Omit to use the host resolvers. An empty list requests native emulator discovery.
   * Ignored for reused devices.
   *
   * @default `undefined`
   */
  readonly emulatorDnsServers?: readonly string[];

  /**
   * Budget for the framework-ready gate, in milliseconds.
   *
   * The idle and network gates say the Android framework WAS serving; under a
   * starved guest (a one-core emulator on a busy host) `system_server` can die
   * after both have passed and restart, and a session created into that spends
   * its whole retry budget failing as a bare timeout. The gate runs before the
   * harness writes any device setting and again just before the Appium session
   * is created: it waits until the `settings`, `package`, `activity`, `input`
   * and `connectivity` services are registered, and when it sees that
   * `system_server` restarted since the boot (its start count or pid changed)
   * it logs the restart, re-runs the idle gate and waits again. A framework that
   * does not come back within this budget fails the run with the restart named
   * and the guest's crash and watchdog log lines attached. Set `0` to skip it.
   *
   * @default `180000`
   */
  readonly frameworkReadyTimeoutInMilliseconds?: number;

  /**
   * Whether the auto-started Appium server console window is shown.
   *
   * When `false` (the default), the `npx appium` server process is spawned with
   * its console window hidden (`windowsHide`) and its output discarded, so it
   * neither steals focus nor writes to the invoking terminal. Ignored when
   * attaching to an already-running Appium server ({@link shouldAutoStartAppium}
   * `false`, or the server already reachable). Set `true` to see the server log window
   * and its live output.
   *
   * @default `false`
   */
  readonly isAppiumConsoleVisible?: boolean;

  /**
   * Whether the auto-started Android emulator window is shown on screen.
   *
   * When `false` (the default), the emulator is started with `-no-window`
   * (headless), so it never steals focus. Ignored when reusing an already-running
   * device (nothing is launched to hide). Set `true` to watch the emulator UI.
   *
   * @default `false`
   */
  readonly isEmulatorVisible?: boolean;

  /**
   * Timeout in milliseconds for waiting for `app.workspace.layoutReady`, counted
   * from the moment {@link appStartTimeoutInMilliseconds} is satisfied — not
   * from the reload.
   *
   * The second of the two budgets the transport spends after `location.reload()`.
   * It covers only Obsidian's own work — opening the vault and loading every
   * plugin — once the app itself is up, which is why it can stay tight: measured
   * at ~1s, and ≤8.4s under 12-core + disk + memory stress.
   *
   * Blowing it therefore means Obsidian genuinely stalled, **or** that each probe
   * round-trip is being inflated by a busy guest. The timeout error names which,
   * by reporting the probe count and slowest round-trip alongside the furthest
   * startup milestone reached: a handful of probes each taking tens of seconds is
   * a contended guest, and the knob for that is
   * {@link deviceIdleTimeoutInMilliseconds}, not this one.
   *
   * @default `90000`
   */
  readonly layoutReadyTimeoutInMilliseconds?: number;

  /**
   * How old a leftover **host** directory must be before
   * {@link shouldSweepLeftovers} removes it.
   *
   * Governs the host-side sweep only (the `temp-vault-*` staging directories
   * this run's machine accumulates in its temp dir). The **device** sweep is
   * unconditional: Android runs hold the exclusive `android` setup lock, so no
   * concurrent run can own a device vault, and an age gate there would let a
   * vault leaked minutes ago survive into the next run — which is the failure
   * loop the sweep exists to break. Set `0` to remove every host match too.
   *
   * @default `7200000`
   */
  readonly leftoverMaxAgeInMilliseconds?: number;

  /**
   * Timeout in milliseconds for waiting, after the device-idle gate, for the
   * emulator to report a **validated default network** before the Appium session
   * is established.
   *
   * A device can be idle, fully packaged and answering `adb` while still having
   * no route: the two {@link deviceIdleTimeoutInMilliseconds} signals are
   * satisfied well before the default network is created and validated, which
   * lands ~80s into guest uptime. That gap is dangerous rather than merely slow
   * — a test that reaches the network there runs to completion against a
   * silently **empty result**, which no assertion inside the suite can tell
   * apart from a genuinely empty response.
   *
   * The factory polls `dumpsys connectivity` until an active default network
   * reports validation, proceeding early once it does or after this budget
   * (best-effort — a timeout logs a warning naming the missing network and
   * proceeds). Set `0` to skip the wait, e.g. for a deliberately offline AVD or
   * a suite that never touches the network.
   *
   * Applies to a **reused** device as well as a harness-started one, for the
   * same reason the idle gate does.
   *
   * @default `120000`
   */
  readonly networkReadyTimeoutInMilliseconds?: number;

  /**
   * Number of extra attempts to enable the plugin and verify it loaded, on top
   * of the first attempt.
   *
   * On a freshly cold-booted emulator the plugin subsystem can still be settling
   * when the harness enables the plugin, so the enable lands in the enabled set
   * but the load races and fails (`"<id>" is in the enabled set but not loaded`).
   * Device-idle and `layoutReady` are already awaited, so this is the narrow
   * residual race: the harness retries the enable + load-verification this many
   * times with exponential backoff (see
   * {@link pluginEnableRetryDelayInMilliseconds}), forcing a genuine reload each
   * attempt. A captured plugin load error is treated as a deterministic bug and
   * is **not** retried. Set `0` to disable retry (a single attempt).
   *
   * @default `3`
   */
  readonly pluginEnableRetryCount?: number;

  /**
   * Base delay in milliseconds between plugin-enable attempts (see
   * {@link pluginEnableRetryCount}).
   *
   * The delay grows exponentially per retry: the first retry waits this long,
   * the second twice as long, the third four times, and so on — giving a
   * still-settling cold guest progressively more time to become ready.
   *
   * @default `2000`
   */
  readonly pluginEnableRetryDelayInMilliseconds?: number;

  /**
   * Timeout in milliseconds for a single script executed inside Obsidian — the
   * per-`evalInObsidian` cap on this transport.
   *
   * It is enforced by the transport itself, on the Node side, and is also sent as
   * the W3C `timeouts.script` capability — but the capability is decoration.
   * Measured on a live emulator: it is accepted and reads back as
   * `30000` in the WebView context, and nothing ever acts on it. Over-cap
   * closures ran past a 60s ceiling without WebDriver raising `script timeout`
   * once, in both the sleeping and the spinning shape, with and without an
   * explicit `setTimeouts`.
   *
   * What happens past roughly half a minute is worse than a late answer: the
   * closure completes in the guest on schedule and its Execute Script response
   * never reaches the client, so the call simply never returns. This timeout is
   * what turns that silence into an {@link EvalCapExceededError} naming the
   * closure as the cause.
   *
   * Raising it is almost never the right answer. A closure that needs to wait
   * longer than this should not be waiting inside Obsidian at all — use
   * `pollInObsidian`, which keeps each closure short and does the waiting
   * from Node. The knob exists so the cap is explicit and matches
   * {@link ObsidianCdpTransportOptions.commandTimeoutInMilliseconds} on desktop.
   *
   * The default is `DEFAULT_EVAL_CAP_IN_MILLISECONDS`, exported from the package
   * root — import it rather than restating the number, so a closure sized
   * against the cap follows it if it ever moves.
   *
   * @default `30000`
   */
  readonly scriptTimeoutInMilliseconds?: number;

  /**
   * Timeout in milliseconds for establishing the Appium session (WebDriverIO
   * `remote()` — UiAutomator2 server install + app launch).
   *
   * This is the largest and most load-sensitive step of the Android setup:
   * on a cold or contended emulator it dominates startup and can take a few
   * minutes. Raise it if session establishment times out under load.
   *
   * @default `180000`
   */
  readonly sessionConnectionRetryTimeoutInMilliseconds?: number;

  /**
   * An existing Appium session ID to reattach to.
   *
   * Populated automatically by the global setup and provided to test workers
   * via the framework's context mechanism (e.g. Vitest `provide`/`inject`).
   * When present, the transport factory uses WebDriverIO's `attach()` instead
   * of creating a new session, avoiding duplicate Appium/ADB connections.
   */
  readonly sessionId?: string;

  /**
   * Whether to automatically install missing Appium dependencies (the
   * `uiautomator2` driver, and Appium itself) before auto-starting the server.
   *
   * When `true` (the default) and the harness is about to auto-start the Appium
   * server ({@link shouldAutoStartAppium}), the factory first ensures Appium is
   * installed (globally, via `npm install -g appium`) and that the
   * `uiautomator2` driver is installed (`appium driver install uiautomator2`),
   * installing whichever is missing. Ignored when attaching to an
   * already-running server (nothing is auto-started, so nothing is installed) or
   * when {@link shouldAutoStartAppium} is `false`. Set it to `false` to manage
   * the Appium toolchain yourself and skip the machine-mutating global install.
   *
   * @default `true`
   */
  readonly shouldAutoInstallAppiumDependencies?: boolean;

  /**
   * Whether to automatically start the Appium server if it is not reachable.
   *
   * When `true` (the default), the transport factory spawns `npx appium`
   * as a background process when the preflight check fails, and kills it
   * on transport disposal.
   *
   * @default `true`
   */
  readonly shouldAutoStartAppium?: boolean;

  /**
   * Whether the harness turns the Play Store off on an emulator it started.
   *
   * The Play Store updates apps by itself some minutes after a boot, and when it updates the WebView, Android
   * force-stops Obsidian in the middle of the run. When `true` (the default) the harness runs `adb shell pm
   * disable-user --user 0 com.android.vending` before it opens the session. The setting stays in the AVD, so its
   * WebView keeps the version it has until you turn the Play Store on again with `adb shell pm enable
   * com.android.vending`. An older WebView is not a problem for Appium, which downloads the matching ChromeDriver.
   *
   * A device the harness did not start is never touched, and an image without the Play Store has nothing to turn off.
   *
   * @default `true`
   */
  readonly shouldDisablePlayStore?: boolean;

  /**
   * Whether a `dist/` older than the sources it was built from fails the run.
   *
   * When `true` (the default) the global setup compares `main.js` in the dist
   * folder it is about to install against the newest file under `src/` (tests
   * excluded), plus `manifest.json` and `styles.css`, and throws
   * `StaleBuildError` when the build is older. The check runs before the
   * emulator is booted, so a stale build costs a `stat` rather than a session.
   *
   * Set it to `false` for a project that deliberately tests a shipped artifact.
   * Doing so downgrades the failure to a warning — it never goes silent, because
   * a suite that PASSES against a stale build proves nothing and says so to
   * nobody. For a single run, `OBSIDIAN_TEST_ALLOW_STALE_BUILD=1` does the same
   * without editing a tracked file, and takes precedence over this option.
   *
   * @default `true`
   */
  readonly shouldFailOnStaleBuild?: boolean;

  /**
   * Whether the auto-started emulator may resume — and refresh — the AVD's
   * saved boot snapshot.
   *
   * When `false` (the default) the emulator is started with
   * `-no-snapshot-load -no-snapshot-save`, so every run cold-boots a guest whose
   * state nothing carried over. That is the hermetic default a test harness
   * owes its callers, and it is also the safe one: a snapshot the harness loads
   * but never writes rots unnoticed, and the failure it eventually produces — a
   * device that serves adb, accepts a session, then drops `offline` about half a
   * minute later — is indistinguishable from a code regression. Measured on one
   * AVD back to back, a resumed snapshot killed the guest ~90s in *every* time,
   * while the same AVD cold-booted in 50s and stayed up.
   *
   * Set it to `true` on a **persistent runner** whose AVD is not shared with
   * anything else: the emulator then both loads and saves `default_boot`, so the
   * snapshot each run resumes is one a previous run wrote, and the ~112s cold
   * boot is largely bought back. The trade is test isolation — a guest that
   * carries state between runs — so it is opt-in per project, never a default.
   * Ignored when reusing an already-running device (nothing is launched).
   *
   * @default `false`
   */
  readonly shouldReuseEmulatorSnapshot?: boolean;

  /**
   * Whether the harness removes the temporary directories earlier runs leaked.
   *
   * When `true` (the default), each run sweeps at start **and** at end: on the
   * device, every `temp-vault-*` directory under {@link vaultBasePath} (plus the
   * stale vault registrations in Obsidian Mobile's `localStorage`); on the host,
   * the leftover `temp-vault-*` and owned `userdata-*` directories older than
   * {@link leftoverMaxAgeInMilliseconds}.
   *
   * A run that dies cannot clean up after itself — its teardown goes through the
   * WebView, and a dead WebView is what most Android failures are — so the
   * residue accumulates and slows the next run's startup enumeration until it
   * misses the WebView-readiness budget. The start sweep is the half that breaks
   * that loop, because it runs before anything that can die.
   *
   * @default `true`
   */
  readonly shouldSweepLeftovers?: boolean;

  /**
   * Which run of Android's `system_server` the session was created on.
   *
   * Populated automatically by the global setup beside {@link sessionId}, so a
   * test worker can tell that the framework restarted in the meantime and name
   * that in the error of the test it broke.
   */
  readonly systemServerIdentity?: SystemServerIdentity;

  /**
   * How long opening a vault first waits for SystemUI to apply its wallpaper theme overlays.
   *
   * Applying them is a global configuration change that relaunches Obsidian's activity and replaces its
   * WebView, so an eval in flight loses its result. On a one-core guest a restarted SystemUI re-applies them a
   * minute or two after the session starts. The wait is best-effort: running out of it logs a warning and the
   * vault opens anyway. `0` skips it.
   *
   * @default `240000`
   */
  readonly systemThemeReadyTimeoutInMilliseconds?: number;

  /**
   * Discriminant for the transport type.
   */
  readonly type: 'obsidian-android-appium';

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
   * On slow emulators, the ChromeDriver proxy that handles WebView commands
   * may not be ready immediately after the Appium session starts. This timeout
   * controls how long to poll before giving up.
   *
   * @default `60000`
   */
  readonly webviewTimeoutInMilliseconds?: number;
}

/**
 * Transport options for desktop testing via Chrome DevTools Protocol.
 *
 * This is the default desktop transport. By default the harness **launches and
 * owns an isolated Obsidian instance** in a temporary user-data dir (never
 * touching the user's Obsidian), connected over a free CDP port. Provide
 * {@link ObsidianCdpTransportOptions.port} to instead attach to an
 * already-running Obsidian.
 */
export interface ObsidianCdpTransportOptions extends FailureArtifactsTransportOptions, PluginCoverageTransportOptions {
  /**
   * Timeout in milliseconds for individual CDP commands.
   *
   * A test's closure travels as one `Runtime.evaluate` command, so this is also
   * the desktop per-eval cap. The default is `DEFAULT_EVAL_CAP_IN_MILLISECONDS`,
   * exported from the package root — import it rather than restating the number,
   * so a closure sized against the cap follows it if it ever moves.
   *
   * @default `30000`
   */
  readonly commandTimeoutInMilliseconds?: number;

  /**
   * The vault's **config folder** — Obsidian's per-vault *Override config
   * folder* setting, e.g. `'.obsidian-desktop'`. Must start with a dot, must not
   * be the bare dot, and must not contain a path separator; anything else throws
   * before Obsidian is launched, because Obsidian itself would silently
   * substitute `.obsidian`.
   *
   * Needed to open a vault that keeps its settings somewhere other than
   * `.obsidian` — a vault with a stale `.obsidian` beside the real folder would
   * otherwise open successfully against the wrong settings and report success.
   * The override lives in `localStorage`, keyed by vault id, and so is scoped to
   * a user-data directory: an owned instance gets a fresh temp one and therefore
   * inherits nothing from the user's Obsidian, however that vault is configured
   * there.
   *
   * Setting it costs one extra boot phase: the instance is launched to the
   * starter screen, the override is written in that renderer, and the vault is
   * then opened over IPC. After the vault is ready its actual
   * `app.vault.configDir` is read back and any mismatch throws
   * `ConfigDirectoryFallbackError` — there is no knob to downgrade that, because a
   * vault opened against the wrong config folder is silently the wrong vault.
   *
   * Only meaningful in owned mode; **ignored in attach mode** ({@link ObsidianCdpTransportOptions.port}
   * set), where the vault is opened by the user's own Obsidian under its own
   * config.
   *
   * @default `undefined` (Obsidian's own default, `.obsidian`)
   */
  readonly configDirectory?: string;

  /**
   * Grace window in milliseconds for fast-failing a **dead boot** of the owned
   * instance.
   *
   * When an asar cannot run on the launched Electron shell (the installer
   * version is too old for the app version), the renderer loads but never
   * bootstraps: `document.body` stays empty and `window.app` remains
   * `undefined` — a black screen. Rather than waiting out the full readiness
   * timeout, the owned-vault readiness poll concludes the boot is dead once the
   * renderer has been `document.readyState` `'complete'` for this long with no
   * `window.app` and an empty `<body>`, and throws a
   * `RendererFailedToInitializeError`. Only applies to an owned instance
   * (ignored in attach mode, {@link port} set). Set `0` to disable fast-fail and
   * restore the plain wait-out-the-readiness-timeout behavior.
   *
   * @default `10000`
   */
  readonly deadBootGraceInMilliseconds?: number;

  /**
   * CDP host.
   * Defaults to `'localhost'`
   */
  readonly host?: string;

  /**
   * Marks {@link port} as the CDP port of a **harness-owned, isolated instance**
   * that the global setup already launched and prepared (vault registered,
   * plugin enabled).
   *
   * Populated automatically by the global setup and provided to test workers via
   * the framework's context mechanism (e.g. Vitest `provide`/`inject`). When set,
   * the worker **attaches** to the owned instance on {@link port} instead of
   * launching its own, and skips the user-scope vault-registration preflight —
   * the owned instance's vault lives in an isolated user-data config, not the
   * user-scope registry. Do not set this manually; for plain attach mode use
   * {@link port} alone.
   *
   * @default `undefined`
   */
  readonly isHarnessOwnedInstance?: boolean | undefined;

  /**
   * Whether the owned desktop Obsidian window is shown on screen.
   *
   * When `false`, the harness launches the owned instance with
   * keep-alive Chromium flags and moves its window **off-screen** once Electron's
   * remote bridge is available, so the run never steals focus or pops a window in
   * front of you. Off-screen (not minimized) keeps the renderer live, so
   * `setTimeout`, `requestAnimationFrame`, `:hover`, and trusted input behave
   * identically to a visible window. Windows opened later in the instance, such as a
   * second vault's or a popout, are hidden before they are shown. Popouts that a saved
   * layout reopens while Obsidian starts may flash, like the first window. Defaults to
   * `true`; integration setup explicitly passes `false` to avoid stealing focus. Ignored in attach mode
   * ({@link port} set) — the harness never
   * moves the user's own running window.
   *
   * @default `true`
   */
  readonly isObsidianAppVisible?: boolean;

  /**
   * How old a leftover directory must be before {@link shouldSweepLeftovers}
   * removes it.
   *
   * The gate matters most on desktop: runs are deliberately **not** serialized
   * (each owns an isolated instance), and every project on the machine shares
   * one temp directory, so a young `temp-vault-*` / `userdata-*` directory may
   * well belong to a run that is still in flight. Raise it if a run of yours can
   * outlive the default; set `0` to remove every match regardless of age.
   *
   * @default `7200000`
   */
  readonly leftoverMaxAgeInMilliseconds?: number;

  /**
   * Pins the **Electron shell** (installer build) the owned instance runs.
   *
   * Accepts an explicit `'x.y.z'`, `'public-latest'`, or `'catalyst-latest'`.
   * The matching GitHub release installer is downloaded and extracted to a
   * portable shell (cached for reuse). Public releases only — catalyst builds
   * have no public installer. Ignored when {@link port} (attach mode) is set.
   *
   * @default `undefined`
   */
  readonly obsidianInstallerVersion?: string | undefined;

  /**
   * Pins the **Obsidian app version** (asar) the owned instance runs.
   *
   * Accepts an explicit `'x.y.z'`, `'public-latest'`, or `'catalyst-latest'`.
   * Versions at or above the shell version are applied as a cheap asar swap;
   * older versions transparently use the matching installer shell. When omitted,
   * the user's currently-installed version is used. Ignored when {@link port}
   * (attach mode) is set.
   *
   * @default `undefined`
   */
  readonly obsidianVersion?: string | undefined;

  /**
   * Absolute path to a **persistent** user-data profile for the owned instance,
   * reused instead of a fresh temporary one and never deleted. Use it for a profile
   * the owner signed in to once by hand, so a suite can drive Obsidian Sync and
   * Obsidian Publish. With it the harness merges the vault into the profile's own
   * `obsidian.json` (reusing the id the profile already gives that vault, which is
   * what Sync keys its connection to), keeps every other vault, and refuses a second
   * concurrent run on the same profile with `PersistentProfileInUseError`. Open the
   * vault in place (`connectToCdp({ vault })`, or `new TemporaryVault(path)`) rather
   * than a temporary copy, since Sync is connected to the real folder. Ignored in
   * attach mode ({@link port} set).
   *
   * @default `undefined`
   */
  readonly persistentUserDataDirectory?: string;

  /**
   * CDP port of an already-running Obsidian to **attach** to (the
   * `--remote-debugging-port` it was launched with). When set, the harness
   * attaches instead of owning an instance, and the version knobs are ignored.
   * When omitted, an owned isolated instance is launched on an automatically
   * chosen free port (no port is hardcoded).
   *
   * @default `undefined`
   */
  readonly port?: number;

  /**
   * Whether to launch the owned instance with Chromium's sandbox disabled
   * (`--no-sandbox`).
   *
   * Needed to boot an owned instance on Linux when there is no
   * correctly-configured setuid `chrome-sandbox` helper — e.g. a portable shell
   * extracted from an installer, or a CI runner launching as a non-root user, in
   * which case the renderer otherwise refuses to start. Harmless on
   * Windows/macOS. Ignored in attach mode ({@link port} set) — the harness never
   * relaunches the user's running instance.
   *
   * @default `false`
   */
  readonly shouldDisableSandbox?: boolean;

  /**
   * Whether a `dist/` older than the sources it was built from fails the run.
   *
   * When `true` (the default) the global setup compares `main.js` in the dist
   * folder it is about to install against the newest file under `src/` (tests
   * excluded), plus `manifest.json` and `styles.css`, and throws
   * `StaleBuildError` when the build is older — before the owned instance is
   * launched, so a stale build costs a `stat` rather than a boot.
   *
   * Set it to `false` for a project that deliberately tests a shipped artifact.
   * Doing so downgrades the failure to a warning — it never goes silent, because
   * a suite that PASSES against a stale build proves nothing and says so to
   * nobody. For a single run, `OBSIDIAN_TEST_ALLOW_STALE_BUILD=1` does the same
   * without editing a tracked file, and takes precedence over this option.
   *
   * @default `true`
   */
  readonly shouldFailOnStaleBuild?: boolean;

  /**
   * Whether the harness removes the temporary directories earlier runs leaked.
   *
   * When `true` (the default), each run sweeps at start and at end for
   * `temp-vault-*` staging directories and owned `userdata-*` instance profiles
   * older than {@link leftoverMaxAgeInMilliseconds}. A run killed mid-flight
   * never reaches its own cleanup, so without this the temp directory grows
   * without bound.
   *
   * @default `true`
   */
  readonly shouldSweepLeftovers?: boolean;

  /**
   * Whether an **unrunnable** installer↔app version pair fails fast before launch.
   *
   * When `true` (the default), an installer below the app's run floor (the
   * oldest installer the app's asar can boot on) throws
   * `IncompatibleInstallerVersionError` from version resolution, before anything
   * is downloaded or launched. Set `false` to let the pin proceed to launch
   * instead — where the reactive dead-boot fast-fail
   * (`RendererFailedToInitializeError`, see {@link deadBootGraceInMilliseconds})
   * still catches the black-screen boot, and the `'unrunnable'` verdict is
   * surfaced as data rather than thrown. Only applies to an owned instance
   * (ignored in attach mode, {@link port} set).
   *
   * @default `true`
   */
  readonly shouldThrowOnIncompatibleInstaller?: boolean;

  /**
   * Whether a **silent asar fallback** fails fast after boot.
   *
   * When an asar is swapped onto an installer shell too old for it, the instance
   * may not dead-boot — it can silently revert to the installer's own bundled
   * asar and run the **wrong (older)** version behind a healthy UI. When `true`
   * (the default), the transport verifies the running app version against the pin
   * post-boot and throws `SilentAsarFallbackError` on a mismatch. Set `false` to
   * let the boot proceed — the mismatch is then surfaced as data (the fallback
   * verdict) rather than thrown. Only applies to an owned instance running a
   * swapped-in asar (ignored in attach mode, {@link port} set, and when no asar is
   * swapped — there is nothing to verify).
   *
   * @default `true`
   */
  readonly shouldThrowOnSilentAsarFallback?: boolean;

  /**
   * Whether the owned-instance compatibility **nag warnings** are emitted.
   *
   * Covers **both** compatibility nags: the offline installer↔app warning (a
   * runnable installer below the recommended floor) and the post-boot
   * runtime-Electron warning (a live Electron below the app's recommended
   * minimum). When `true` (the default) each fires via the harness log; set
   * `false` to silence both — the verdicts are still computed and surfaced as
   * data (`compatibility` / `electronCompatibility`), only the log is suppressed.
   * Does not affect the `'unrunnable'` throw (see
   * {@link shouldThrowOnIncompatibleInstaller}). Only applies to an owned
   * instance (ignored in attach mode, {@link port} set).
   *
   * @default `true`
   */
  readonly shouldWarnOnCompatibilityIssues?: boolean;

  /**
   * Discriminant for the transport type.
   */
  readonly type: 'obsidian-cdp';

  /**
   * How long opening a vault may take before it fails: the owned instance's
   * readiness poll, or the wait for a vault window the attached instance was asked
   * to open. The layout-ready wait polls from Node, one short eval per poll, so a
   * large vault whose layout takes minutes needs only this raised, never
   * {@link commandTimeoutInMilliseconds}.
   *
   * @default `30000`
   */
  readonly vaultReadyTimeoutInMilliseconds?: number;
}

/**
 * Discriminated union of all supported transport configurations.
 *
 * Used in vitest `environmentOptions.obsidianTransport` to select and
 * configure the transport for integration tests.
 */
export type ObsidianTransportOptions =
  | ObsidianAndroidAppiumTransportOptions
  | ObsidianCdpTransportOptions;

/**
 * Whether these options describe a mobile transport.
 *
 * The same fact as {@link ObsidianTransport.isMobile}, but knowable from the options alone — so a caller
 * can act on it before paying for a device. Reading it off a live transport means booting the emulator
 * and the Appium session first, which is ~70 s to learn something the discriminant already says.
 *
 * @param options - The resolved transport options.
 * @returns `true` for a mobile transport, `false` for desktop.
 */
// eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `ObsidianTransportOptions` is one transport options bag read by five helpers, so no per-owner name can satisfy them all.
export function checkIsMobileTransport(options: ObsidianTransportOptions): boolean {
  return options.type === 'obsidian-android-appium';
}

/**
 * The config folder a vault the harness **owns** will actually read, or `undefined` when it is
 * Obsidian's own default.
 *
 * {@link ObsidianCdpTransportOptions.configDirectory} is the only knob that moves it, and it is
 * meaningful only in owned mode: in attach mode the vault is opened by the user's own Obsidian under
 * its own config, and on Android there is no override at all. Anything the harness writes into a vault
 * before it is opened has to go where that vault will look, so this is the answer every such writer
 * needs — see `ensureHeadlessVaultConfig`.
 *
 * @param options - The resolved transport options.
 * @returns The overridden config folder name, or `null` for Obsidian's default.
 */
// eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `ObsidianTransportOptions` is one transport options bag read by five helpers, so no per-owner name can satisfy them all.
export function resolveOwnedConfigDirectory(options: ObsidianTransportOptions): null | string {
  return options.type === 'obsidian-cdp' && options.port === undefined ? options.configDirectory ?? null : null;
}
