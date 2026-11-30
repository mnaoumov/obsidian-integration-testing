/**
 * @file
 *
 * The pure half of the plugin coverage of an integration run: the settings, the raw file a take writes, the
 * source-map reference of a bundle and which mapped sources count as the project's own.
 *
 * Re-implemented from the idea of the E2E coverage of `obsidian-e2e-toolkit` (https://github.com/22-2/obsidian-e2e-toolkit,
 * commit 78218fcc695a8fc90e95b60ab8ba46ac118115bd, `src/internal/coverage/`), which carries this notice:
 *
 * MIT License
 *
 * Copyright (c) 2025 22-2
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of
 * the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
 * THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import path from 'node:path';

/**
 * The environment variable that turns the plugin coverage on (`1`, `true`) or off (`0`, `false`) for one run. It
 * takes precedence over {@link PluginCoverageTransportOptions.shouldCollectPluginCoverage}.
 */
export const PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME = 'OBSIDIAN_TEST_PLUGIN_COVERAGE';

/**
 * Where the coverage of an integration run goes, relative to the project root, unless the options say otherwise.
 */
export const DEFAULT_PLUGIN_COVERAGE_DIRECTORY = path.join('coverage', 'integration');

/**
 * The folder under the coverage directory that holds the raw takes, one JSON file each.
 */
export const RAW_PLUGIN_COVERAGE_DIRECTORY_NAME = 'raw';

/**
 * The version of the raw take file this harness writes and reads.
 */
export const RAW_PLUGIN_COVERAGE_VERSION = 1;

/**
 * The parameters of `Profiler.startPreciseCoverage`: call counts per block, which is what statement and branch
 * coverage need.
 */
export const PRECISE_COVERAGE_PARAMS: Readonly<Record<string, unknown>> = { callCount: true, detailed: true };

/**
 * The URL prefix Obsidian gives the script of a community plugin: `plugin:<id>`.
 */
const PLUGIN_SCRIPT_URL_PREFIX = 'plugin:';

// How many digits the sequence number of a take file name is padded to, so the names sort in take order.
const TAKE_SEQUENCE_DIGIT_COUNT = 6;

