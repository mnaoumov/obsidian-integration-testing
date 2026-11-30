/**
 * @file
 *
 * Turns the raw plugin coverage takes of an integration run into an Istanbul report, and merges Istanbul reports.
 *
 * Re-implemented from the report half of the E2E coverage of `obsidian-e2e-toolkit`
 * (https://github.com/22-2/obsidian-e2e-toolkit, commit 78218fcc695a8fc90e95b60ab8ba46ac118115bd, `src/coverage.ts`
 * and `src/internal/coverage/targets.ts`), which carries this notice:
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

/* v8 ignore start -- File and library glue, covered by the plugin coverage integration test; the decisions are in plugin-coverage-options.ts. */

import { readFileSync } from 'node:fs';
import {
  readdir,
  readFile,
  rm
} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {
  fileURLToPath,
  pathToFileURL
} from 'node:url';

import type {
  CoverageLibraries,
  CoverageMap
} from './coverage-libraries.ts';
import type { IstanbulCoverageMapData } from './merge-istanbul-coverage.ts';
import type {
  FunctionCoverage,
  PluginCoverageSummary
} from './plugin-coverage-options.ts';

import { importCoverageLibraries } from './coverage-libraries.ts';
import { mergeIstanbulCoverage } from './merge-istanbul-coverage.ts';
import {
  checkIsProjectSource,
  DEFAULT_PLUGIN_COVERAGE_DIRECTORY,
  findBundleOffset,
  getPluginIdFromScriptUrl,
  parseRawPluginCoverage,
  RAW_PLUGIN_COVERAGE_DIRECTORY_NAME,
  resolveSourceMapReference,
  stripSourceMappingComment
} from './plugin-coverage-options.ts';

// The source map version the report reads.
const SOURCE_MAP_VERSION = 3;

/**
 * The Istanbul reports a coverage report writes by default: `coverage-final.json`, `lcov.info`, an HTML report and a
 * text summary on standard output.
 */
export const DEFAULT_COVERAGE_REPORTERS: readonly string[] = ['json', 'lcovonly', 'html', 'text-summary'];

/**
 * Parameters for {@link generatePluginCoverageReport}.
 */
export interface GeneratePluginCoverageReportParams {
  /**
   * The coverage directory the run's takes went to, the report goes there too.
   *
   * @default 'coverage/integration', against the project root
   */
  readonly outputDirectory?: string;

  /**
   * The folders holding each measured plugin's built `manifest.json`, `main.js` and source map (inline, or
   * `main.js.map` beside it). Takes of any other plugin are ignored.
   */
  readonly pluginDirectories: readonly string[];

  /**
   * The project the mapped sources belong to: only sources inside it, and not under `node_modules` or a test
   * folder, are reported.
   *
   * @default process.cwd()
   */
  readonly projectRoot?: string;

  /**
   * The Istanbul reporters to run, by name.
   *
   * @default ['json', 'lcovonly', 'html', 'text-summary']
   */
  readonly reporters?: readonly string[];
}

/**
 * Parameters for {@link mergeCoverageReports}.
 */
export interface MergeCoverageReportsParams {
  /**
   * The Istanbul `coverage-final.json` files to merge: an integration run's, a unit run's, or several runs'.
   */
  readonly inputFiles: readonly string[];

  /**
   * Where the merged report goes.
   */
  readonly outputDirectory: string;

  /**
   * The Istanbul reporters to run, by name.
   *
   * @default ['json', 'lcovonly', 'html', 'text-summary']
   */
  readonly reporters?: readonly string[];
}

interface ConvertTakeParams {
  readonly functions: readonly FunctionCoverage[];
  readonly libraries: CoverageLibraries;
  readonly projectRoot: string;
  readonly target: PluginCoverageTarget;
  readonly wrapperLength: number;
}

interface PluginCoverageTarget {
  readonly code: string;
  readonly pluginId: string;
  readonly sourceMap: SourceMapData;
}

interface PluginManifestId {
  readonly id?: unknown;
}

interface SourceMapData {
  [key: string]: unknown;
  readonly mappings: string;
  readonly sourceRoot?: string;
  readonly sources: string[];
  readonly sourcesContent: (null | string)[];
  readonly version: number;
}

