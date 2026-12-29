/**
 * @file
 *
 * Framework-agnostic core logic for integration test global setup and teardown.
 *
 * Vitest and Jest adapters delegate to these functions.
 */

/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import type { PluginManifest } from 'obsidian';

import {
  existsSync,
  rmSync
} from 'node:fs';
import {
  readFile,
  stat
} from 'node:fs/promises';
import {
  basename,
  join,
  relative,
  sep
} from 'node:path';
import process, { loadEnvFile } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

import type { CommonArguments } from '../eval/eval-in-obsidian.ts';
import type { EnablePluginResult } from '../plugin/enable-plugin.ts';
import type { ObsidianTransportOptions } from '../transport/transport-options.ts';
import type { ObsidianTransport } from '../transport/transport.ts';
import type { PopulateFilesParams } from '../vault/temporary-vault.ts';
import type { SetupLock } from './setup-lock.ts';

import { AppiumTransport } from '../android/appium/transport-appium.ts';
import { DEFAULT_CONFIG_DIRECTORY } from '../desktop/config-directory.ts';
import { DesktopCdpTransport } from '../desktop/transport-desktop-cdp.ts';
import { errorToString } from '../error-to-string.ts';
import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { log } from '../log.ts';
import { resolvePluginCoverageSettings } from '../plugin-coverage/plugin-coverage-options.ts';
import {
  clearPluginCoverageTakes,
  generatePluginCoverageReport
} from '../plugin-coverage/plugin-coverage-report.ts';
import { DesktopOnlyPluginSkipError } from '../plugin/desktop-only-plugin-skip-error.ts';
import {
  enablePluginWithErrorCapture,
  getGenericPluginLoadFailureMessage
} from '../plugin/enable-plugin.ts';
import {
  computeBackoffDelayInMilliseconds,
  resolvePluginEnableRetryCount,
  resolvePluginEnableRetryDelayInMilliseconds,
  shouldRetryPluginEnable
} from '../plugin/plugin-enable-retry.ts';
import {
  checkIsBuildStale,
  findNewestSourceModification,
  willFailOnStaleBuild
} from '../plugin/stale-build-detection.ts';
import { StaleBuildError } from '../plugin/stale-build-error.ts';
import { installPluginIntoVault } from '../plugin/vault-plugin-install.ts';
import { createTransportFromOptions } from '../transport/transport-factory.ts';
import {
  checkIsMobileTransport,
  resolveOwnedConfigDirectory
} from '../transport/transport-options.ts';
import { ensureHeadlessVaultConfig } from '../vault/headless-vault-config.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import {
  resolveLeftoverMaxAgeInMilliseconds,
  sweepHostLeftovers,
  willSweepLeftovers
} from './leftover-cleanup.ts';
import {
  acquireSetupLock,
  ANDROID_SETUP_LOCK_SCOPE
} from './setup-lock.ts';

const DEFAULT_TRANSPORT_TYPE = 'obsidian-cdp';
const DIST_DEV = 'dist/dev';
const DIST_BUILD = 'dist/build';
const MAIN_JS = 'main.js';

/**
 * Tracks setups that completed successfully but haven't been torn down yet.
 * Used by the `beforeExit` handler to clean up when a test runner exits
 * without calling teardown (e.g., when one project's setup fails and the
 * runner aborts before tearing down already-initialized projects).
 */
const activeSetups = new Set<CoreSetupResult>();
const disposedResults = new WeakSet<CoreSetupResult>();
let isCleanupHandlerRegistered = false;

/**
 * The cross-process setup lock held by each active setup. Released when the
 * setup is torn down (or by the process cleanup handlers), allowing a competing
 * run to proceed. See {@link acquireSetupLock}.
 */
const setupLocks = new Map<CoreSetupResult, SetupLock>();

/**
 * What each setup needs at teardown to report its plugin coverage, for setups that collect it.
 */
const pluginCoveragePlans = new WeakMap<CoreSetupResult, PluginCoveragePlan>();

/**
 * Parameters for {@link coreSetup}.
 */
export interface CoreSetupOptions {
  /**
   * Community-plugin ids to enable in the vault **in addition to** the
   * plugin-under-test, after it is enabled. Each id's built files must already be
   * present under `.obsidian/plugins/<id>/` — seed them via {@link CoreSetupOptions.populate}
   * (e.g. with `buildDemoVaultPopulate`). Enabling goes through the same
   * retry/load-verify path as the plugin-under-test. Composes with
   * `installPlugin: false` (enable extras into an otherwise plugin-less vault).
   */
  readonly enableCommunityPlugins?: readonly string[] | undefined;

  /**
   * Whether to install and enable the built plugin in the temp vault. Defaults
   * to `true`. Set to `false` for a **non-plugin** consumer (e.g. a typings
   * crawler) that only needs a registered, empty vault to `evalInObsidian`
   * against: the plugin `dist`/`manifest.json` read, the copy into the config
   * folder's `plugins/`, the `community-plugins.json` write, and the enable step
   * are all skipped, while the transport, temp vault, registration, and
   * worker-facing endpoint provisioning still run unchanged.
   */
  readonly installPlugin?: boolean | undefined;

  /**
   * When the plugin under test is first loaded.
   *
   * - `'app-start'` lists it in `community-plugins.json` before the vault opens, so Obsidian loads it during startup,
   *   while the layout is still being restored.
   * - `'after-layout-ready'` leaves it out of that list, and the harness enables it once the vault has opened and its
   *   layout is ready — the path a user takes when they turn the plugin on in settings.
   *
   * A plugin can break on one and not the other (an `onload` that reads the workspace before `onLayoutReady`, or one
   * that waits for a `layout-ready` that already fired), so a suite is worth running both ways: two projects that
   * differ only in this option. Ignored with `installPlugin: false`.
   *
   * @default 'app-start'
   */
  readonly pluginEnableTiming?: 'after-layout-ready' | 'app-start' | undefined;

  /**
   * Files and folders to write into the vault **before** Obsidian opens it, so
   * its startup scan indexes them in one pass (see {@link TemporaryVault.populate}).
   * Use this for large fixtures — writing thousands of notes after open and
   * forcing a re-scan is far slower and less reliable.
   *
   * Keys naming the config folder are written as `.obsidian/…`; under a
   * `configDirectory` override {@link remapConfigDirectoryKeys} redirects them to
   * the folder the vault will actually read, so a map does not have to carry a
   * second copy of the override.
   */
  readonly populate?: PopulateFilesParams | undefined;

