/**
 * @file
 *
 * Writes the vault-level Obsidian settings a **headless** run needs into a
 * harness-owned vault's `app.json`, before that vault is ever opened.
 *
 * The keys here are defaults rather than knobs: they are what a run with no
 * user in front of it wants, so no consumer has to know the
 * internal exists. None is expressible through the transport options, and
 * none is something a plugin under test should have to set for itself.
 *
 * - **`alwaysUpdateLinks: true`** — without it, any rename or move that affects
 *   links makes Obsidian's `FileManager.updateAllLinks` pop an interactive
 *   "Update links?" confirmation modal (it only skips the modal when this is
 *   on). Headless there is no user to answer it, so the Promise never resolves —
 *   the rename's internal `FileManager.updateQueue` task hangs forever, and
 *   because that queue is a singleton every subsequent `renameFile` in the
 *   shared instance hangs too (the long-observed "rename wall").
 * - **`settingsPopoutWindow: false`** — Obsidian ships this `true` (verified in
 *   the shipped bundles of both 1.13.7 and the 1.14.0 asar the harness
 *   provisions), and `app.setting.shouldUsePopout()` returns it directly. The
 *   popout branch is taken whenever `Platform.canPopoutWindow` — `isDesktopApp
 *   && isDesktop`, so every desktop run — and it puts the settings modal in a
 *   **second** Electron window, reassigning the `activeWindow` /
 *   `activeDocument` globals to it. A test that only asserts can still reach the
 *   rows through `settingTab.containerEl` (an object reference, wherever it
 *   lives), but a screenshot cannot: `captureObsidianScreenshot` photographs the
 *   main window, which holds none of the settings UI, and nothing throws to say
 *   so. Turning it off keeps the modal in the window the harness drives.
 * - **`mobileNativeInterface: false`** — Obsidian 1.16.0 added this setting and
 *   ships it `true`. On a phone it draws menus, the navigation bar, notices and
 *   search fields as native views outside the page, and moves each sidebar to a
 *   page of its own, so a suite that drives the page finds no `.menu` and no
 *   `.nav-file-title`. Versions before 1.16.0 never read the key. The Android
 *   transport's vault marker carries the same key (see
 *   {@link VAULT_MARKER_CONFIG}).
 * - **`trashOption: 'local'`** — Obsidian ships `'system'`, so
 *   `FileManager.trashFile` sends a test's file to the recycle bin of the machine.
 *   Every run fills the developer's bin, and where the bin does not work from the
 *   session, the call blocks the renderer for good. `'local'` moves the file to the
 *   vault's own `.trash`, which goes away with the vault. This key alone keeps a
 *   value the vault already has: any of them runs on a healthy machine, so
 *   one written on purpose is a choice.
 *
 * The write **merges** into any existing `app.json` — one carried in by
 * `populate`, or seeded by a demo vault — so unrelated config survives, and it
 * runs before the vault is synced to the device so the values reach mobile too.
 */

import {
  mkdir,
  readFile,
  writeFile
} from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_CONFIG_DIRECTORY } from '../desktop/config-directory.ts';
import { log } from '../log.ts';

const APP_JSON = 'app.json';
const APP_JSON_INDENT = 2;

/**
 * The `app.json` the Android transport writes as a vault marker, for a vault
 * that reached the device without one: a `TemporaryVault` a suite registers
 * itself, which {@link ensureHeadlessVaultConfig} never sees.
 */
export const VAULT_MARKER_CONFIG = { mobileNativeInterface: false } as const;

/**
 * Parameters for {@link ensureHeadlessVaultConfig}.
 */
export interface EnsureHeadlessVaultConfigParams {
  /**
   * The vault's config folder name, when it is overridden away from
   * {@link DEFAULT_CONFIG_DIRECTORY}. Writing into `.obsidian` while the vault
   * reads `.obsidian-desktop` drops the defaults silently, so the override has
   * to reach this far.
   *
   * @default `'.obsidian'`
   */
  readonly configDirectory?: string | undefined;

  /**
   * The transport label, for logging.
   */
  readonly label: string;

  /**
   * The absolute path of the harness-owned vault to configure.
   */
  readonly vaultPath: string;
}

/**
 * Merges the headless defaults into `app.json`, creating the config folder and
 * the file when they do not exist yet.
 *
 * Only ever call this on a vault the harness owns. A caller-supplied vault is a
 * real one the user keeps, and silently rewriting its settings is not the
 * harness's to do.
 *
 * @param params - The vault to configure, its config folder, and the log label.
 */
export async function ensureHeadlessVaultConfig(params: EnsureHeadlessVaultConfigParams): Promise<void> {
  const { configDirectory = DEFAULT_CONFIG_DIRECTORY, label, vaultPath } = params;

  const configDirectoryPath = join(vaultPath, configDirectory);
  const appJsonPath = join(configDirectoryPath, APP_JSON);

  let appConfig: Record<string, unknown> = {};
  try {
    appConfig = JSON.parse(await readFile(appJsonPath, 'utf-8')) as Record<string, unknown>;
  } catch {
    // No existing app.json (or unreadable) — start from an empty config.
  }

  appConfig['alwaysUpdateLinks'] = true;
  appConfig['mobileNativeInterface'] = VAULT_MARKER_CONFIG.mobileNativeInterface;
  appConfig['settingsPopoutWindow'] = false;
  appConfig['trashOption'] ??= 'local';

  await mkdir(configDirectoryPath, { recursive: true });
  await writeFile(appJsonPath, JSON.stringify(appConfig, null, APP_JSON_INDENT));
  log(
    `[integration-setup:${label}] Wrote headless defaults to ${configDirectory}/${APP_JSON}`
      + ' (alwaysUpdateLinks: rename support; mobileNativeInterface off: menus and sidebars stay in the page;'
      + ' settingsPopoutWindow off: settings stay in the driven window;'
      + ' trashOption local unless the vault sets it: a trashed file stays out of the system trash).'
  );
}
