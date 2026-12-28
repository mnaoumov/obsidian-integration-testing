/**
 * @file
 *
 * Loads on demand the OPTIONAL peer dependencies the plugin coverage report needs — `acorn`, `ast-v8-to-istanbul`,
 * `istanbul-lib-coverage`, `istanbul-lib-report` and `istanbul-reports` — and describes the slice of each it uses.
 *
 * Loaded on demand for the reason `sharp` is: only a run that writes a coverage report needs them, and a project
 * that measures its unit tests with `@vitest/coverage-v8` already has every one of them. The types are structural so
 * the published declarations resolve without their own type packages.
 */

/* v8 ignore start -- Module loading glue; the report it serves is covered by the plugin coverage integration test. */

import type { IstanbulCoverageMapData } from './merge-istanbul-coverage.ts';
import type {
  FunctionCoverage,
  PluginCoverageSummary
} from './plugin-coverage-options.ts';

/**
 * `ast-v8-to-istanbul`'s `convert`.
 */
export type ConvertFunction = (this: void, options: ConvertOptions) => Promise<IstanbulCoverageMapData>;

/**
 * The options `ast-v8-to-istanbul`'s `convert` takes.
 */
export interface ConvertOptions {
  readonly ast: unknown;
  readonly code: string;
  readonly coverage: ScriptCoverageInput;
  readonly sourceMap: unknown;
  readonly wrapperLength: number;
}

/**
 * The libraries the report uses.
 */
export interface CoverageLibraries {
  readonly convert: ConvertFunction;
  readonly createContext: (this: void, options: ReportContextOptions) => unknown;
  readonly createCoverageMap: (this: void, data: IstanbulCoverageMapData) => CoverageMap;
  readonly createReport: (this: void, name: string) => Report;
  readonly parse: ParseFunction;
}

/**
 * An Istanbul coverage map: the slice the report reads.
 */
export interface CoverageMap {
  readonly filter: (this: CoverageMap, checkIsKept: (filePath: string) => boolean) => void;
  readonly getCoverageSummary: (this: CoverageMap) => CoverageSummary;
  readonly merge: (this: CoverageMap, other: CoverageMap | IstanbulCoverageMapData) => void;
}

/**
 * Istanbul's coverage summary object.
 */
export interface CoverageSummary {
  readonly toJSON: (this: CoverageSummary) => PluginCoverageSummary;
}

/**
 * `acorn`'s `parse`.
 */
export type ParseFunction = (this: void, code: string, options: Record<string, unknown>) => unknown;

/**
 * One Istanbul report.
 */
export interface Report {
  readonly execute: (this: Report, context: unknown) => void;
}

/**
 * The options `istanbul-lib-report`'s `createContext` takes.
 */
export interface ReportContextOptions {
  readonly coverageMap: CoverageMap;
  // eslint-disable-next-line unicorn/name-replacements -- Mirrors istanbul-lib-report's own option name.
  readonly dir: string;
  readonly sourceFinder: (filePath: string) => string;
}

/**
 * The V8 coverage of one script, as `convert` takes it.
 */
export interface ScriptCoverageInput {
  readonly functions: readonly FunctionCoverage[];
  readonly url: string;
}

interface CoverageModule {
  readonly createCoverageMap: (data: IstanbulCoverageMapData) => CoverageMap;
}

interface ReportModule {
  readonly createContext: (options: ReportContextOptions) => unknown;
}

interface ReportsModule {
  readonly create: (name: string) => Report;
}

/**
 * Loads the coverage libraries.
 *
 * @param caller - The calling helper's name, so the error says which one needs them.
 * @returns The libraries.
 * @throws Error naming the missing optional peer dependencies.
 */
export async function importCoverageLibraries(caller: string): Promise<CoverageLibraries> {
  try {
    /* eslint-disable no-restricted-syntax -- OPTIONAL peers, loaded on demand: a static import would make every consumer of this package's index install them. */
    const [acornModule, converterModule, coverageModule, reportModule, reportsModule] = await Promise.all([
      import('acorn'),
      import('ast-v8-to-istanbul'),
      import('istanbul-lib-coverage'),
      import('istanbul-lib-report'),
      import('istanbul-reports')
    ]);
    /* eslint-enable no-restricted-syntax -- End of the deferred imports. */
    const coverage = readDefaultExport(coverageModule) as CoverageModule;
    const report = readDefaultExport(reportModule) as ReportModule;
    const reports = readDefaultExport(reportsModule) as ReportsModule;
    const convert: unknown = converterModule.convert;
    const parse: unknown = acornModule.parse;
    return {
      convert: convert as ConvertFunction,
      createContext: (options) => report.createContext(options),
      createCoverageMap: (data) => coverage.createCoverageMap(data),
      createReport: (name) => reports.create(name),
      parse: parse as ParseFunction
    };
  } catch (error: unknown) {
    throw new Error(
      `${caller} needs the optional peer dependencies acorn, ast-v8-to-istanbul, istanbul-lib-coverage, istanbul-lib-report and istanbul-reports. `
        + 'A project that measures its unit tests with @vitest/coverage-v8 already has them; otherwise install them '
        + '(npm i -D acorn ast-v8-to-istanbul istanbul-lib-coverage istanbul-lib-report istanbul-reports).',
      { cause: error }
    );
  }
}

function readDefaultExport($module: object): unknown {
  const value: unknown = Reflect.get($module, 'default');
  return value ?? $module;
}

/* v8 ignore stop */