  /**
  Transport options. When omitted, uses an off-screen owned desktop instance.
   */
  readonly transportOptions?: ObsidianTransportOptions | undefined;
}

/**
 * Result returned by {@link coreSetup}, used by framework adapters
 * to pass context to test workers.
 */
export interface CoreSetupResult {
  /**
  The temporary vault created during setup.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport instance used during setup.
   */
  readonly transport: ObsidianTransport;

  /**
  Short label for log messages (e.g. `"obsidian-cdp"`).
   */
  readonly transportLabel: string;

  /**
  The transport options that were resolved.
   */
  readonly transportOptions: ObsidianTransportOptions | undefined;
}

/**
 * Parameters for {@link activateSetupResult}.
 */
interface ActivateSetupResultParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The setup lock held for this setup, if one was taken.
   */
  readonly lock: SetupLock | undefined;

  /**
  The temporary vault created during setup.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport instance used during setup.
   */
  readonly transport: ObsidianTransport;

  /**
  The resolved transport options.
   */
  readonly transportOptions: ObsidianTransportOptions | undefined;
}

/**
 * Parameters for {@link assertBuildIsFresh}.
 */
interface AssertBuildIsFreshParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The project root holding both the sources and the dist folder.
   */
  readonly projectRoot: string;

  /**
  Whether a plugin is being installed at all — a vault that stays empty installs no build to be stale.
   */
  readonly shouldInstallPlugin: boolean;

  /**
  The resolved transport options (source of {@link ObsidianTransportOptions.shouldFailOnStaleBuild}).
   */
  readonly transportOptions: ObsidianTransportOptions;
}

/**
 * Parameters for {@link copyPluginIntoVault}.
 */
interface CopyPluginIntoVaultParams {
  /**
  The config folder the vault will read, when overridden away from `.obsidian` — the resolved
  {@link resolveOwnedConfigDirectory} value, which is `undefined` for Obsidian's own default.
   */
  readonly configDirectory: string | undefined;

  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The project root to resolve the built plugin from.
   */
  readonly projectRoot: string;

  /**
  Whether the plugin goes into `community-plugins.json`, so it loads with the vault. See
  {@link CoreSetupOptions.pluginEnableTiming}.
   */
  readonly shouldEnableOnLoad: boolean;

  /**
  The temp vault to copy the plugin into.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport (used for the mobile/desktop-only compatibility check).
   */
  readonly transport: ObsidianTransport;
}

/**
 * Parameters for {@link enableExtraCommunityPlugins}.
 */
interface EnableExtraCommunityPluginsParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The ids of the extra community plugins to enable (their binaries must already be in the vault).
   */
  readonly pluginIds: readonly string[];

  /**
  The temp vault the plugins were seeded into.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport to evaluate against.
   */
  readonly transport: ObsidianTransport;

  /**
  The resolved transport options (source of the plugin-enable retry knobs).
   */
  readonly transportOptions: null | ObsidianTransportOptions;
}

/**
 * Parameters for {@link enablePluginInVault}.
 */
interface EnablePluginInVaultParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The id of the plugin to enable.
   */
  readonly pluginId: string;

  /**
  The temp vault the plugin was copied into.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport to evaluate against.
   */
  readonly transport: ObsidianTransport;

  /**
  The resolved transport options (source of the plugin-enable retry knobs).
   */
  readonly transportOptions: null | ObsidianTransportOptions;
}

/**
 * Parameters for {@link logPluginStartupLoad}.
 */
interface LogPluginStartupLoadParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The id of the plugin under test.
   */
  readonly pluginId: string;

  /**
  Whether the plugin was enabled in `community-plugins.json`, so it should have loaded with the vault.
   */
  readonly shouldEnableOnLoad: boolean;

  /**
  The temp vault the plugin was copied into.
   */
  readonly temporaryVault: TemporaryVault;

  /**
  The transport to evaluate against.
   */
  readonly transport: ObsidianTransport;
}

/**
 * Where a setup's plugin coverage goes and what it measures.
 */
interface PluginCoveragePlan {
  readonly outputDirectory: string;
  readonly pluginDirectory: null | string;
  readonly projectRoot: string;
}

/**
 * The input {@link logPluginStartupLoad} sends into Obsidian.
 */
interface PluginStartupLoadInput {
  /**
  The id of the plugin under test.
   */
  readonly pluginId: string;
}

/**
 * What {@link preparePluginCoverage} decided.
 */
interface PreparedPluginCoverage {
  readonly outputDirectory: null | string;
  readonly transportOptions: ObsidianTransportOptions;
}

/**
 * Parameters for {@link preparePluginCoverage}.
 */
interface PreparePluginCoverageParams {
  readonly label: string;
  readonly projectRoot: string;
  readonly transportOptions: ObsidianTransportOptions;
}

/**
 * Parameters for {@link recordPluginCoveragePlan}.
 */
interface RecordPluginCoveragePlanParams {
  readonly outputDirectory: null | string;
  readonly projectRoot: string;
  readonly result: CoreSetupResult;
  readonly shouldInstallPlugin: boolean;
}

/**
 * Parameters for {@link skipIfDesktopOnly}.
 */
interface SkipIfDesktopOnlyParams {
  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  The project root to resolve the built plugin's manifest from.
   */
  readonly projectRoot: string;

  /**
  Whether a plugin is being installed at all -- there is nothing to check when the vault stays empty.
   */
  readonly shouldInstallPlugin: boolean;

  /**
  The resolved transport options, whose discriminant says whether this run is mobile.
   */
  readonly transportOptions: ObsidianTransportOptions;
}

/**
 * Parameters for {@link sweepLeftovers}.
 */
interface SweepLeftoversParams {
  /**
  Directory names to keep regardless of age (e.g. a concurrent setup's vault).
   */
  readonly excludedNames?: readonly string[] | undefined;

  /**
  Short label for log messages.
   */
  readonly label: string;

  /**
  Which end of the run is sweeping, for the log prefix.
   */
  readonly phase: 'setup' | 'teardown';

  /**
  The resolved transport options (source of the sweep knobs).
   */
  readonly transportOptions: ObsidianTransportOptions | undefined;
}

/**
 * Parameters for {@link writePluginCoverageReport}.
 */
interface WritePluginCoverageReportParams {
  readonly label: string;
  readonly plan: PluginCoveragePlan;
}

