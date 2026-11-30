/**
 * @file
 *
 * Takes the plugin coverage of a window from Node, for a test that reloads the window itself: a reload discards
 * every count not yet taken, and the harness takes before its own reloads only.
 */

/* v8 ignore start -- Integration-time glue over a live Obsidian, covered by the plugin coverage integration test. */

import process from 'node:process';

import type { ObsidianTransport } from '../transport/transport.ts';

import {
  getTransportOptions,
  getVaultPath
} from '../transport/context-provider.ts';
import { getOrCreateTransport } from '../transport/transport-factory.ts';

/**
 * Options for {@link takePluginCoverage}.
 */
export interface TakePluginCoverageOptions {
  /**
   * The transport to take through.
   *
   * @default the worker's own transport
   */
  readonly transport?: ObsidianTransport;

  /**
   * The vault whose window to take from.
   *
   * @default the run's shared vault
   */
  readonly vaultPath?: string;
}

/**
 * Takes the V8 coverage of every community plugin script the window has run since the last take, and writes it to
 * the plugin coverage directory. Call it before a reload a test makes itself (`location.reload()`,
 * `app.commands.executeCommandById('app:reload')`); the harness takes before its own reloads, at the end of every
 * Vitest test file and at teardown.
 *
 * @param options - The transport and the vault.
 * @returns The path of the take file written, or `null` when the coverage is off, the transport cannot collect it
 * (Android), or no plugin script ran since the last take.
 */
export async function takePluginCoverage(options: TakePluginCoverageOptions = {}): Promise<null | string> {
  const vaultPath = options.vaultPath ?? getVaultPath() ?? process.cwd();
  const transport = options.transport ?? await getOrCreateTransport(getTransportOptions());
  return await transport.takePluginCoverage?.(vaultPath) ?? null;
}

/* v8 ignore stop */