interface WriteReportParams {
  readonly coverageMap: CoverageMap;
  readonly libraries: CoverageLibraries;
  readonly outputDirectory: string;
  readonly reporters: readonly string[];
  readonly sourceContents: Map<string, string>;
}

/**
 * Removes the raw takes of an earlier run, leaving anything else in the directory alone.
 *
 * @param outputDirectory - The coverage directory.
 */
export async function clearPluginCoverageTakes(outputDirectory: string): Promise<void> {
  await rm(path.join(outputDirectory, RAW_PLUGIN_COVERAGE_DIRECTORY_NAME), { force: true, recursive: true });
}

/**
 * Writes an Istanbul report of the plugin coverage an integration run collected: each take's V8 coverage of a
 * plugin's `main.js`, mapped through the plugin's source map to its source files.
 *
 * @param params - The coverage directory, the plugins' build folders, the project and the reporters.
 * @returns The report's totals.
 * @throws Error when the directory holds no take, a plugin has no source map, or a take's script is not the built bundle.
 */
export async function generatePluginCoverageReport(params: GeneratePluginCoverageReportParams): Promise<PluginCoverageSummary> {
  const projectRoot = path.resolve(params.projectRoot ?? process.cwd());
  const outputDirectory = path.resolve(projectRoot, params.outputDirectory ?? DEFAULT_PLUGIN_COVERAGE_DIRECTORY);
  const rawDirectory = path.join(outputDirectory, RAW_PLUGIN_COVERAGE_DIRECTORY_NAME);
  const fileNames = await listTakeFiles(rawDirectory);
  const libraries = await importCoverageLibraries('generatePluginCoverageReport');
  const targets = await Promise.all(params.pluginDirectories.map(async (directory) => readPluginCoverageTarget(path.resolve(projectRoot, directory))));
  const sourceContents = new Map<string, string>();
  const coverageMap = libraries.createCoverageMap({});

  for (const target of targets) {
    for (const [index, source] of target.sourceMap.sources.entries()) {
      const content = target.sourceMap.sourcesContent[index];
      if (typeof content === 'string') {
        sourceContents.set(source, content);
      }
    }
    // An empty conversion first, so a source no test reached is still reported, at zero.
    coverageMap.merge(await convertTake({ functions: [], libraries, projectRoot, target, wrapperLength: 0 }));
  }

  for (const fileName of fileNames) {
    const take = parseRawPluginCoverage(await readFile(path.join(rawDirectory, fileName), 'utf-8'), fileName);
    for (const script of take.scripts) {
      const target = targets.find((candidate) => candidate.pluginId === getPluginIdFromScriptUrl(script.url));
      if (!target) {
        continue;
      }
      const offset = findBundleOffset(script.source, target.code);
      if (offset === null) {
        throw new Error(
          `The script ${script.url} in ${fileName} is not the built ${path.join('main.js')} of ${target.pluginId}: rebuild the plugin, or clear the takes of the earlier build.`
        );
      }
      coverageMap.merge(await convertTake({ functions: script.functions, libraries, projectRoot, target, wrapperLength: offset }));
    }
  }

  return writeReport({ coverageMap, libraries, outputDirectory, reporters: params.reporters ?? DEFAULT_COVERAGE_REPORTERS, sourceContents });
}

/**
 * Merges Istanbul `coverage-final.json` files by source location, for example an integration run's plugin coverage
 * with the same project's unit coverage, and writes one report of them.
 *
 * @param params - The input files, the output directory and the reporters.
 * @returns The merged report's totals.
 * @throws Error when no input file is given.
 */
export async function mergeCoverageReports(params: MergeCoverageReportsParams): Promise<PluginCoverageSummary> {
  if (params.inputFiles.length === 0) {
    throw new Error('mergeCoverageReports needs at least one input file.');
  }
  const inputs: IstanbulCoverageMapData[] = [];
  for (const inputFile of params.inputFiles) {
    inputs.push(JSON.parse(await readFile(path.resolve(inputFile), 'utf-8')) as IstanbulCoverageMapData);
  }
  const libraries = await importCoverageLibraries('mergeCoverageReports');
  return writeReport({
    coverageMap: libraries.createCoverageMap(mergeIstanbulCoverage(inputs)),
    libraries,
    outputDirectory: path.resolve(params.outputDirectory),
    reporters: params.reporters ?? DEFAULT_COVERAGE_REPORTERS,
    sourceContents: new Map()
  });
}