/**
 * Framework-agnostic global setup logic.
 *
 * Loads `.env` from the project root, creates a transport, creates and registers
 * a temporary vault with Obsidian, and — unless {@link CoreSetupOptions.installPlugin}
 * is `false` — copies the built plugin into the vault and enables it. The
 * plugin-less mode still launches the owned instance and publishes its
 * worker-facing endpoint, so a non-plugin consumer reuses the same attach wiring.
 *
 * @param params - Setup parameters.
 * @returns The setup result containing the temp vault, transport, and resolved options.
 */
export async function coreSetup(params?: CoreSetupOptions): Promise<CoreSetupResult> {
  const projectRoot = findProjectRoot();
  const envFilePath = join(projectRoot, '.env');
  if (existsSync(envFilePath)) {
    loadEnvFile(envFilePath);
  }

  const resolvedTransportOptions = resolveIntegrationTransportOptions(params?.transportOptions);
  const label = resolvedTransportOptions.type;
  const coverage = await preparePluginCoverage({ label, projectRoot, transportOptions: resolvedTransportOptions });
  const { transportOptions } = coverage;
  const shouldInstallPlugin = params?.installPlugin !== false;

  // Before the lock, the sweep and above all the transport: creating a mobile transport boots the AVD and
  // auto-starts Appium (~70 s) only to reach the same conclusion from `transport.isMobile` further down.
  // Neither input needs a device -- the manifest is on disk and the discriminant already says mobile.
  await skipIfDesktopOnly({ label, projectRoot, shouldInstallPlugin, transportOptions });

  // Same place, same reasoning: the newest source and `main.js`'s mtime are both on disk, so a run about to
  // install yesterday's plugin is refused before an AVD boots rather than after it fails confusingly.
  await assertBuildIsFresh({ label, projectRoot, shouldInstallPlugin, transportOptions });

  const lockScope = getLockScope(transportOptions);

  let lock: SetupLock | undefined;
  if (lockScope !== null) {
    log(`[integration-setup:${label}] Acquiring '${lockScope}' setup lock (serializes against any concurrent integration-test run)...`);
    lock = await acquireSetupLock({ label, scope: lockScope });
    log(`[integration-setup:${label}] Setup lock acquired.`);
  }

  await sweepLeftovers({ label, phase: 'setup', transportOptions });

  let transport: ObsidianTransport | undefined;
  let temporaryVault: TemporaryVault | undefined;

  try {
    log(`[integration-setup:${label}] Creating transport...`);
    transport = await createTransportFromOptions(transportOptions);
    log(`[integration-setup:${label}] Transport created: ${transport.constructor.name}`);

    log(`[integration-setup:${label}] Project root: ${projectRoot}`);

    temporaryVault = new TemporaryVault();
    log(`[integration-setup:${label}] Created temp vault: ${temporaryVault.path}`);

    /*
     * Which folder this vault will actually read, resolved once and handed to every writer below.
     * Every pre-open write has to agree on it: one that hardcodes `.obsidian` under an override writes
     * somewhere nothing looks, and nothing throws to say so.
     */
    const configDirectory = resolveOwnedConfigDirectory(transportOptions) ?? undefined;

    let pluginId: string | undefined;

    if (shouldInstallPlugin) {
      pluginId = await copyPluginIntoVault({
        configDirectory,
        label,
        projectRoot,
        shouldEnableOnLoad: checkShouldEnableOnLoad(params),
        temporaryVault,
        transport
      });
    } else {
      log(`[integration-setup:${label}] Skipping plugin install (installPlugin: false) — registering an empty vault.`);
    }

    if (params?.populate) {
      const populate = remapConfigDirectoryKeys(params.populate, configDirectory);
      const entryCount = Object.keys(populate).length;
      log(`[integration-setup:${label}] Populating vault with ${String(entryCount)} entries before open...`);
      temporaryVault.populate(populate);
    }

    await ensureHeadlessVaultConfig({
      configDirectory,
      label,
      vaultPath: temporaryVault.path
    });

    // `register` pushes the directory to the device before registering it, so every write above —
    // the plugin copy, the populate map, and the headless config just written — reaches the app.
    log(`[integration-setup:${label}] Registering vault...`);
    await temporaryVault.register(transport);
    log(`[integration-setup:${label}] Vault registered.`);

    if (pluginId !== undefined) {
      await logPluginStartupLoad({ label, pluginId, shouldEnableOnLoad: checkShouldEnableOnLoad(params), temporaryVault, transport });
      await enablePluginInVault({ label, pluginId, temporaryVault, transport, transportOptions });
    }

    await enableExtraCommunityPlugins({
      label,
      pluginIds: params?.enableCommunityPlugins ?? [],
      temporaryVault,
      transport,
      transportOptions
    });

    const result = await activateSetupResult({ label, lock, temporaryVault, transport, transportOptions });
    await recordPluginCoveragePlan({ outputDirectory: coverage.outputDirectory, projectRoot, result, shouldInstallPlugin });
    return result;
  } catch (error: unknown) {
    log(`[integration-setup:${label}] Setup failed, cleaning up...`);
    try {
      if (temporaryVault && transport) {
        await temporaryVault.dispose(transport);
      }
    } catch (cleanupError: unknown) {
      log(`[integration-setup:${label}] Vault cleanup error (non-fatal): ${errorToString(cleanupError)}`);
    }
    try {
      await transport?.dispose?.();
    } catch (cleanupError: unknown) {
      log(`[integration-setup:${label}] Transport cleanup error (non-fatal): ${errorToString(cleanupError)}`);
    }

    // Release the lock so a waiting run can proceed even though this run failed.
    lock?.release();

    log(`[integration-setup:${label}] NOTE: If the test runner reports "No test files found", ignore it — it is a side effect of the setup failure above.`);
    throw error;
  }
}

/**
 * Framework-agnostic global teardown logic.
 *
 * Disposes of the temporary vault and transport created during setup.
 *
 * @param result - The result from {@link coreSetup}. When `undefined`, does nothing.
 */
export async function coreTeardown(result?: CoreSetupResult): Promise<void> {
  if (!result || disposedResults.has(result)) {
    return;
  }
  disposedResults.add(result);

  log(`[integration-teardown:${result.transportLabel}] Tearing down...`);

  try {
    await teardownAsync(result);
  } catch (error: unknown) {
    log(`[integration-teardown:${result.transportLabel}] Cleanup error (non-fatal): ${errorToString(error)}`);
  } finally {
    activeSetups.delete(result);
    releaseSetupLock(result);
  }

  await sweepLeftovers({
    excludedNames: [...activeSetups].map((activeSetup) => basename(activeSetup.temporaryVault.path)),
    label: result.transportLabel,
    phase: 'teardown',
    transportOptions: result.transportOptions
  });
}

