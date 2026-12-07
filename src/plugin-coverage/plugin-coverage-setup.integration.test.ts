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
  expect,
  it
} from 'vitest';

import type { IstanbulCoverageMapData } from './merge-istanbul-coverage.ts';

import {
  coreSetup,
  coreTeardown
} from '../setup/global-setup-core.ts';
import { RAW_PLUGIN_COVERAGE_DIRECTORY_NAME } from './plugin-coverage-options.ts';
import { generatePluginCoverageReport } from './plugin-coverage-report.ts';

const PLUGIN_ID = 'oit-coverage-startup';
const SETUP_TIMEOUT_IN_MILLISECONDS = 180_000;

let fixtureRoot = '';

afterAll(async () => {
  if (fixtureRoot !== '') {
    await rm(fixtureRoot, { force: true, recursive: true });
  }
});

it('should count a plugin loaded at startup, through the setup that owns the instance, and take at teardown', async () => {
  fixtureRoot = await mkdtemp(path.join(tmpdir(), 'oit-plugin-coverage-setup-'));
  const sourceDirectory = path.join(fixtureRoot, 'src');
  const distDirectory = path.join(fixtureRoot, 'dist');
  const coverageDirectory = path.join(fixtureRoot, 'coverage');
  await mkdir(sourceDirectory, { recursive: true });
  await writeFile(
    path.join(sourceDirectory, 'main.ts'),
    `import { Plugin } from 'obsidian';

export function startupWork(): string {
  return 'started';
}

export function laterWork(value: number): string {
  if (value > 0) {
    return 'positive';
  }
  return 'other';
}

interface FixtureHolder {
  __obsidianIntegrationTesting?: { fixtures?: Record<string, unknown> };
}

export default class StartupCoveragePlugin extends Plugin {
  override onload(): void {
    startupWork();
    // The harness fixture record (L104). This onload runs before the harness bootstraps its namespace, so create both.
    const holder = window as unknown as FixtureHolder;
    const namespace = holder.__obsidianIntegrationTesting ?? (holder.__obsidianIntegrationTesting = {});
    const fixtures = namespace.fixtures ?? (namespace.fixtures = {});
    fixtures['coverageStartup'] = { laterWork };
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
    sourcemap: 'inline',
    target: 'es2022'
  });
  const manifest = JSON.stringify({
    author: 'obsidian-integration-testing',
    description: 'Coverage fixture loaded at startup',
    id: PLUGIN_ID,
    isDesktopOnly: false,
    minAppVersion: '1.0.0',
    name: PLUGIN_ID,
    version: '1.0.0'
  });
  await writeFile(path.join(distDirectory, 'manifest.json'), manifest);

  const result = await coreSetup({
    installPlugin: false,
    populate: {
      '.obsidian/community-plugins.json': JSON.stringify([PLUGIN_ID]),
      [`.obsidian/plugins/${PLUGIN_ID}/main.js`]: await readFile(path.join(distDirectory, 'main.js'), 'utf-8'),
      [`.obsidian/plugins/${PLUGIN_ID}/manifest.json`]: manifest
    },
    transportOptions: {
      isObsidianAppVisible: false,
      pluginCoverageDirectory: coverageDirectory,
      shouldCollectPluginCoverage: true,
      type: 'obsidian-cdp'
    }
  });
  try {
    const answer = await result.transport.evaluate(
      `(async () => {
        for (let attempt = 0; attempt < 100 && !window.__obsidianIntegrationTesting?.fixtures?.coverageStartup; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return window.__obsidianIntegrationTesting.fixtures.coverageStartup.laterWork(1);
      })()`,
      { cwd: result.temporaryVault.path }
    );
    expect(answer).toContain('positive');
  } finally {
    await coreTeardown(result);
  }

  expect(await readdir(path.join(coverageDirectory, RAW_PLUGIN_COVERAGE_DIRECTORY_NAME))).not.toHaveLength(0);
  await generatePluginCoverageReport({
    outputDirectory: coverageDirectory,
    pluginDirectories: [distDirectory],
    projectRoot: fixtureRoot,
    reporters: ['json']
  });
  const report = JSON.parse(await readFile(path.join(coverageDirectory, 'coverage-final.json'), 'utf-8')) as IstanbulCoverageMapData;
  const file = Object.values(report).find((candidate) => candidate.path.endsWith(path.join('src', 'main.ts')));
  expect(file).toBeDefined();
  const counts = Object.fromEntries(Object.entries(file?.fnMap ?? {}).map(([id, mapping]) => [mapping.name, file?.f[id]]));
  expect(counts['startupWork']).toBe(1);
  expect(counts['laterWork']).toBe(1);
}, SETUP_TIMEOUT_IN_MILLISECONDS);