async function convertTake(params: ConvertTakeParams): Promise<CoverageMap> {
  const { functions, libraries, projectRoot, target, wrapperLength } = params;
  const converted = await libraries.convert({
    // The converter marks the nodes it visits, so every conversion gets a fresh tree.
    ast: libraries.parse(target.code, { allowReturnOutsideFunction: true, ecmaVersion: 'latest', locations: true, sourceType: 'module' }),
    code: target.code,
    coverage: { functions, url: pathToFileURL(path.join(projectRoot, 'main.js')).href },
    sourceMap: target.sourceMap,
    wrapperLength
  });
  const map = libraries.createCoverageMap(converted);
  // eslint-disable-next-line unicorn/no-unused-builtin-method-return -- Istanbul's CoverageMap.filter drops files in place; it is not Array.prototype.filter.
  map.filter((filePath) => checkIsProjectSource(path.relative(projectRoot, filePath)));
  return map;
}

async function listTakeFiles(rawDirectory: string): Promise<string[]> {
  let fileNames: string[];
  try {
    const entries = await readdir(rawDirectory);
    fileNames = entries.filter((fileName) => fileName.endsWith('.json')).sort();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`No plugin coverage takes in ${rawDirectory}. Turn the coverage on with shouldCollectPluginCoverage or OBSIDIAN_TEST_PLUGIN_COVERAGE=1.`, {
        cause: error
      });
    }
    throw error;
  }
  if (fileNames.length === 0) {
    throw new Error(`No plugin coverage takes in ${rawDirectory}.`);
  }
  return fileNames;
}

async function readPluginCoverageTarget(directory: string): Promise<PluginCoverageTarget> {
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf-8')) as PluginManifestId;
  if (typeof manifest.id !== 'string' || manifest.id === '') {
    throw new Error(`The plugin manifest in ${directory} has no id.`);
  }
  const bundle = await readFile(path.join(directory, 'main.js'), 'utf-8');
  const reference = resolveSourceMapReference(bundle);
  const mapPath = reference.kind === 'inline' ? path.join(directory, 'main.js') : path.resolve(directory, reference.reference);
  let mapText: string;
  if (reference.kind === 'inline') {
    mapText = reference.text;
  } else {
    try {
      mapText = await readFile(mapPath, 'utf-8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`The plugin coverage of ${manifest.id} needs a source map: build main.js with an inline or external source map (${mapPath} is missing).`, {
          cause: error
        });
      }
      throw error;
    }
  }
  const parsedMap = JSON.parse(mapText) as SourceMapData;
  if (parsedMap.version !== SOURCE_MAP_VERSION || !Array.isArray(parsedMap.sources) || typeof parsedMap.mappings !== 'string') {
    throw new Error(`The source map of ${manifest.id} (${mapPath}) is not a version ${String(SOURCE_MAP_VERSION)} source map.`);
  }
  const { sourceRoot = '', ...mapWithoutRoot } = parsedMap;
  const sources = parsedMap.sources.map((source) => source.startsWith('file:') ? fileURLToPath(source) : path.resolve(path.dirname(mapPath), sourceRoot, source));
  const originalContents = parsedMap.sourcesContent as readonly (null | string)[] | undefined;
  const sourcesContent = await Promise.all(sources.map(async (source, index) => {
    const content = originalContents?.[index];
    if (typeof content === 'string') {
      return content;
    }
    try {
      return await readFile(source, 'utf-8');
    } catch {
      return null;
    }
  }));
  const sourceMap: SourceMapData = { ...mapWithoutRoot, sources, sourcesContent };
  return { code: stripSourceMappingComment(bundle), pluginId: manifest.id, sourceMap };
}

function writeReport(params: WriteReportParams): PluginCoverageSummary {
  const { coverageMap, libraries, outputDirectory, reporters, sourceContents } = params;
  const context = libraries.createContext({
    coverageMap,
    // eslint-disable-next-line unicorn/name-replacements -- Mirrors istanbul-lib-report's own option name.
    dir: outputDirectory,
    sourceFinder: (filePath) => sourceContents.get(filePath) ?? readFileSync(filePath, 'utf-8')
  });
  for (const reporter of reporters) {
    libraries.createReport(reporter).execute(context);
  }
  return coverageMap.getCoverageSummary().toJSON();
}

/* v8 ignore stop */