/**
 * Redirects a populate map's config-folder entries to the folder the vault will actually read.
 *
 * A populate map names its destinations vault-relative, and everything that builds one — including
 * `buildDemoVaultPopulate`, which seeds `.obsidian/*` config files and injected community plugins'
 * binaries — writes them under a literal `.obsidian/`, because that is the folder Obsidian uses when nothing
 * overrides it. Under a `configDirectory` override those entries land in a folder the vault never opens, and
 * the plugins seeded that way come back as the generic "enabled but not loaded" with nothing naming a config
 * folder. Rewriting the key here fixes every consumer at once — a hand-written map as much as a demo vault's
 * — and needs no second copy of the override for a caller to keep in sync with their transport options.
 *
 * Safe rather than magic: the vault is one the harness made for this run and has exactly one config folder,
 * so under an override a `.obsidian/` entry is dead weight nothing reads. Only a leading `.obsidian` path
 * SEGMENT moves; a note whose name merely contains the string does not.
 *
 * @param populate - The consumer's populate map.
 * @param configDirectory - The resolved override, or `undefined` for Obsidian's default (a no-op).
 * @returns The map with its config-folder keys redirected, or the original map when there is nothing to move.
 */
// eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `PopulateFilesParams` is one bag shared by `TemporaryVault.populate` and this remap, so no per-owner name can satisfy both.
export function remapConfigDirectoryKeys(populate: PopulateFilesParams, configDirectory: string | undefined): PopulateFilesParams {
  if (configDirectory === undefined || configDirectory === DEFAULT_CONFIG_DIRECTORY) {
    return populate;
  }

  const prefix = `${DEFAULT_CONFIG_DIRECTORY}/`;
  const remapped: PopulateFilesParams = {};
  for (const [path, content] of Object.entries(populate)) {
    remapped[path.startsWith(prefix) ? `${configDirectory}/${path.slice(prefix.length)}` : path] = content;
  }

  return remapped;
}

/**
 * Resolves transport options for an integration run.
 *
 * Desktop launches are normally visible, but test setup explicitly keeps its
 * owned instance off-screen so it does not interrupt the developer.
 *
 * @param options - Consumer-provided transport options.
 * @returns Options with the desktop integration visibility default applied.
 */
// eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `ObsidianTransportOptions` is one transport options bag read by five helpers, so no per-owner name can satisfy them all.
export function resolveIntegrationTransportOptions(options?: ObsidianTransportOptions): ObsidianTransportOptions {
  return options?.type === 'obsidian-android-appium'
    ? options
    : {
      ...options,
      isObsidianAppVisible: options?.isObsidianAppVisible ?? false,
      type: 'obsidian-cdp'
    };
}

/**
 * Builds the setup result, records it as active with its lock, arms the process cleanup handler, and leaves the page's
 * focus emulation to the workers.
 *
 * @param params - What setup produced.
 * @returns The setup result.
 */
async function activateSetupResult(params: ActivateSetupResultParams): Promise<CoreSetupResult> {
  const { label, lock, temporaryVault, transport, transportOptions } = params;
  const augmentedOptions = augmentTransportOptions(transportOptions, transport);
  const result: CoreSetupResult = { temporaryVault, transport, transportLabel: label, transportOptions: augmentedOptions ?? undefined };
  activeSetups.add(result);
  if (lock) {
    setupLocks.set(result, lock);
  }
  registerProcessCleanupHandler();
  if (transport instanceof DesktopCdpTransport) {
    await transport.handOverPageFocusEmulation();
  }
  return result;
}

/**
 * Augments transport options with reuse info so test workers can reattach to the
 * instance the global setup already launched instead of creating their own:
 *
 * - **Appium** — injects the established `sessionId`/`deviceId`.
 * - **Owned desktop CDP** — injects the owned instance's `host`/`port` (chosen
 *   at launch) plus the internal `isHarnessOwnedInstance` flag, so each worker
 *   **attaches** to that instance over CDP rather than launching (and never
 *   registering) its own — the bug that otherwise leaves a worker's transport
 *   with no CDP endpoint.
 *
 * @param options - The original transport options.
 * @param transport - The transport instance created during setup.
 * @returns The augmented options, or the original options if not applicable.
 */
/**
 * Refuses a run whose built plugin predates its sources, before anything costly has happened.
 *
 * A no-op unless a plugin is being installed. Otherwise both inputs are on disk — the newest source and
 * `main.js`'s mtime — so this runs beside {@link skipIfDesktopOnly}, before the lock, the sweep and the
 * transport: a mobile run must not boot an AVD (~70-200 s) to reach a verdict a `stat` could give.
 *
 * It inherits that function's other discipline too. A missing or unreadable build is **swallowed**, left to
 * {@link resolveDistPath} and {@link copyPluginIntoVault} to report downstream in their own words, so this
 * guard cannot change what a no-build run does today. And a project with no `src/` is never called stale —
 * see {@link checkIsBuildStale}.
 *
 * Escaping the failure downgrades it to a warning rather than to silence: the direction this exists for is
 * the run that PASSES against a stale build, which costs nothing visible and proves nothing.
 *
 * @param params - The transport label, project root, transport options and whether a plugin is installed.
 * @throws {StaleBuildError} When the build is older than its sources and the failure is not escaped.
 */
