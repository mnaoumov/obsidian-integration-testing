import path from 'node:path';
import {
  describe,
  expect,
  it
} from 'vitest';

import {
  buildRawPluginCoverageFileName,
  checkIsPluginScriptUrl,
  checkIsProjectSource,
  DEFAULT_PLUGIN_COVERAGE_DIRECTORY,
  findBundleOffset,
  getPluginIdFromScriptUrl,
  parseRawPluginCoverage,
  PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME,
  readPreciseCoverageEntries,
  resolvePluginCoverageSettings,
  resolveSourceMapReference,
  stripSourceMappingComment
} from './plugin-coverage-options.ts';

const PROJECT_ROOT = path.resolve('/project');
const FUNCTION = { functionName: 'f', isBlockCoverage: true, ranges: [{ count: 1, endOffset: 10, startOffset: 0 }] };

describe('resolvePluginCoverageSettings', () => {
  it('should be off by default, with the default directory under the project root', () => {
    expect(resolvePluginCoverageSettings({ environment: {}, options: null, projectRoot: PROJECT_ROOT })).toStrictEqual({
      isEnabled: false,
      outputDirectory: path.join(PROJECT_ROOT, DEFAULT_PLUGIN_COVERAGE_DIRECTORY)
    });
  });

  it('should follow the option and resolve a relative directory against the project root', () => {
    expect(resolvePluginCoverageSettings({
      environment: {},
      options: { pluginCoverageDirectory: 'out/cov', shouldCollectPluginCoverage: true },
      projectRoot: PROJECT_ROOT
    })).toStrictEqual({ isEnabled: true, outputDirectory: path.join(PROJECT_ROOT, 'out', 'cov') });
  });

  it.each([
    ['1', false, true],
    ['true', false, true],
    [' TRUE ', false, true],
    ['0', true, false],
    ['false', true, false],
    ['', true, true]
  ])('should let the environment value %j override the option %j', (value, option, expected) => {
    expect(
      resolvePluginCoverageSettings({
        environment: { [PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME]: value },
        options: { shouldCollectPluginCoverage: option },
        projectRoot: PROJECT_ROOT
      }).isEnabled
    ).toBe(expected);
  });

  it('should refuse an environment value that is neither on nor off', () => {
    expect(() =>
      resolvePluginCoverageSettings({
        environment: { [PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME]: 'yes' },
        options: null,
        projectRoot: PROJECT_ROOT
      })
    ).toThrow('must be 1, true, 0 or false, got "yes"');
  });
});

describe('plugin script URLs', () => {
  it('should recognize a plugin script and read its id', () => {
    expect(checkIsPluginScriptUrl('plugin:my-plugin')).toBe(true);
    expect(getPluginIdFromScriptUrl('plugin:my-plugin')).toBe('my-plugin');
  });

  it.each(['plugin:', 'app://obsidian.md/app.js', ''])('should not take %j for a plugin script', (url) => {
    expect(checkIsPluginScriptUrl(url)).toBe(false);
    expect(getPluginIdFromScriptUrl(url)).toBeNull();
  });
});

describe('checkIsProjectSource', () => {
  it.each([
    ['src/main.ts', true],
    ['src\\nested\\file.ts', true],
    ['node_modules/lib/index.js', false],
    ['src/test/helper.ts', false],
    ['__mocks__/obsidian.ts', false],
    ['src/main.test.ts', false],
    ['src/main.spec.mts', false],
    ['src/types.d.ts', false],
    ['../outside/file.ts', false],
    ['..', false],
    ['', false],
    [path.resolve('/elsewhere/file.ts'), false]
  ])('should classify %j as %j', (relativePath, expected) => {
    expect(checkIsProjectSource(relativePath)).toBe(expected);
  });
});

describe('source maps', () => {
  it('should read an inline source map', () => {
    const json = JSON.stringify({ version: 3 });
    const bundle = `code();\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(json).toString('base64')}\n`;
    expect(resolveSourceMapReference(bundle)).toStrictEqual({ kind: 'inline', text: json });
  });

  it('should read an external source map reference', () => {
    expect(resolveSourceMapReference('code();\n//@ sourceMappingURL=maps/main.js.map\n')).toStrictEqual({ kind: 'file', reference: 'maps/main.js.map' });
  });

  it('should fall back to main.js.map beside a bundle with no reference', () => {
    expect(resolveSourceMapReference('code();\n')).toStrictEqual({ kind: 'file', reference: 'main.js.map' });
  });

  it('should strip the reference line and the whitespace after it', () => {
    expect(stripSourceMappingComment('code();\n//# sourceMappingURL=main.js.map\n\n')).toBe('code();');
  });
});

describe('findBundleOffset', () => {
  it('should find the bundle inside the script Obsidian wraps it in', () => {
    const wrapper = '__obsidianPluginScript(document.currentScript,(function anonymous(require,module,exports){';
    expect(findBundleOffset(`${wrapper}code();\n\n}))`, 'code();')).toBe(wrapper.length);
  });

  it('should answer null for a script that is not the bundle', () => {
    expect(findBundleOffset('other();', 'code();')).toBeNull();
  });
});

describe('buildRawPluginCoverageFileName', () => {
  it('should pad the sequence so the names sort in take order', () => {
    expect(buildRawPluginCoverageFileName({ processId: 42, randomSuffix: 'abcd', sequence: 7 })).toBe('42-000007-abcd.json');
  });
});

describe('parseRawPluginCoverage', () => {
  it('should parse a take', () => {
    const take = { scripts: [{ functions: [FUNCTION], source: 'code();', url: 'plugin:x' }], version: 1 };
    expect(parseRawPluginCoverage(JSON.stringify(take), 'take.json')).toStrictEqual(take);
  });

  it('should refuse text that is not JSON', () => {
    expect(() => parseRawPluginCoverage('{', 'take.json')).toThrow('The plugin coverage file take.json is not JSON.');
  });

  it.each([
    null,
    { version: 2 },
    { scripts: 'no', version: 1 },
    { scripts: [null], version: 1 },
    { scripts: [{ functions: [], source: 1, url: 'plugin:x' }], version: 1 },
    { scripts: [{ functions: [null], source: '', url: 'plugin:x' }], version: 1 },
    { scripts: [{ functions: [{ functionName: 1, ranges: [] }], source: '', url: 'plugin:x' }], version: 1 }
  ])('should refuse %j', (value) => {
    expect(() => parseRawPluginCoverage(JSON.stringify(value), 'take.json')).toThrow('is not a version 1 take of this harness');
  });
});

describe('readPreciseCoverageEntries', () => {
  it('should read the well-formed scripts and skip the rest', () => {
    const entry = { functions: [FUNCTION], scriptId: '7', url: 'plugin:x' };
    expect(readPreciseCoverageEntries({ result: [entry, null, { scriptId: 1 }, { functions: [{}], scriptId: '8', url: 'u' }] })).toStrictEqual([entry]);
  });

  it.each([undefined, null, 'text', {}, { result: 'no' }])('should read nothing from %j', (result) => {
    expect(readPreciseCoverageEntries(result)).toStrictEqual([]);
  });
});
