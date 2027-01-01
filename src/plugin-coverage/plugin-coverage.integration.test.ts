import { build } from 'esbuild';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { CdpConnection } from '../desktop/connect-to-cdp.ts';
import type {
  IstanbulCoverageMapData,
  IstanbulFileCoverageData
} from './merge-istanbul-coverage.ts';

import { connectToCdp } from '../desktop/connect-to-cdp.ts';
import { DesktopCdpTransport } from '../desktop/transport-desktop-cdp.ts';
import { RAW_PLUGIN_COVERAGE_DIRECTORY_NAME } from './plugin-coverage-options.ts';
import {
  generatePluginCoverageReport,
  mergeCoverageReports
} from './plugin-coverage-report.ts';

const INLINE_PLUGIN_ID = 'oit-coverage-inline';
const EXTERNAL_PLUGIN_ID = 'oit-coverage-external';
const SETUP_TIMEOUT_IN_MILLISECONDS = 120_000;
const RELOAD_TIMEOUT_IN_MILLISECONDS = 60_000;
const RELOAD_POLL_INTERVAL_IN_MILLISECONDS = 200;
// The line of `return 'positive'` in the fixture's classify.ts.
const POSITIVE_RETURN_LINE = 3;

interface FixturePlugin {
  readonly distDirectory: string;
  readonly id: string;
}

let connection: CdpConnection;
let fixtureRoot: string;
let coverageDirectory: string;
let inlinePlugin: FixturePlugin;
let externalPlugin: FixturePlugin;

const CLASSIFY_SOURCE = `export function classify(value: number): string {
  if (value > 0) {
    return 'positive';
  }
  return 'other';
}

export function neverCalled(): string {
  return 'never';
}
`;

async function buildFixturePlugin(id: string, sourcemap: 'external' | 'inline'): Promise<FixturePlugin> {
  const sourceDirectory = path.join(fixtureRoot, 'src', id);
  const distDirectory = path.join(fixtureRoot, 'dist', id);
  await mkdir(sourceDirectory, { recursive: true });
  await mkdir(distDirectory, { recursive: true });
  await writeFile(path.join(sourceDirectory, 'classify.ts'), CLASSIFY_SOURCE);
  await writeFile(
    path.join(sourceDirectory, 'main.ts'),
    `import { Plugin } from 'obsidian';
import { classify, neverCalled } from './classify';

export default class CoveragePlugin extends Plugin {
  override onload(): void {
    Reflect.set(window, ${JSON.stringify(`__${id}`)}, { classify, neverCalled });
  }
}
`
  );
  await build({
    bundle: true,
    entryPoints: [path.join(sourceDirectory, 'main.ts')],
    external: ['obsidian'],
    format: 'cjs',
    outfile: path.join(distDirectory, 'main.js'),
    sourcemap,
    target: 'es2022'
  });
  await writeFile(
    path.join(distDirectory, 'manifest.json'),
    JSON.stringify({
      author: 'obsidian-integration-testing',
      description: `Coverage fixture ${id}`,
      id,
      isDesktopOnly: false,
      minAppVersion: '1.0.0',
      name: id,
      version: '1.0.0'
    })
  );

  const vaultPluginDirectory = path.join(connection.vault.path, '.obsidian', 'plugins', id);
  await mkdir(vaultPluginDirectory, { recursive: true });
  for (const fileName of ['main.js', 'manifest.json']) {
    await writeFile(path.join(vaultPluginDirectory, fileName), await readFile(path.join(distDirectory, fileName)));
  }
  return { distDirectory, id };
}

async function callClassify(pluginId: string, value: number): Promise<string> {
  return await connection.invoke(`window[${JSON.stringify(`__${pluginId}`)}].classify(${String(value)})`);
}

function findFile(data: IstanbulCoverageMapData, pluginId: string): IstanbulFileCoverageData {
  const file = Object.values(data).find((candidate) => candidate.path.endsWith(path.join(pluginId, 'classify.ts')));
  if (!file) {
    throw new Error(`No coverage for ${pluginId}/classify.ts in ${Object.keys(data).join(', ')}`);
  }
  return file;
}

function readFunctionCount(file: IstanbulFileCoverageData, name: string): number {
  const id = Object.entries(file.fnMap).find(([, mapping]) => mapping.name === name)?.[0];
  if (id === undefined) {
    throw new Error(`No function ${name} in ${file.path}`);
  }
  return file.f[id] ?? 0;
}

function readPositiveReturnCount(file: IstanbulFileCoverageData): number {
  const id = Object.entries(file.statementMap).find(([, location]) => location.start.line === POSITIVE_RETURN_LINE)?.[0];
  if (id === undefined) {
    throw new Error(`No statement on line ${String(POSITIVE_RETURN_LINE)} of ${file.path}`);
  }
  return file.s[id] ?? 0;
}

async function readReport(): Promise<IstanbulCoverageMapData> {
  await generatePluginCoverageReport({
    outputDirectory: coverageDirectory,
    pluginDirectories: [inlinePlugin.distDirectory, externalPlugin.distDirectory],
    projectRoot: fixtureRoot,
    reporters: ['json']
  });
  return JSON.parse(await readFile(path.join(coverageDirectory, 'coverage-final.json'), 'utf-8')) as IstanbulCoverageMapData;
}