async function assertBuildIsFresh(params: AssertBuildIsFreshParams): Promise<void> {
  const { label, projectRoot, shouldInstallPlugin, transportOptions } = params;

  if (!shouldInstallPlugin) {
    return;
  }

  let distPath: string;
  let buildModifiedAtInMilliseconds: number;
  try {
    distPath = await resolveDistPath(projectRoot);
    const buildStat = await stat(join(distPath, MAIN_JS));
    buildModifiedAtInMilliseconds = buildStat.mtimeMs;
  } catch {
    return;
  }

  const newestSource = await findNewestSourceModification(projectRoot);
  const relativeDistPath = relative(projectRoot, distPath).split(sep).join('/');

  // The `newestSource` test is redundant with the verdict — `checkIsBuildStale` is `false` without one — and
  // is written out so the narrowing below needs no cast.
  if (!newestSource || !checkIsBuildStale({ buildModifiedAtInMilliseconds, newestSource })) {
    log(
      `[integration-setup:${label}] Build is fresh: ${relativeDistPath}/${MAIN_JS} `
        + `(${new Date(buildModifiedAtInMilliseconds).toISOString()}) is not older than ${
          newestSource
            ? `${newestSource.path} (${new Date(newestSource.modifiedAtInMilliseconds).toISOString()}).`
            : 'any source — this project has none under src/, so freshness was not provable.'
        }`
    );
    return;
  }

  const error = new StaleBuildError({
    buildModifiedAtInMilliseconds,
    distPath: relativeDistPath,
    sourceModifiedAtInMilliseconds: newestSource.modifiedAtInMilliseconds,
    sourcePath: newestSource.path
  });

  if (willFailOnStaleBuild(transportOptions)) {
    throw error;
  }

  // Loud, and never silent: the escape hatch exists for a run that deliberately tests a shipped artifact,
  // and what that run must not do is forget which one it tested. `description` rather than `message`, so the
  // remedy is not recited at a reader who has already applied it.
  log(`[integration-setup:${label}] WARNING: ${error.description} Continuing anyway — the stale-build failure is switched off.`);
}

function augmentTransportOptions(
  options: ObsidianTransportOptions | undefined,
  transport: ObsidianTransport
): null | ObsidianTransportOptions {
  if (options?.type === 'obsidian-android-appium' && transport instanceof AppiumTransport) {
    const sessionInfo = transport.getSessionInfo();
    log(`[integration-setup:${options.type}] Session reuse info: sessionId=${sessionInfo.sessionId}, deviceId=${sessionInfo.deviceId}`);
    return {
      ...options,
      deviceId: sessionInfo.deviceId,
      sessionId: sessionInfo.sessionId,
      ...(sessionInfo.systemServerIdentity !== undefined && { systemServerIdentity: sessionInfo.systemServerIdentity })
    };
  }

  if ((options === undefined || options.type === 'obsidian-cdp') && transport instanceof DesktopCdpTransport) {
    const endpoint = transport.getOwnedInstanceEndpoint();
    if (endpoint) {
      log(`[integration-setup:${DEFAULT_TRANSPORT_TYPE}] Owned instance reuse info: host=${endpoint.host}, port=${String(endpoint.port)}`);
      return {
        ...options,
        host: endpoint.host,
        isHarnessOwnedInstance: true,
        port: endpoint.port,
        type: 'obsidian-cdp'
      };
    }
  }

  return options ?? null;
}

/**
 * Whether the plugin under test goes into `community-plugins.json`, so it loads with the vault. See
 * {@link CoreSetupOptions.pluginEnableTiming}.
 *
 * @param params - The setup options.
 * @returns `false` only for `pluginEnableTiming: 'after-layout-ready'`.
 */
function checkShouldEnableOnLoad(params: CoreSetupOptions | undefined): boolean {
  return params?.pluginEnableTiming !== 'after-layout-ready';
}

/**
 * Copies the built plugin into the temp vault and marks it as a community plugin.
 *
 * Reads `manifest.json` from the newer of `dist/dev`/`dist/build`, rejects a
 * desktop-only plugin on a mobile transport, then hands the write itself to
 * {@link installPluginIntoVault} — which puts the build in
 * `<configDirectory>/plugins/<id>` and writes
 * `<configDirectory>/community-plugins.json`, honouring a `configDirectory`
 * override so the plugin lands where the vault will actually look for it.
 *
 * @param params - The copy parameters.
 * @returns The plugin id read from the manifest.
 */
async function copyPluginIntoVault(params: CopyPluginIntoVaultParams): Promise<string> {
  const { configDirectory, label, projectRoot, shouldEnableOnLoad, temporaryVault, transport } = params;
  const distPath = await resolveDistPath(projectRoot);
  const manifestJson = JSON.parse(await readFile(join(distPath, 'manifest.json'), 'utf-8')) as PluginManifest;
  const pluginId = manifestJson.id;

  // The same refusal {@link skipIfDesktopOnly} already made before the transport existed. Kept as the
  // backstop for any caller that reaches here another way, and throwing the same type so both paths read
  // identically in the log.
  if (transport.isMobile && manifestJson.isDesktopOnly) {
    throw new DesktopOnlyPluginSkipError(pluginId);
  }

  const mainJs = join(distPath, MAIN_JS);
  const buildStat = await stat(mainJs);
  // "If outdated, rebuild." used to end this line. It was the only thing said about staleness, it was buried
  // among twenty other setup lines, and nothing compared the timestamp against anything — so a run against a
  // five-hour-old build read as a defect in the code under test, and a run that PASSED against one said
  // nothing at all. `assertBuildIsFresh` has already reached a verdict by here; this line only says what was
  // installed.
  log(`[integration-setup:${label}] Using ${distPath} (${buildStat.mtime.toISOString()}).`);

  await installPluginIntoVault({ configDirectory, distPath, pluginId, shouldEnableOnLoad, vaultPath: temporaryVault.path });
  const enableClause = shouldEnableOnLoad
    ? 'and enabled it there, so it loads with the vault'
    : 'not enabled there: it is enabled once the layout is ready (pluginEnableTiming: after-layout-ready)';
  log(`[integration-setup:${label}] Installed "${pluginId}" into ${configDirectory ?? DEFAULT_CONFIG_DIRECTORY}/plugins (${enableClause}).`);

  return pluginId;
}

/**
 * Enables extra community plugins (beyond the plugin-under-test) in the registered vault, each through the
 * same {@link enablePluginInVault} path. Each plugin's built files must already be present in the vault (seed
 * them via {@link CoreSetupOptions.populate}). A no-op when the list is empty.
 *
 * @param params - The enable parameters.
 */
async function enableExtraCommunityPlugins(params: EnableExtraCommunityPluginsParams): Promise<void> {
  const { label, pluginIds, temporaryVault, transport, transportOptions } = params;
  for (const pluginId of pluginIds) {
    log(`[integration-setup:${label}] Enabling extra community plugin "${pluginId}"...`);
    await enablePluginInVault({ label, pluginId, temporaryVault, transport, transportOptions });
  }
}

