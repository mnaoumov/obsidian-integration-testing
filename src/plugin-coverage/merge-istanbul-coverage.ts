/**
 * @file
 *
 * Merges Istanbul coverage data from different coverage tools (V8 coverage of a bundle mapped back to its sources, a
 * unit-test run's `coverage-final.json`) by SOURCE LOCATION rather than by counter index.
 *
 * Istanbul's own `CoverageMap.merge` adds counters by index once the first location of a file matches, which loses
 * counts, or adds them to the wrong counter, when two runs number the statements, functions and branches of one
 * file differently, as an integration run and a unit run always do. Ported from `mergeIstanbulCoverage` in `obsidian-e2e-toolkit`
 * (https://github.com/22-2/obsidian-e2e-toolkit, commit 78218fcc695a8fc90e95b60ab8ba46ac118115bd,
 * `src/internal/coverage/merge.ts`), rewritten over plain data so it needs no Istanbul library. That file carries
 * this notice:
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

/* eslint-disable unicorn/name-replacements -- fnMap and decl mirror Istanbul's coverage data schema, which coverage-final.json is written in. */

import path from 'node:path';

/**
 * One branch of an Istanbul file coverage.
 */
export interface IstanbulBranchMapping {
  readonly line?: number;
  readonly loc?: IstanbulRange;
  readonly locations: readonly IstanbulRange[];
  readonly type: string;
}

/**
 * Istanbul coverage data, as `coverage-final.json` holds it: one entry per source file.
 */
export type IstanbulCoverageMapData = Record<string, IstanbulFileCoverageData>;

/**
 * One source file's Istanbul coverage data.
 */
export interface IstanbulFileCoverageData {
  readonly b: Record<string, number[]>;
  readonly branchMap: Record<string, IstanbulBranchMapping>;
  readonly bT?: Record<string, number[]>;
  readonly f: Record<string, number>;
  readonly fnMap: Record<string, IstanbulFunctionMapping>;
  readonly path: string;
  readonly s: Record<string, number>;
  readonly statementMap: Record<string, IstanbulRange>;
}

/**
 * One function of an Istanbul file coverage.
 */
export interface IstanbulFunctionMapping {
  readonly decl: IstanbulRange;
  readonly line?: number;
  readonly loc: IstanbulRange;
  readonly name: string;
}

/**
 * A line and column in a source file.
 */
export interface IstanbulPosition {
  readonly column: null | number;
  readonly line: null | number;
}

/**
 * A range in a source file.
 */
export interface IstanbulRange {
  readonly end: IstanbulPosition;
  readonly start: IstanbulPosition;
}

interface MutableFileCoverage {
  readonly b: Record<string, number[]>;
  readonly branchMap: Record<string, IstanbulBranchMapping>;
  readonly bT: Record<string, number[]>;
  readonly f: Record<string, number>;
  readonly fnMap: Record<string, IstanbulFunctionMapping>;
  readonly path: string;
  readonly s: Record<string, number>;
  readonly statementMap: Record<string, IstanbulRange>;
}

/**
 * Merges Istanbul coverage data by source location: a statement, function or branch at the same location in the same
 * file (paths compared after `path.resolve`) is one counter, whatever index each input gave it.
 *
 * @param inputs - The coverage data to merge, for example several `coverage-final.json` files.
 * @returns The merged data, keyed by resolved path.
 */
export function mergeIstanbulCoverage(inputs: readonly IstanbulCoverageMapData[]): IstanbulCoverageMapData {
  const files = new Map<string, MutableFileCoverage>();
  for (const input of inputs) {
    for (const source of Object.values(input)) {
      const filePath = path.resolve(source.path);
      let target = files.get(filePath);
      if (!target) {
        target = { b: {}, branchMap: {}, bT: {}, f: {}, fnMap: {}, path: filePath, s: {}, statementMap: {} };
        files.set(filePath, target);
      }
      mergeFile(target, source);
    }
  }
  // Only a file whose inputs carried truthy-branch counts keeps the field, as Istanbul writes it.
  return Object.fromEntries([...files].map(([filePath, { bT, ...file }]) => [filePath, Object.keys(bT).length > 0 ? { ...file, bT } : file]));
}

function buildBranchKey(branch: IstanbulBranchMapping): string {
  return JSON.stringify([branch.type, branch.locations.map((location) => buildLocationKey(location))]);
}

function buildIdIndex<Value>(map: Record<string, Value>, buildKey: (value: Value) => string): Map<string, string> {
  return new Map(Object.entries(map).map(([id, value]) => [buildKey(value), id]));
}

function buildLocationKey(location: IstanbulRange): string {
  return `${String(location.start.line)}:${String(location.start.column)}-${String(location.end.line)}:${String(location.end.column)}`;
}

function mergeBranches(target: MutableFileCoverage, source: IstanbulFileCoverageData): void {
  const ids = buildIdIndex(target.branchMap, buildBranchKey);
  for (const [sourceId, branch] of Object.entries(source.branchMap)) {
    const key = buildBranchKey(branch);
    let id = ids.get(key);
    if (id === undefined) {
      id = String(ids.size);
      ids.set(key, id);
      target.branchMap[id] = branch;
    }
    const counts = target.b[id] ?? [];
    target.b[id] = counts;
    const sourceCounts = source.b[sourceId] ?? [];
    for (const index of branch.locations.keys()) {
      counts[index] = (counts[index] ?? 0) + (sourceCounts[index] ?? 0);
    }
    const sourceTruthy = source.bT?.[sourceId];
    if (sourceTruthy === undefined) {
      continue;
    }
    const truthy = target.bT[id] ?? [];
    target.bT[id] = truthy;
    for (const index of branch.locations.keys()) {
      truthy[index] = (truthy[index] ?? 0) + (sourceTruthy[index] ?? 0);
    }
  }
}

/* eslint-enable unicorn/name-replacements -- End of the Istanbul schema names. */

function mergeFile(target: MutableFileCoverage, source: IstanbulFileCoverageData): void {
  const statementIds = buildIdIndex(target.statementMap, buildLocationKey);
  for (const [sourceId, location] of Object.entries(source.statementMap)) {
    const key = buildLocationKey(location);
    let id = statementIds.get(key);
    if (id === undefined) {
      id = String(statementIds.size);
      statementIds.set(key, id);
      target.statementMap[id] = location;
    }
    target.s[id] = (target.s[id] ?? 0) + (source.s[sourceId] ?? 0);
  }

  const functionIds = buildIdIndex(target.fnMap, (mapping) => buildLocationKey(mapping.loc));
  for (const [sourceId, mapping] of Object.entries(source.fnMap)) {
    const key = buildLocationKey(mapping.loc);
    let id = functionIds.get(key);
    if (id === undefined) {
      id = String(functionIds.size);
      functionIds.set(key, id);
      target.fnMap[id] = mapping;
    }
    target.f[id] = (target.f[id] ?? 0) + (source.f[sourceId] ?? 0);
  }

  mergeBranches(target, source);
}