// A busy machine can take longer over a reload than any fixed delay, so this waits for a new page with a ready layout.
async function reloadAndWaitUntilReady(): Promise<void> {
  const timeOriginBefore = await connection.invoke('performance.timeOrigin');
  await connection.invoke('window.setTimeout(() => window.location.reload(), 50); 1');
  await expect.poll(
    async () =>
      await connection.invoke(
        `performance.timeOrigin !== ${timeOriginBefore} && window.app?.plugins && window.app.workspace?.layoutReady ? 'ready' : 'not ready'`
      ),
    { interval: RELOAD_POLL_INTERVAL_IN_MILLISECONDS, timeout: RELOAD_TIMEOUT_IN_MILLISECONDS }
  ).toBe('ready');
}

beforeAll(async () => {
  fixtureRoot = await mkdtemp(path.join(tmpdir(), 'oit-plugin-coverage-'));
  coverageDirectory = path.join(fixtureRoot, 'coverage');
  connection = await connectToCdp({
    isObsidianAppVisible: false,
    pluginCoverageDirectory: coverageDirectory,
    shouldCollectPluginCoverage: true
  });
  inlinePlugin = await buildFixturePlugin(INLINE_PLUGIN_ID, 'inline');
  externalPlugin = await buildFixturePlugin(EXTERNAL_PLUGIN_ID, 'external');
  await connection.invoke(`(async () => {
    await app.plugins.setEnable(true);
    await app.plugins.loadManifests();
    await app.plugins.enablePlugin(${JSON.stringify(INLINE_PLUGIN_ID)});
    await app.plugins.enablePlugin(${JSON.stringify(EXTERNAL_PLUGIN_ID)});
    return 'enabled';
  })()`);
}, SETUP_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await connection.dispose();
  await rm(fixtureRoot, { force: true, recursive: true });
});

describe('plugin coverage', () => {
  it('should map the counts of an inline and an external source map back to the plugin sources', async () => {
    expect(await callClassify(INLINE_PLUGIN_ID, 1)).toBe('positive');
    expect(await callClassify(INLINE_PLUGIN_ID, -1)).toBe('other');
    expect(await callClassify(EXTERNAL_PLUGIN_ID, 1)).toBe('positive');

    expect(await connection.takePluginCoverage()).not.toBeNull();
    const report = await readReport();

    const inline = findFile(report, INLINE_PLUGIN_ID);
    expect(readFunctionCount(inline, 'classify')).toBe(2);
    expect(readFunctionCount(inline, 'neverCalled')).toBe(0);
    const external = findFile(report, EXTERNAL_PLUGIN_ID);
    expect(readFunctionCount(external, 'classify')).toBe(1);
    expect(Object.keys(report).every((filePath) => !filePath.includes('node_modules'))).toBe(true);
  });

  it('should keep the counts taken before a reload, and lose none to it', async () => {
    const before = readFunctionCount(findFile(await readReport(), INLINE_PLUGIN_ID), 'classify');
    await callClassify(INLINE_PLUGIN_ID, 5);
    await connection.takePluginCoverage();
    await reloadAndWaitUntilReady();

    const after = readFunctionCount(findFile(await readReport(), INLINE_PLUGIN_ID), 'classify');
    expect(after).toBe(before + 1);
  }, SETUP_TIMEOUT_IN_MILLISECONDS);

  it('should add up the takes of a second session that attaches and closes', async () => {
    // The reload of the case before opened the vault in restricted mode again, so the plugin is enabled once more.
    await connection.invoke(`(async () => {
      await app.plugins.setEnable(true);
      await app.plugins.loadManifests();
      await app.plugins.enablePlugin(${JSON.stringify(INLINE_PLUGIN_ID)});
      return 'enabled';
    })()`);
    await connection.takePluginCoverage();
    const beforeReport = findFile(await readReport(), INLINE_PLUGIN_ID);
    const before = readFunctionCount(beforeReport, 'classify');
    const positiveBefore = readPositiveReturnCount(beforeReport);

    const attached = new DesktopCdpTransport({ cdpPort: connection.port, isHarnessOwnedInstance: true, pluginCoverageDirectory: coverageDirectory });
    await attached.evaluate(`window[${JSON.stringify(`__${INLINE_PLUGIN_ID}`)}].classify(1)`, { cwd: connection.vault.path });
    await attached.dispose();
    await callClassify(INLINE_PLUGIN_ID, 2);
    await connection.takePluginCoverage();

    const afterReport = findFile(await readReport(), INLINE_PLUGIN_ID);
    expect(readFunctionCount(afterReport, 'classify')).toBe(before + 2);
    expect(readPositiveReturnCount(afterReport)).toBe(positiveBefore + 2);
  }, SETUP_TIMEOUT_IN_MILLISECONDS);

  it('should merge two reports by source location', async () => {
    const report = await readReport();
    const single = readFunctionCount(findFile(report, INLINE_PLUGIN_ID), 'classify');
    const finalJson = path.join(coverageDirectory, 'coverage-final.json');
    const mergedDirectory = path.join(fixtureRoot, 'merged');

    await mergeCoverageReports({ inputFiles: [finalJson, finalJson], outputDirectory: mergedDirectory, reporters: ['json'] });

    const merged = JSON.parse(await readFile(path.join(mergedDirectory, 'coverage-final.json'), 'utf-8')) as IstanbulCoverageMapData;
    expect(readFunctionCount(findFile(merged, INLINE_PLUGIN_ID), 'classify')).toBe(single * 2);
    expect(await readdir(path.join(coverageDirectory, RAW_PLUGIN_COVERAGE_DIRECTORY_NAME))).not.toHaveLength(0);
  });
});