/**
 * Enables the plugin in the registered vault and verifies it loaded.
 *
 * Obsidian's `enablePlugin()` wraps `loadPlugin()` in a try-catch that swallows
 * errors and returns false, so {@link enablePluginWithErrorCapture} monkey-patches
 * `loadPlugin()` to capture the error before it's swallowed.
 *
 * @param params - The enable parameters.
 */
async function enablePluginInVault(params: EnablePluginInVaultParams): Promise<void> {
  const { label, pluginId, temporaryVault, transport, transportOptions } = params;
  log(`[integration-setup:${label}] Enabling plugin "${pluginId}"...`);

  /*
   * Open a native console-capture window (Layer 2, Android only) around the
   * enable so that if Obsidian swallows the load error before the monkey-patch
   * and the renderer console (Layer 1) came up empty, we can still recover the
   * real cause from `adb logcat`. No-op (undefined) on transports that don't
   * implement it (e.g. desktop).
   */
  const captureHandle = await transport.beginConsoleCapture?.() ?? null;

  /*
   * On a freshly cold-booted emulator the plugin subsystem can still be settling
   * when we enable the plugin, so a single-shot enable races the load and loses
   * (the plugin lands in the enabled set but never loads). Retry the enable +
   * load-verification a few times with exponential backoff, which recovers the
   * transient race. A captured load error (`realError`) is a deterministic bug —
   * retrying cannot fix it, so we fail fast. Non-Android transports resolve to
   * the same defaults but never enter the retry path: their load either succeeds
   * on the first attempt or throws a captured error.
   */
  const maxAttempts = 1 + resolvePluginEnableRetryCount(transportOptions);
  const baseDelayInMilliseconds = resolvePluginEnableRetryDelayInMilliseconds(transportOptions);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let result: EnablePluginResult;
    try {
      result = await evalInObsidian({
        callback: enablePluginWithErrorCapture,
        input: { pluginId },
        shouldSkipPreflightChecks: true,
        transport,
        vaultPath: temporaryVault.path
      });
    } catch (error) {
      /*
       * The eval itself threw (e.g. the WebView context was lost mid-execution on
       * a churning guest) — a transport-level transient. Retry if attempts remain.
       */
      if (attempt < maxAttempts) {
        const delayInMilliseconds = computeBackoffDelayInMilliseconds(baseDelayInMilliseconds, attempt - 1);
        log(
          `[integration-setup:${label}] Enable attempt ${String(attempt)}/${String(maxAttempts)} threw `
            + `(${errorToString(error)}); retrying in ${String(delayInMilliseconds)}ms...`
        );
        await sleep(delayInMilliseconds);
        continue;
      }
      throw error;
    }

    /*
     * `errorMessage` is the real throw seen by the monkey-patch;
     * `rendererConsoleErrors` (Layer 1) is the real cause console-logged in the renderer.
     */
    const realError = result.errorMessage ?? result.rendererConsoleErrors;

    if (result.isLoaded && !realError) {
      const attemptSuffix = attempt > 1 ? ` (attempt ${String(attempt)}/${String(maxAttempts)})` : '';
      log(`[integration-setup:${label}] Plugin "${pluginId}" enabled successfully${attemptSuffix}.`);
      return;
    }

    // A captured load error is deterministic — fail fast rather than retry.
    if (!shouldRetryPluginEnable(result)) {
      throw new Error(`Plugin "${pluginId}" failed to load: ${realError ?? getGenericPluginLoadFailureMessage(pluginId)}`);
    }

    // Transient cold-boot race (enabled but not loaded, no cause captured): retry.
    if (attempt >= maxAttempts) {
      continue;
    }

    const delayInMilliseconds = computeBackoffDelayInMilliseconds(baseDelayInMilliseconds, attempt - 1);
    log(
      `[integration-setup:${label}] Plugin "${pluginId}" enabled but not loaded `
        + `(attempt ${String(attempt)}/${String(maxAttempts)}); retrying in ${String(delayInMilliseconds)}ms...`
    );
    await sleep(delayInMilliseconds);
  }

  /*
   * Exhausted every attempt on the transient signature: compose the most
   * specific detail available (`adb logcat` tail on Android, else the generic
   * message) — unchanged from the pre-retry single-shot failure.
   */
  const logcatTail = await transport.readConsoleCaptureSince?.(captureHandle);
  const detail = logcatTail ?? getGenericPluginLoadFailureMessage(pluginId);
  throw new Error(`Plugin "${pluginId}" failed to load: ${detail}`);
}

/**
 * Finds the project root by walking up from `process.cwd()` looking for `package.json`.
 *
 * @returns The absolute path to the project root.
 */
function findProjectRoot(): string {
  let directory = process.cwd();

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Loop terminates at filesystem root.
  while (true) {
    if (existsSync(join(directory, 'package.json'))) {
      return directory;
    }
    const parent = join(directory, '..');
    if (parent === directory) {
      throw new Error('Could not find project root (no package.json found).');
    }
    directory = parent;
  }
}

/**
 * Resolves the cross-process lock scope for a transport, or `undefined` when no
 * lock is needed.
 *
 * Desktop runs use harness-owned, isolated instances (their own user-data dir
 * and CDP port), so they no longer contend and need no lock. Only the Android
 * transport, which shares the single emulator and Appium server, must serialize.
 *
 * Obsidian's CLI pipe is machine-global per user and therefore outside that
 * isolation, which reads like a reason to give desktop a scope too. Measured, it
 * is the opposite: the pipe is already held by the developer's own Obsidian, so
 * no run can win it and a lone run loses it exactly as a parallel one does — and
 * nothing the harness uses is behind it. See AGENTS.md L59.
 *
 * @param transportOptions - The resolved transport options.
 * @returns The lock scope string, or `null` if no lock is needed.
 */
function getLockScope(transportOptions: ObsidianTransportOptions | undefined): null | string {
  return transportOptions?.type === 'obsidian-android-appium' ? ANDROID_SETUP_LOCK_SCOPE : null;
}

/**
 * Says which enable timing actually happened for the plugin under test: whether it was already loaded
 * when the vault became ready (it loaded during startup) or is loaded only now, after the layout, by
 * {@link enablePluginInVault}. The install line states the intent; this line states the outcome, so a
 * suite that means to test a startup load can see that it got one.
 *
 * @param params - The plugin, the vault and the intended timing.
 */