const SOURCE_MAPPING_URL_PATTERN = /^\/\/[#@] sourceMappingURL=(?<reference>[^\r\n]+)$/mu;
const INLINE_SOURCE_MAP_PATTERN = /^data:application\/json(?:;charset=[^;,]+)?;base64,(?<payload>.+)$/u;
const EXCLUDED_SOURCE_FOLDER_PATTERN = /(?:^|\/)(?:node_modules|tests?|__tests__|__mocks__)(?:\/|$)/u;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/u;

/**
 * Parameters for {@link buildRawPluginCoverageFileName}.
 */
export interface BuildRawPluginCoverageFileNameParams {
  readonly processId: number;
  readonly randomSuffix: string;
  readonly sequence: number;
}

/**
 * One V8 block range, as `Profiler.takePreciseCoverage` reports it.
 */
export interface CoverageRange {
  readonly count: number;
  readonly endOffset: number;
  readonly startOffset: number;
}

/**
 * A source map in a file, named relative to the bundle.
 */
export interface FileSourceMapReference {
  readonly kind: 'file';
  readonly reference: string;
}

/**
 * One function's ranges, as `Profiler.takePreciseCoverage` reports it.
 */
export interface FunctionCoverage {
  readonly functionName: string;
  readonly isBlockCoverage: boolean;
  readonly ranges: readonly CoverageRange[];
}

/**
 * A source map inlined in the bundle as a data URL.
 */
export interface InlineSourceMapReference {
  readonly kind: 'inline';
  readonly text: string;
}

/**
 * The settings {@link resolvePluginCoverageSettings} produces.
 */
export interface PluginCoverageSettings {
  /**
   * Whether the run collects plugin coverage.
   */
  readonly isEnabled: boolean;

  /**
   * The absolute coverage directory: takes go under its `raw/` folder, reports beside it.
   */
  readonly outputDirectory: string;
}

/**
 * The totals of a coverage report, per kind of counter.
 */
export interface PluginCoverageSummary {
  readonly branches: PluginCoverageTotals;
  readonly functions: PluginCoverageTotals;
  readonly lines: PluginCoverageTotals;
  readonly statements: PluginCoverageTotals;
}

/**
 * The totals of one kind of counter: how many there are, how many ran, how many were skipped, and the percentage.
 */
export interface PluginCoverageTotals {
  readonly covered: number;
  readonly pct: number | string;
  readonly skipped: number;
  readonly total: number;
}

/**
 * The transport options that turn the plugin coverage on. Desktop only: an Android run logs that it collects
 * nothing.
 */
export interface PluginCoverageTransportOptions {
  /**
   * Where the coverage goes. A relative path is resolved against the project root. Setting it does not turn the
   * coverage on; {@link shouldCollectPluginCoverage} or `OBSIDIAN_TEST_PLUGIN_COVERAGE=1` does.
   *
   * @default 'coverage/integration'
   */
  readonly pluginCoverageDirectory?: string;

  /**
   * Collects V8 coverage of every community plugin's `main.js` during the run, maps it through the plugin's source
   * map, and writes an Istanbul report (`coverage-final.json`, `lcov.info`, HTML and a text summary) at the end of
   * the run. The plugin must be built with a source map. `OBSIDIAN_TEST_PLUGIN_COVERAGE=1` or `0` does the same for
   * one run and takes precedence.
   *
   * @default false
   */
  readonly shouldCollectPluginCoverage?: boolean;
}

/**
 * One script a take recorded: a community plugin's `plugin:<id>` script, its full source (the wrapper Obsidian puts
 * around `main.js` included) and its V8 function coverage.
 */
export interface PluginScriptCoverage {
  readonly functions: readonly FunctionCoverage[];
  readonly source: string;
  readonly url: string;
}

/**
 * One script of a `Profiler.takePreciseCoverage` answer.
 */
export interface PreciseCoverageEntry {
  readonly functions: readonly FunctionCoverage[];
  readonly scriptId: string;
  readonly url: string;
}

/**
 * One take written to the coverage directory's `raw/` folder.
 */
export interface RawPluginCoverage {
  readonly scripts: readonly PluginScriptCoverage[];
  readonly version: typeof RAW_PLUGIN_COVERAGE_VERSION;
}

/**
 * Parameters for {@link resolvePluginCoverageSettings}.
 */
export interface ResolvePluginCoverageSettingsParams {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly options: null | PluginCoverageTransportOptions;
  readonly projectRoot: string;
}

/**
 * Where a bundle's source map lives.
 */
export type SourceMapReference = FileSourceMapReference | InlineSourceMapReference;

/**
 * Names one take's file. The process id and a sequence number keep the takes of one process in order; the random
 * suffix keeps two runs of the same process id apart.
 *
 * @param params - The process id, the take's sequence number in that process and a random suffix.
 * @returns The file name, `<pid>-<sequence>-<suffix>.json`.
 */
export function buildRawPluginCoverageFileName(params: BuildRawPluginCoverageFileNameParams): string {
  return `${String(params.processId)}-${String(params.sequence).padStart(TAKE_SEQUENCE_DIGIT_COUNT, '0')}-${params.randomSuffix}.json`;
}

/**
 * Whether a script URL is a community plugin's `main.js`, as Obsidian names it: `plugin:<id>`.
 *
 * @param url - The script URL V8 reports.
 * @returns `true` for a plugin script.
 */
export function checkIsPluginScriptUrl(url: string): boolean {
  return url.startsWith(PLUGIN_SCRIPT_URL_PREFIX) && url.length > PLUGIN_SCRIPT_URL_PREFIX.length;
}

/**
 * Whether a mapped source file is the project's own: inside the project root, and not a dependency, a test, a mock
 * or a declaration file.
 *
 * @param relativePath - The source's path relative to the project root, with either separator.
 * @returns `true` for the project's own source.
 */
export function checkIsProjectSource(relativePath: string): boolean {
  const posixPath = relativePath.replaceAll('\\', '/');
  return !(posixPath === '' || posixPath === '..' || posixPath.startsWith('../') || path.isAbsolute(relativePath)) && !EXCLUDED_SOURCE_FOLDER_PATTERN.test(posixPath) && !TEST_FILE_PATTERN.test(posixPath) && !DECLARATION_FILE_PATTERN.test(posixPath);
}

/**
 * Finds a plugin's bundle inside the script Obsidian ran, which wraps `main.js` in a function and drops its
 * `sourceMappingURL` line.
 *
 * @param scriptSource - The script's full source.
 * @param bundleCode - The bundle's code, as {@link stripSourceMappingComment} returns it.
 * @returns The bundle's offset in the script, or `null` when the script is not that bundle.
 */
export function findBundleOffset(scriptSource: string, bundleCode: string): null | number {
  const offset = scriptSource.indexOf(bundleCode);
  return offset === -1 ? null : offset;
}

/**
 * Reads the plugin id out of a `plugin:<id>` script URL.
 *
 * @param url - The script URL.
 * @returns The plugin id, or `null` for any other URL.
 */
export function getPluginIdFromScriptUrl(url: string): null | string {
  return checkIsPluginScriptUrl(url) ? url.slice(PLUGIN_SCRIPT_URL_PREFIX.length) : null;
}

/**
 * Parses and checks one raw take file.
 *
 * @param text - The file's text.
 * @param fileName - The file's name, for the error.
 * @returns The take.
 * @throws Error when the text is not a take this harness writes.
 */
export function parseRawPluginCoverage(text: string, fileName: string): RawPluginCoverage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    throw new Error(`The plugin coverage file ${fileName} is not JSON.`, { cause: error });
  }
  if (!checkIsRawPluginCoverage(parsed)) {
    throw new Error(`The plugin coverage file ${fileName} is not a version ${String(RAW_PLUGIN_COVERAGE_VERSION)} take of this harness.`);
  }
  return parsed;
}

