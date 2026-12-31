/**
 * @file
 *
 * Manages temporary vault lifecycle for integration tests.
 */

import {
  mkdirSync,
  mkdtempSync,
  writeFileSync
} from 'node:fs';
import {
  readdir,
  readFile,
  rm
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  dirname,
  join,
  relative,
  sep
} from 'node:path';

import type { ObsidianTransport } from '../transport/transport.ts';

import { log } from '../log.ts';
import { TEMP_VAULT_DIR_PREFIX } from '../setup/leftover-cleanup.ts';
import { getTransportOptions } from '../transport/context-provider.ts';
import {
  getCachedTransport,
  getOrCreateTransport
} from '../transport/transport-factory.ts';
import {
  forgetRegisteredVault,
  recordRegisteredVault
} from './registered-vaults.ts';
import {
  registerVault,
  unregisterVault
} from './vault-registry.ts';

/**
 * Content value for a single entry in a {@link PopulateFilesParams} map.
 *
 * - `string` — text file (written as UTF-8).
 * - `Uint8Array` — binary file (written as raw bytes; `Buffer` is accepted
 *   because `Buffer extends Uint8Array`).
 * - `undefined` — empty folder (the key **must** end with `/`).
 */
export type PopulateFileContent = string | Uint8Array | undefined;

/**
 * A map of vault-relative paths to their content, used by
 * {@link TemporaryVault.populate}.
 *
 * Paths ending with `/` denote folders and **must** have an `undefined` value.
 * All other paths are written as files.
 */
export type PopulateFilesParams = Record<string, PopulateFileContent>;

/**
 * Options for the {@link TemporaryVault} constructor.
 */
export interface TemporaryVaultConstructorOptions {
  /**
   * Whether {@link TemporaryVault.dispose} removes the vault **directory**.
   *
   * When omitted, defaults to whether this instance created that directory — `true` for a temp
   * directory the constructor made (no `path` argument), `false` for a directory handed to it as an
   * explicit `path`. A handle over somebody else's directory unregisters the vault but leaves the
   * files alone, so wrapping a directory cannot destroy it. Set explicitly to override.
   */
  readonly shouldRemoveDirectoryOnDispose?: boolean;
}

const RM_RETRY_DELAY_IN_MILLISECONDS = 500;
const RM_RETRY_TIMEOUT_IN_MILLISECONDS = 10_000;

/**
 * A temporary Obsidian vault for integration tests.
 *
 * Creates a temp directory and registers it in the running Obsidian instance
 * so that the Obsidian CLI can target it via `cwd`.
 *
 * A handle **owns** the directory only when it created it. {@link TemporaryVault.dispose} deletes an
 * owned directory and leaves a borrowed one in place — see
 * {@link TemporaryVaultConstructorOptions.shouldRemoveDirectoryOnDispose}, which overrides that default.
 */
export class TemporaryVault {
  /**
   * The absolute path to the temporary vault.
   */
  public readonly path: string;

  /**
   * The transport {@link TemporaryVault.register} resolved, which is the one {@link TemporaryVault.dispose}
   * unregisters through when it is handed none.
   */
  #registrationTransport: ObsidianTransport | undefined;

  /**
   * Whether {@link TemporaryVault.dispose} removes {@link TemporaryVault.path} from disk.
   */
  readonly #shouldRemoveDirectoryOnDispose: boolean;

  /**
   * Creates a new temp vault.
   *
   * @param path - An explicit vault path. If omitted, a temp directory is created.
   * @param options - Vault options.
   */
  // eslint-disable-next-line unicorn/prefer-options-parameter -- Permanent: the public constructor signature, which consumers call as `new TemporaryVault(path)`; an options object would be a breaking change for every one of them.
  public constructor(path?: string, options?: TemporaryVaultConstructorOptions) {
    this.path = path ?? mkdtempSync(join(tmpdir(), TEMP_VAULT_DIR_PREFIX));
    this.#shouldRemoveDirectoryOnDispose = options?.shouldRemoveDirectoryOnDispose ?? path === undefined;
  }