async function logPluginStartupLoad(params: LogPluginStartupLoadParams): Promise<void> {
  const { label, pluginId, shouldEnableOnLoad, temporaryVault, transport } = params;
  let isLoaded: boolean;
  try {
    isLoaded = await evalInObsidian({
      callback({ app, pluginId: id }: CommonArguments & PluginStartupLoadInput): boolean {
        // Registered is not loaded: the instance is in plugins before its onload settles.
        return Object.hasOwn(app.plugins.plugins, id) && app.plugins.loadingPluginId !== id;
      },
      input: { pluginId },
      shouldSkipPreflightChecks: true,
      transport,
      vaultPath: temporaryVault.path
    });
  } catch (error: unknown) {
    log(`[integration-setup:${label}] Could not check whether "${pluginId}" loaded at startup (non-fatal): ${errorToString(error)}`);
    return;
  }

  if (isLoaded) {
    log(`[integration-setup:${label}] Plugin "${pluginId}" loaded during startup, before the layout was ready.`);
  } else if (shouldEnableOnLoad) {
    log(
      `[integration-setup:${label}] WARNING: Plugin "${pluginId}" was enabled to load with the vault but did not load at startup; `
        + 'it is enabled now, after the layout, so this run does not test its startup load.'
    );
  } else {
    log(`[integration-setup:${label}] Plugin "${pluginId}" was not loaded at startup, as pluginEnableTiming: after-layout-ready asks; enabling it now.`);
  }
}

/**
 * Resolves whether the run collects plugin coverage. When it does, clears an earlier run's takes and pins the
 * resolved directory into the transport options, so the setup's transport and every worker's write to the same
 * folder whatever their working directory and environment.
 *
 * @param params - The log label, the project root and the transport options.
 * @returns The coverage directory (or `null` while the coverage is off) and the transport options to use.
 */
async function preparePluginCoverage(params: PreparePluginCoverageParams): Promise<PreparedPluginCoverage> {
  const { label, projectRoot, transportOptions } = params;
  const settings = resolvePluginCoverageSettings({ environment: process.env, options: transportOptions, projectRoot });
  if (!settings.isEnabled) {
    return { outputDirectory: null, transportOptions };
  }
  if (transportOptions.type === 'obsidian-android-appium') {
    log(`[integration-setup:${label}] Plugin coverage is desktop only: an Android run collects none.`);
    return { outputDirectory: null, transportOptions };
  }
  await clearPluginCoverageTakes(settings.outputDirectory);
  log(`[integration-setup:${label}] Collecting plugin coverage into ${settings.outputDirectory}.`);
  return {
    outputDirectory: settings.outputDirectory,
    transportOptions: { ...transportOptions, pluginCoverageDirectory: settings.outputDirectory, shouldCollectPluginCoverage: true }
  };
}

/**
 * Remembers what a setup that collects plugin coverage needs at teardown to report it.
 *
 * @param params - The coverage directory (`null` while the coverage is off), the project, the setup and whether it installed the plugin.
 */
async function recordPluginCoveragePlan(params: RecordPluginCoveragePlanParams): Promise<void> {
  const { outputDirectory, projectRoot, result, shouldInstallPlugin } = params;
  if (outputDirectory === null) {
    return;
  }
  pluginCoveragePlans.set(result, {
    outputDirectory,
    pluginDirectory: shouldInstallPlugin ? await resolveDistPath(projectRoot) : null,
    projectRoot
  });
}

/**
 * Registers cleanup handlers for orphaned setups that were never explicitly
 * torn down.
 *
 * Two handlers cover different exit scenarios:
 *
 * - `beforeExit` — fires when the event loop drains naturally. Allows full
 *   async teardown (unregister vaults, dispose transports). Does NOT fire
 *   when `process.exit()` is called directly.
 *
 * - `unhandledRejection` — catches async errors that bypass `coreSetup`'s
 *   catch block. Performs full async teardown while we still can.
 *
 * - `exit` — fires on every exit, including `process.exit()`. Only synchronous
 *   work is possible, so this handler does best-effort cleanup: kills child
 *   processes via `disposeSync()` and removes temp vault directories with
 *   `rmSync`. Unregistering vaults (which requires IPC with Obsidian) is
 *   skipped — a stale vault entry is an acceptable trade-off vs. leaked
 *   processes and temp directories.
 */
function registerProcessCleanupHandler(): void {
  if (isCleanupHandlerRegistered) {
    return;
  }
  isCleanupHandlerRegistered = true;

  process.on('beforeExit', () => {
    if (activeSetups.size === 0) {
      return;
    }

    log(`[integration-teardown] Process exiting with ${String(activeSetups.size)} setup(s) not torn down. Cleaning up...`);

    for (const result of activeSetups) {
      coreTeardown(result).catch((error: unknown) => {
        log(`[integration-teardown:${result.transportLabel}] Process cleanup error (non-fatal): ${errorToString(error)}`);
      });
    }
  });

  process.on('unhandledRejection', () => {
    if (activeSetups.size === 0) {
      return;
    }

    log(`[integration-teardown] Unhandled rejection detected. Tearing down ${String(activeSetups.size)} active setup(s)...`);
    for (const result of activeSetups) {
      coreTeardown(result).catch((error: unknown) => {
        log(`[integration-teardown:${result.transportLabel}] Rejection cleanup error (non-fatal): ${errorToString(error)}`);
      });
    }
  });

  process.on('exit', () => {
    if (activeSetups.size === 0) {
      return;
    }

    log(`[integration-teardown] Sync cleanup: ${String(activeSetups.size)} orphaned setup(s).`);
    for (const result of activeSetups) {
      try {
        result.transport.disposeSync?.();
      } catch (error: unknown) {
        log(`[integration-teardown:${result.transportLabel}] Sync transport cleanup error (non-fatal): ${errorToString(error)}`);
      }
      try {
        rmSync(result.temporaryVault.path, { force: true, recursive: true });
      } catch (error: unknown) {
        log(`[integration-teardown:${result.transportLabel}] Sync vault cleanup error (non-fatal): ${errorToString(error)}`);
      }
      releaseSetupLock(result);
    }
    activeSetups.clear();
  });
}

/**
 * Releases and forgets the setup lock associated with a result, if any.
 *
 * @param result - The setup result whose lock should be released.
 */
function releaseSetupLock(result: CoreSetupResult): void {
  const lock = setupLocks.get(result);
  if (!lock) {
    return;
  }

  lock.release();
  setupLocks.delete(result);
}

