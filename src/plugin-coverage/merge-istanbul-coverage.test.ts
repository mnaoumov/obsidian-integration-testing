/* eslint-disable unicorn/name-replacements -- fnMap and decl are Istanbul's coverage data schema. */

import path from 'node:path';
import {
  describe,
  expect,
  it
} from 'vitest';

import type {
  IstanbulFileCoverageData,
  IstanbulRange
} from './merge-istanbul-coverage.ts';

import { mergeIstanbulCoverage } from './merge-istanbul-coverage.ts';

const FILE_PATH = path.resolve('/project/src/main.ts');

function buildFile(overrides: Partial<IstanbulFileCoverageData>): IstanbulFileCoverageData {
  return { b: {}, branchMap: {}, f: {}, fnMap: {}, path: FILE_PATH, s: {}, statementMap: {}, ...overrides };
}

function range(startLine: number, endLine: number): IstanbulRange {
  return { end: { column: 10, line: endLine }, start: { column: 0, line: startLine } };
}

describe('mergeIstanbulCoverage', () => {
  it('should add up counters at the same location whatever index each input gave them', () => {
    const unit = buildFile({
      b: { 0: [1, 0] },
      branchMap: { 0: { locations: [range(2, 2), range(3, 3)], type: 'if' } },
      f: { 0: 1 },
      fnMap: { 0: { decl: range(1, 1), loc: range(1, 5), name: 'run' } },
      s: { 0: 1, 1: 0 },
      statementMap: { 0: range(2, 2), 1: range(3, 3) }
    });
    const integration = buildFile({
      b: { 4: [0, 2] },
      branchMap: { 4: { locations: [range(2, 2), range(3, 3)], type: 'if' } },
      f: { 9: 2 },
      fnMap: { 9: { decl: range(1, 1), loc: range(1, 5), name: 'run' } },
      s: { 5: 2, 6: 3 },
      statementMap: { 5: range(3, 3), 6: range(2, 2) }
    });

    const merged = mergeIstanbulCoverage([{ [FILE_PATH]: unit }, { [FILE_PATH]: integration }])[FILE_PATH];

    expect(merged?.s).toStrictEqual({ 0: 4, 1: 2 });
    expect(merged?.f).toStrictEqual({ 0: 3 });
    expect(merged?.b).toStrictEqual({ 0: [1, 2] });
    expect(merged?.bT).toBeUndefined();
  });

  it('should keep counters at different locations apart, and give new ones their own ids', () => {
    const first = buildFile({
      branchMap: { 0: { locations: [range(2, 2)], type: 'if' } },
      fnMap: { 0: { decl: range(1, 1), loc: range(1, 5), name: 'a' } },
      statementMap: { 0: range(2, 2) }
    });
    const second = buildFile({
      b: { 0: [1] },
      branchMap: { 0: { locations: [range(7, 7)], type: 'if' } },
      f: { 0: 1 },
      fnMap: { 0: { decl: range(6, 6), loc: range(6, 9), name: 'b' } },
      s: { 0: 1 },
      statementMap: { 0: range(7, 7) }
    });

    const merged = mergeIstanbulCoverage([{ [FILE_PATH]: first }, { [FILE_PATH]: second }])[FILE_PATH];

    expect(merged?.s).toStrictEqual({ 0: 0, 1: 1 });
    expect(merged?.f).toStrictEqual({ 0: 0, 1: 1 });
    expect(merged?.b).toStrictEqual({ 0: [0], 1: [1] });
  });

  it('should add up truthy-branch counts and keep them only where an input carried them', () => {
    const branchMap = { 0: { locations: [range(2, 2), range(3, 3)], type: 'binary-expr' } };
    const withTruthy = buildFile({ b: { 0: [1, 1] }, branchMap, bT: { 0: [1, 0] } });
    const merged = mergeIstanbulCoverage([{ [FILE_PATH]: withTruthy }, { [FILE_PATH]: withTruthy }])[FILE_PATH];

    expect(merged?.bT).toStrictEqual({ 0: [2, 0] });
  });

  it('should count a missing truthy-branch entry as zero', () => {
    const branchMap = { 0: { locations: [range(2, 2), range(3, 3)], type: 'binary-expr' } };
    const shortTruthy = buildFile({ b: { 0: [1, 1] }, branchMap, bT: { 0: [1] } });
    const merged = mergeIstanbulCoverage([{ [FILE_PATH]: shortTruthy }])[FILE_PATH];

    expect(merged?.bT).toStrictEqual({ 0: [1, 0] });
  });

  it('should key files by resolved path', () => {
    const relative = buildFile({ path: 'src/../src/main.ts' });
    expect(Object.keys(mergeIstanbulCoverage([{ x: relative }]))).toStrictEqual([path.resolve('src/main.ts')]);
  });
});

/* eslint-enable unicorn/name-replacements -- End of the Istanbul schema names. */
