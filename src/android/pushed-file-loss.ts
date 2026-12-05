/**
 * @file
 *
 * Finds the files a vault push left EMPTY on the Android device, so the push can write them again.
 *
 * The push unpacks the whole host vault with the device's `tar xzf`. While Obsidian has the vault open,
 * about one unpacked file in 270 ends up with 0 bytes (measured 2026-12-03 on `obsidian_test`: 11 of 3000
 * files over 30 rounds; 0 of 4000 with Obsidian not started). The loss stays: `stat` and `readBinary`
 * still read 0 bytes 1.5 s later. The write-loss guard (`android-write-loss-guard.ts`) cannot see it,
 * because it wraps only the app's own writes.
 *
 * Only an EMPTY device file whose host file is NOT empty counts as lost, the shape the write-loss guard
 * acts on too. A file whose size merely differs may be one Obsidian wrote after the unpack, and pushing
 * the host copy over it would undo that write. A device file with no host counterpart is Obsidian's own.
 */

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * How many times the push writes a lost file again before it gives up.
 */
export const PUSHED_FILE_PUSH_AGAIN_ATTEMPT_COUNT = 2;

/**
 * Params for {@link buildEmptyDeviceFileQuery}.
 */
export interface BuildEmptyDeviceFileQueryParams {
  /**
   * The device-side vault directory.
   */
  readonly deviceVaultPath: string;
}

/**
 * Params for {@link buildPushedFilesStillEmptyMessage}.
 */
export interface BuildPushedFilesStillEmptyMessageParams {
  /**
   * How many times each file was written again.
   */
  readonly attemptCount: number;

  /**
   * The device serial.
   */
  readonly deviceId: string;

  /**
   * The device-side vault directory.
   */
  readonly deviceVaultPath: string;

  /**
   * The vault-relative paths still empty.
   */
  readonly relativePaths: readonly string[];
}

/**
 * Params for {@link parseEmptyDeviceFiles}.
 */
export interface ParseEmptyDeviceFilesParams {
  /**
   * The device-side vault directory.
   */
  readonly deviceVaultPath: string;

  /**
   * The output of the query {@link buildEmptyDeviceFileQuery} built.
   */
  readonly output: string;
}

/**
 * Params for {@link selectLostPushedFiles}.
 */
export interface SelectLostPushedFilesParams {
  /**
   * The vault-relative paths that are empty on the device.
   */
  readonly emptyDeviceRelativePaths: readonly string[];

  /**
   * Returns the size of a host file in bytes, or `null` when it does not exist.
   */
  readonly getHostFileSize: (relativePath: string) => Promise<null | number>;
}

/**
 * Builds the `adb shell` arguments that list the empty regular files under the device vault.
 *
 * @param params - The params.
 * @returns The arguments after `adb -s <device> shell`.
 */
export function buildEmptyDeviceFileQuery(params: BuildEmptyDeviceFileQueryParams): string[] {
  return ['find', params.deviceVaultPath, '-type', 'f', '-size', '0'];
}

/**
 * Builds the error thrown when a lost file is still empty after every attempt.
 *
 * @param params - The params.
 * @returns The message.
 */
export function buildPushedFilesStillEmptyMessage(params: BuildPushedFilesStillEmptyMessageParams): string {
  return `The vault push left ${String(params.relativePaths.length)} file(s) empty on device ${params.deviceId} under `
    + `${params.deviceVaultPath}, and they were still empty after ${String(params.attemptCount)} more push(es) each: `
    + `${params.relativePaths.join(', ')}. The host copies are not empty, so a test reading these files would read nothing.`;
}

/**
 * Builds the device path of a vault-relative path.
 *
 * @param deviceVaultPath - The device-side vault directory.
 * @param relativePath - The vault-relative path, with `/` separators.
 * @returns The device path.
 */
export function getDeviceFilePath(deviceVaultPath: string, relativePath: string): string {
  return `${trimTrailingSlash(deviceVaultPath)}/${relativePath}`;
}

/**
 * Returns the size of a host vault file, or `null` when there is no such file.
 *
 * @param vaultPath - The host vault directory.
 * @param relativePath - The vault-relative path, with `/` separators.
 * @returns The size in bytes, or `null`.
 */
export async function getHostVaultFileSize(vaultPath: string, relativePath: string): Promise<null | number> {
  try {
    const stats = await stat(join(vaultPath, ...relativePath.split('/')));
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * Reads the vault-relative paths out of the empty-file query's output.
 *
 * `adb shell` can merge the device's stderr into stdout, so only lines naming a path under the vault count.
 *
 * @param params - The params.
 * @returns The vault-relative paths, in output order, without duplicates.
 */
export function parseEmptyDeviceFiles(params: ParseEmptyDeviceFilesParams): string[] {
  const prefix = `${trimTrailingSlash(params.deviceVaultPath)}/`;
  const relativePaths = new Set<string>();
  for (const rawLine of params.output.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith(prefix) && line.length > prefix.length) {
      relativePaths.add(line.slice(prefix.length));
    }
  }
  return [...relativePaths];
}

/**
 * Picks the device-empty files whose host copy is not empty: the files the push lost.
 *
 * @param params - The params.
 * @returns The vault-relative paths to push again.
 */
export async function selectLostPushedFiles(params: SelectLostPushedFilesParams): Promise<string[]> {
  const lost: string[] = [];
  for (const relativePath of params.emptyDeviceRelativePaths) {
    const size = await params.getHostFileSize(relativePath);
    if (size !== null && size > 0) {
      lost.push(relativePath);
    }
  }
  return lost;
}

function trimTrailingSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}
