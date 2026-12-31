/**
 * @file
 *
 * Puts the files a vault push wrote into Obsidian's index while the vault is open on the Android device.
 *
 * The push writes over `adb`, behind Obsidian's back, so Obsidian learns of the files only from its file
 * watcher. The watcher can miss some: its adapter lists a folder once, when it first sees it, and a file
 * created after that listing is known only if the native watcher already covers the new folder. A missed file
 * stays out of `app.vault` for good, however long a test waits (measured 2026-12-31 on CI emulators: 6 of 444
 * pushes of a new nested folder left 2 or 3 files out after a minute, and one reconcile put each of them in).
 *
 * So nothing here waits for the watcher. It asks the adapter to look at each pushed file, which is what a watcher
 * event does: a new file is created in the vault with its parent folders, and a changed one is reported as
 * modified. A file Obsidian already has as it is on the device costs one `stat`.
 */

import type {
  CapacitorAdapter,
  TFile,
  Vault
} from 'obsidian';

/**
 * How many times a pushed file is offered to Obsidian before the push gives up on it.
 */
export const PUSHED_FILE_INDEX_ATTEMPT_COUNT = 3;

/**
 * How many files one eval is handed at most. {@link PUSHED_FILE_INDEX_BUDGET_IN_MILLISECONDS} is what keeps it short.
 */
export const PUSHED_FILE_INDEX_BATCH_SIZE = 200;

/**
 * How long one eval goes on taking files, far below the per-eval cap. The files it did not reach go to the next one.
 */
export const PUSHED_FILE_INDEX_BUDGET_IN_MILLISECONDS = 5000;

/**
 * How long the push waits before it offers a file to Obsidian again.
 */
export const PUSHED_FILE_INDEX_RETRY_DELAY_IN_MILLISECONDS = 500;

/**
 * Params for {@link buildPushedFilesNotIndexedMessage}.
 */
export interface BuildPushedFilesNotIndexedMessageParams {
  /**
   * How many times each file was offered to Obsidian.
   */
  readonly attemptCount: number;

  /**
   * The device-side vault directory.
   */
  readonly deviceVaultPath: string;

  /**
   * The vault-relative paths Obsidian still does not have.
   */
  readonly relativePaths: readonly string[];
}

/**
 * Params for {@link indexPushedFilesInVault}.
 */
export interface IndexPushedFilesInVaultParams {
  /**
   * How long to go on taking files. At least one is always taken.
   */
  readonly budgetInMilliseconds: number;

  /**
   * The device-side vault directory the files were pushed to.
   */
  readonly deviceVaultPath: string;

  /**
   * The vault-relative paths of the pushed files, with `/` separators.
   */
  readonly relativePaths: readonly string[];
}

/**
 * What {@link indexPushedFilesInVault} found.
 */
export interface IndexPushedFilesInVaultResult {
  /**
   * The files that are no longer on the device, which something in the app moved or deleted since the push.
   */
  readonly goneRelativePaths: string[];

  /**
   * Whether the app has the vault open. When `false`, nothing was looked at.
   */
  readonly isVaultOpen: boolean;

  /**
   * The files that are on the device and still not in the vault.
   */
  readonly notIndexedRelativePaths: string[];

  /**
   * The files not looked at yet, because the time was up.
   */
  readonly remainingRelativePaths: string[];
}

interface IndexPushedFilesApp {
  readonly vault?: Vault;
}

interface IndexPushedFilesHolder {
  readonly app?: IndexPushedFilesApp;
}

/**
 * Builds the error thrown when Obsidian does not take a pushed file into its vault.
 *
 * @param params - The params.
 * @returns The message.
 */
export function buildPushedFilesNotIndexedMessage(params: BuildPushedFilesNotIndexedMessageParams): string {
  return `Obsidian has the vault ${params.deviceVaultPath} open, and ${String(params.relativePaths.length)} pushed file(s) are on the device `
    + `but not in \`app.vault\` after ${String(params.attemptCount)} attempts: ${params.relativePaths.join(', ')}.`;
}

/**
 * Asks Obsidian to look at each pushed file, and reports the ones it still does not have.
 *
 * Runs in the renderer, so it is self-contained. It calls nothing that goes through the adapter's queue (`stat`,
 * `exists`): the watcher queues a reconcile for every file of the push, and waiting behind them could outlast the
 * per-eval cap.
 *
 * @param params - The params.
 * @returns What it found.
 */
export async function indexPushedFilesInVault(params: IndexPushedFilesInVaultParams): Promise<IndexPushedFilesInVaultResult> {
  const vault = (globalThis as IndexPushedFilesHolder).app?.vault;
  const adapter = vault?.adapter as CapacitorAdapter | undefined;
  const result: IndexPushedFilesInVaultResult = {
    goneRelativePaths: [],
    isVaultOpen: adapter?.basePath === params.deviceVaultPath,
    notIndexedRelativePaths: [],
    remainingRelativePaths: []
  };
  if (!vault || !adapter || !result.isVaultOpen) {
    return result;
  }

  const startedAt = Date.now();
  for (const [index, relativePath] of params.relativePaths.entries()) {
    if (index > 0 && Date.now() - startedAt >= params.budgetInMilliseconds) {
      result.remainingRelativePaths.push(...params.relativePaths.slice(index));
      break;
    }

    // The vault's own key for a path: Obsidian replaces these spaces and composes the characters.
    const vaultPath = relativePath.replaceAll(/[\u{A0}\u{202F}]/gu, ' ').normalize('NFC');
    // Most files of a push are unchanged, and a reconcile lists the whole parent folder, so those skip it.
    const known = vault.getAbstractFileByPath(vaultPath) as null | Partial<TFile>;
    if (known?.stat) {
      const deviceStat = await adapter.fs.stat(adapter.getFullRealPath(relativePath)).catch(() => null);
      if (deviceStat?.size === known.stat.size && Math.round(Number(deviceStat.mtime)) === known.stat.mtime) {
        continue;
      }
    }

    await adapter.reconcileFile(relativePath, vaultPath);
    if (vault.getAbstractFileByPath(vaultPath)) {
      continue;
    }

    // Case-sensitive: the device's storage is not, so a file the app renamed only in case would count as there.
    const isOnDevice = await adapter._exists(adapter.getFullRealPath(relativePath), true);
    (isOnDevice ? result.notIndexedRelativePaths : result.goneRelativePaths).push(relativePath);
  }

  return result;
}

/**
 * Picks the pushed files Obsidian keeps in its vault: it leaves out every file and folder whose name starts with a dot.
 *
 * @param relativePaths - The vault-relative paths, with `/` separators.
 * @returns The paths `app.vault` should have.
 */
export function selectIndexablePushedFiles(relativePaths: readonly string[]): string[] {
  return relativePaths.filter((relativePath) => relativePath.split('/').every((segment) => !segment.startsWith('.')));
}