  /**
   * Unregisters the vault from Obsidian and, when this handle owns the directory, deletes it.
   *
   * The directory is removed only when this instance created it, or when
   * {@link TemporaryVaultConstructorOptions.shouldRemoveDirectoryOnDispose} said so explicitly. That is what
   * makes a handle over a directory somebody else owns — the run's shared setup vault, say, which
   * `getTemporaryVault()` wraps — safe to dispose from a consumer's `afterAll`.
   *
   * It never CREATES a transport to unregister through. A vault can only be registered in a transport
   * that exists, so with no explicit one it uses the transport {@link TemporaryVault.register} resolved,
   * else the worker's cached one, and skips the unregister when there is neither. Resolving the ambient
   * transport here used to provision a whole new one for a vault whose registration had failed: on
   * Android an Appium start and an emulator boot inside `afterAll`, which ran out the hook's timeout
   * and left the emulator it was booting for the next suite to collide with.
   *
   * @param transportOverride - An explicit transport to use when unregistering.
   *   When omitted, the transport `register` used, else the worker's cached one, else none.
   */
  public async dispose(transportOverride?: ObsidianTransport): Promise<void> {
    forgetRegisteredVault(this.path);
    try {
      const transport = transportOverride ?? this.#registrationTransport ?? getCachedTransport();
      if (transport) {
        await unregisterVault(this.path, transport);
      } else {
        log(`[temporary-vault] No transport was ever created for this vault, so there is nothing to unregister it from: ${this.path}`);
      }
    } finally {
      if (this.#shouldRemoveDirectoryOnDispose) {
        await retryRm(this.path);
      } else {
        log(`[temporary-vault] Kept the vault directory, which this handle does not own: ${this.path}`);
      }
    }
  }