/**
 * Resolves the dist path to use for integration tests.
 *
 * Picks whichever of `dist/dev` and `dist/build` has a newer `main.js`.
 * If only one exists, that one is used. Throws if neither exists.
 *
 * @param projectRoot - The absolute path to the project root.
 * @returns The absolute path to the chosen dist folder.
 */
async function resolveDistPath(projectRoot: string): Promise<string> {
  const devPath = join(projectRoot, DIST_DEV);
  const buildPath = join(projectRoot, DIST_BUILD);
  const devMainJs = join(devPath, MAIN_JS);
  const buildMainJs = join(buildPath, MAIN_JS);
  const devStat = existsSync(devMainJs) ? await stat(devMainJs) : null;
  const buildStat = existsSync(buildMainJs) ? await stat(buildMainJs) : null;

  if (devStat && buildStat) {
    return devStat.mtime > buildStat.mtime ? devPath : buildPath;
  }

  if (devStat) {
    return devPath;
  }

  if (buildStat) {
    return buildPath;
  }

  throw new Error('No build found. Run `npm run build` or `npm run dev` first.');
}

/**
 * Refuses a mobile run for a desktop-only plugin, before anything costly has happened.
 *
 * A no-op unless a plugin is being installed onto a mobile transport. Otherwise reads `manifest.json`
 * out of the newer dist folder — no device, no lock, no sweep. When there is no readable build the check
 * simply does not fire: a missing or malformed build is a different problem, and {@link resolveDistPath}
 * downstream already reports it in its own words.
 *
 * @param params - The transport label, project root, transport options and whether a plugin is installed.
 * @throws {DesktopOnlyPluginSkipError} When the manifest says `isDesktopOnly: true`.
 */
async function skipIfDesktopOnly(params: SkipIfDesktopOnlyParams): Promise<void> {
  const { label, projectRoot, shouldInstallPlugin, transportOptions } = params;

  if (!shouldInstallPlugin || !checkIsMobileTransport(transportOptions)) {
    return;
  }

  let manifestJson: PluginManifest;
  try {
    const distPath = await resolveDistPath(projectRoot);
    manifestJson = JSON.parse(await readFile(join(distPath, 'manifest.json'), 'utf-8')) as PluginManifest;
  } catch {
    return;
  }

  if (!manifestJson.isDesktopOnly) {
    return;
  }

  log(
    `[integration-setup:${label}] SKIPPED: "${manifestJson.id}" is desktop-only (isDesktopOnly: true), `
      + 'so it has no mobile integration tests to run. No emulator was booted and no Appium server was started.'
  );
  throw new DesktopOnlyPluginSkipError(manifestJson.id);
}

/**
 * Removes the host-side temp directories earlier runs leaked.
 *
 * Runs at both ends of a run: at setup it happens **before** the transport is
 * created, so it does not depend on a healthy Obsidian/WebView — which is
 * exactly what a failed run no longer has, and why a failed run cannot clean up
 * after itself. Age-gated (see `leftoverMaxAgeInMilliseconds`) because desktop
 * runs are not serialized and every project on the machine shares one temp
 * directory. Best-effort: a sweep never fails the run it is cleaning up for.
 *
 * @param params - The sweep parameters.
 */
async function sweepLeftovers(params: SweepLeftoversParams): Promise<void> {
  const { label, phase, transportOptions } = params;
  if (!willSweepLeftovers(transportOptions)) {
    return;
  }

  try {
    const result = await sweepHostLeftovers({
      excludedNames: params.excludedNames,
      maxAgeInMilliseconds: resolveLeftoverMaxAgeInMilliseconds(transportOptions)
    });
    if (result.removedCount > 0 || result.failedCount > 0) {
      log(
        `[integration-${phase}:${label}] Swept ${String(result.removedCount)} leftover temp director(ies) `
          + `from earlier runs (${String(result.failedCount)} still in use).`
      );
    }
  } catch (error: unknown) {
    log(`[integration-${phase}:${label}] Leftover sweep error (non-fatal): ${errorToString(error)}`);
  }
}

/**
 * Performs the async teardown work (vault disposal + transport disposal).
 *
 * @param result - The setup result to tear down.
 */
async function teardownAsync(result: CoreSetupResult): Promise<void> {
  const coveragePlan = pluginCoveragePlans.get(result);
  if (coveragePlan) {
    try {
      await result.transport.takePluginCoverage?.(result.temporaryVault.path);
    } catch (error: unknown) {
      log(`[integration-teardown:${result.transportLabel}] Plugin coverage take failed (non-fatal; the counts since the last take are lost): ${errorToString(error)}`);
    }
  }

  try {
    await result.temporaryVault.dispose(result.transport);
  } catch (error: unknown) {
    log(`[integration-teardown:${result.transportLabel}] Vault cleanup error (non-fatal): ${errorToString(error)}`);
  }

  try {
    await result.transport.dispose?.();
  } catch (error: unknown) {
    log(`[integration-teardown:${result.transportLabel}] Transport cleanup error (non-fatal): ${errorToString(error)}`);
  }

  if (coveragePlan) {
    await writePluginCoverageReport({ label: result.transportLabel, plan: coveragePlan });
  }
}

/**
 * Writes the plugin coverage report of the run, once every take is on disk. A report that cannot be written is
 * logged and leaves the takes in place for {@link generatePluginCoverageReport} by hand; it never fails the run.
 *
 * @param params - The log label and the run's coverage plan.
 */
async function writePluginCoverageReport(params: WritePluginCoverageReportParams): Promise<void> {
  const { label, plan } = params;
  if (plan.pluginDirectory === null) {
    log(`[integration-teardown:${label}] Plugin coverage takes are in ${plan.outputDirectory}; no plugin was installed, so call generatePluginCoverageReport with the plugin folders to report them.`);
    return;
  }
  try {
    const summary = await generatePluginCoverageReport({
      outputDirectory: plan.outputDirectory,
      pluginDirectories: [plan.pluginDirectory],
      projectRoot: plan.projectRoot
    });
    log(
      `[integration-teardown:${label}] Plugin coverage report written to ${plan.outputDirectory}: `
        + `statements ${String(summary.statements.pct)}%, branches ${String(summary.branches.pct)}%, `
        + `functions ${String(summary.functions.pct)}%, lines ${String(summary.lines.pct)}%.`
    );
  } catch (error: unknown) {
    log(`[integration-teardown:${label}] Plugin coverage report failed (non-fatal; the takes stay in ${plan.outputDirectory}): ${errorToString(error)}`);
  }
}