/**
 * Reads the scripts out of a `Profiler.takePreciseCoverage` result, skipping any entry not shaped like one.
 *
 * @param result - The CDP result object (`{ result: ScriptCoverage[] }`).
 * @returns The scripts.
 */
export function readPreciseCoverageEntries(result: unknown): PreciseCoverageEntry[] {
  if (typeof result !== 'object' || result === null) {
    return [];
  }
  const entries: unknown = Reflect.get(result, 'result');
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.filter((entry: unknown): entry is PreciseCoverageEntry => {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }
    const scriptId: unknown = Reflect.get(entry, 'scriptId');
    const url: unknown = Reflect.get(entry, 'url');
    const functions: unknown = Reflect.get(entry, 'functions');
    return typeof scriptId === 'string' && typeof url === 'string' && Array.isArray(functions)
      && functions.every((item: unknown) => checkIsFunctionCoverage(item));
  });
}

/**
 * Resolves whether the run collects plugin coverage and where it goes.
 *
 * @param params - The environment, the transport options and the project root.
 * @returns The settings.
 * @throws Error when the environment variable holds a value that is neither on nor off.
 */
export function resolvePluginCoverageSettings(params: ResolvePluginCoverageSettingsParams): PluginCoverageSettings {
  const outputDirectory = path.resolve(params.projectRoot, params.options?.pluginCoverageDirectory ?? DEFAULT_PLUGIN_COVERAGE_DIRECTORY);
  const fromEnvironment = parseSwitch(params.environment[PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME]);
  return {
    isEnabled: fromEnvironment ?? params.options?.shouldCollectPluginCoverage ?? false,
    outputDirectory
  };
}

/**
 * Finds where a bundle's source map lives. esbuild's `external` mode writes `main.js.map` beside the bundle with no
 * `sourceMappingURL` line, so a bundle without one points at that file.
 *
 * @param bundle - The bundle's text.
 * @returns The inline map's JSON text, or the map file's reference relative to the bundle.
 */
export function resolveSourceMapReference(bundle: string): SourceMapReference {
  const reference = SOURCE_MAPPING_URL_PATTERN.exec(bundle)?.groups?.['reference']?.trim();
  if (reference === undefined || reference === '') {
    return { kind: 'file', reference: 'main.js.map' };
  }
  const payload = INLINE_SOURCE_MAP_PATTERN.exec(reference)?.groups?.['payload'];
  return payload === undefined ? { kind: 'file', reference } : { kind: 'inline', text: Buffer.from(payload, 'base64').toString('utf-8') };
}

/**
 * Removes a bundle's `sourceMappingURL` line and its trailing whitespace: what is left is the code Obsidian runs.
 *
 * @param bundle - The bundle's text.
 * @returns The code.
 */
export function stripSourceMappingComment(bundle: string): string {
  return bundle.replace(SOURCE_MAPPING_URL_PATTERN, '').trimEnd();
}

function checkIsFunctionCoverage(value: unknown): value is FunctionCoverage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const functionName: unknown = Reflect.get(value, 'functionName');
  const ranges: unknown = Reflect.get(value, 'ranges');
  return typeof functionName === 'string' && Array.isArray(ranges);
}

function checkIsRawPluginCoverage(value: unknown): value is RawPluginCoverage {
  if (typeof value !== 'object' || value === null || Reflect.get(value, 'version') !== RAW_PLUGIN_COVERAGE_VERSION) {
    return false;
  }
  const scripts: unknown = Reflect.get(value, 'scripts');
  return Array.isArray(scripts) && scripts.every((script: unknown) => checkIsScriptCoverage(script));
}

function checkIsScriptCoverage(value: unknown): value is PluginScriptCoverage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const url: unknown = Reflect.get(value, 'url');
  const source: unknown = Reflect.get(value, 'source');
  const functions: unknown = Reflect.get(value, 'functions');
  return typeof url === 'string' && typeof source === 'string' && Array.isArray(functions)
    && functions.every((item: unknown) => checkIsFunctionCoverage(item));
}

function parseSwitch(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase() ?? '';
  if (normalized === '') {
    return null;
  }
  if (normalized === '1' || normalized === 'true') {
    return true;
  }
  if (normalized === '0' || normalized === 'false') {
    return false;
  }
  throw new Error(`${PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME} must be 1, true, 0 or false, got "${String(value)}".`);
}