  /**
   * Writes files and folders into the vault directory **on the host**.
   * Parent directories are created automatically.
   *
   * - `string` values are written as UTF-8 text files.
   * - `Uint8Array` values (including `Buffer`) are written as binary files.
   * - Paths ending with `/` are treated as empty folders (value must be `undefined`).
   *
   * The write is always host-local — {@link TemporaryVault.path} is a host path, and on a mobile
   * transport the vault the app opens lives on the device instead. {@link TemporaryVault.register}
   * carries the directory across before it registers, so populate-then-register is all a caller
   * needs; {@link TemporaryVault.syncToDevice} is the seam that does the carrying.
   *
   * @param files - Map of file/folder paths to content.
   */
  // eslint-disable-next-line typescript-dev-toolkit/params-options-name-match -- Permanent: `PopulateFilesParams` is one bag shared by this method and the config-directory remap in `global-setup-core.ts`, so no per-owner name can satisfy both.
  public populate(files: PopulateFilesParams): void {
    for (const [filePath, content] of Object.entries(files)) {
      const fullPath = join(this.path, filePath);
      if (filePath.endsWith('/')) {
        if (content !== undefined) {
          throw new Error(`Folder path "${filePath}" must have undefined content`);
        }
        mkdirSync(fullPath, { recursive: true });
      } else {
        if (content === undefined) {
          throw new Error(`File path "${filePath}" must have defined content; use a trailing "/" for folders`);
        }
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, content);
      }
    }
  }

  /**
   * Registers this vault in the running Obsidian instance so the CLI can target it.
   *
   * Pushes the vault directory to the target device first, via
   * the transport's `pushFiles()` — a no-op on a transport whose app already reads the host
   * filesystem. That ordering used to be the caller's to remember, and a caller who forgot got a
   * silently **empty** vault rather than an error: every pre-registration
   * {@link TemporaryVault.populate} write stayed on the host while the app opened the device's copy.
   * Folding it in here makes populate-then-register correct on every transport.
   *
   * The transport is resolved once and handed to both steps, so a push and the registration that
   * follows it can never land on two different transports.
   *
   * @param transportOverride - An explicit transport to use. When omitted,
   *   falls back to the transport configured via the context provider.
   */
  public async register(transportOverride?: ObsidianTransport): Promise<void> {
    const transport = transportOverride ?? await getOrCreateTransport(getTransportOptions());
    // Before the push: a push that fails part-way still leaves files on the device for `dispose` to remove.
    this.#registrationTransport = transport;
    // Not `syncToDevice`: opening the vault lists every file, so there is nothing to index before it.
    await this.pushToDevice(transport);
    await registerVault(this.path, transport);
    recordRegisteredVault({ path: this.path, transport });
  }

  /**
   * Async disposable support for `await using`.
   *
   * @returns A promise that resolves when the vault is disposed.
   */
  public async [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }

  /* v8 ignore start -- Integration-time code that requires a running transport. */

  /**
   * Pushes all files from the local staging directory to the target device
   * via the active transport's `pushFiles()`.
   *
   * On desktop transports this is a no-op (files are already local).
   * On mobile transports (Appium) this pushes files to the device. When Obsidian has the vault open, the
   * pushed files and folders are in `app.vault` once this resolves, except hidden ones, which Obsidian leaves out. It
   * throws naming a file Obsidian does not take.
   *
   * {@link TemporaryVault.register} makes the same push itself, so a populate-then-register sequence needs
   * nothing extra. Call it directly only to carry across files written **after** registration: the
   * host directory is not mirrored, so a later write into {@link TemporaryVault.path} stays on the
   * host until this runs again.
   *
   * @param transportOverride - An explicit transport to use. When omitted,
   *   falls back to the transport configured via the context provider.
   */
  public async syncToDevice(transportOverride?: ObsidianTransport): Promise<void> {
    const transport = transportOverride ?? await getOrCreateTransport(getTransportOptions());
    const pushedPaths = await this.pushToDevice(transport);
    if (pushedPaths.length > 0) {
      await transport.indexPushedFiles?.(this.path, pushedPaths);
    }
  }

  /**
   * Recursively lists the folders with nothing in them. Any other folder is known through its files.
   *
   * @param directory - The directory to look in.
   * @returns The relative folder paths.
   */
  private async collectEmptyFolders(directory: string): Promise<string[]> {
    const result: string[] = [];
    const entries = await readdir(directory, { withFileTypes: true });
    if (entries.length === 0 && directory !== this.path) {
      result.push(relative(this.path, directory));
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        result.push(...(await this.collectEmptyFolders(join(directory, entry.name))));
      }
    }

    return result;
  }

  /**
   * Recursively reads all files from a directory into a flat map.
   *
   * @param directory - The directory to read.
   * @returns A map of relative file paths to content buffers.
   */
  private async collectFiles(directory: string): Promise<Record<string, Uint8Array>> {
    const result: Record<string, Uint8Array> = {};
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(directory, entry.name);
      const relativePath = relative(this.path, fullPath);

      if (entry.isDirectory()) {
        Object.assign(result, await this.collectFiles(fullPath));
      } else {
        result[relativePath] = await readFile(fullPath);
      }
    }

    return result;
  }

  /**
   * Pushes the vault directory to the target device, on a transport that needs it.
   *
   * @param transport - The transport to push through.
   * @returns The vault-relative paths of the pushed files and empty folders, with `/` separators. Empty when nothing was pushed.
   */
  private async pushToDevice(transport: ObsidianTransport): Promise<string[]> {
    if (!transport.pushFiles) {
      return [];
    }

    const files = await this.collectFiles(this.path);
    await transport.pushFiles(this.path, files);
    return [...Object.keys(files), ...(await this.collectEmptyFolders(this.path))].map((relativePath) => relativePath.split(sep).join('/'));
  }
  /* v8 ignore stop */
}

/**
 * Retries `rm` until it succeeds or times out.
 * Obsidian may hold file locks briefly after a window is destroyed.
 *
 * @param path - The path to the directory to remove.
 * @returns A promise that resolves when the directory is removed.
 */
async function retryRm(path: string): Promise<void> {
  const deadline = Date.now() + RM_RETRY_TIMEOUT_IN_MILLISECONDS;
  while (Date.now() < deadline) {
    try {
      await rm(path, { force: true, recursive: true });
      return;
    } catch {
      await new Promise((resolve) => {
        setTimeout(resolve, RM_RETRY_DELAY_IN_MILLISECONDS);
      });
    }
  }
  // Final attempt — let it throw.
  await rm(path, { force: true, recursive: true });
}
