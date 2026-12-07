/**
 * @file
 *
 * The Android leg of the failure artifacts (**L95**). The state dump reads the page through `evalInObsidian`, so it
 * goes over the Appium transport here rather than CDP, and its recorder (console messages, runtime errors, notices)
 * lives in the WebView page. The desktop suite (`failure-artifacts.integration.test.ts`) never reaches that path, so
 * this one writes the screenshot and every state file on a device and checks none of them came back as
 * `<file>.error.txt`.
 *
 * Runs in its own Vitest project (`integration-tests:android`) against a real emulator via Appium.
 */

import {
  mkdtemp,
  readdir,
  readFile,
  rm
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

import type { ObsidianTransport } from '../transport/transport.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { reloadPlugin } from '../plugin/plugin-lifecycle.ts';
import { getMostRecentRegisteredVault } from '../vault/registered-vaults.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { isPng } from './capture-screenshot.ts';
import { writeFailureArtifacts } from './failure-artifacts.ts';
import { startFailureStateRecorder } from './failure-state.ts';

/*
 * The same budget the other Android suites carry: emulator boot, the Appium session and the network-ready gate
 * (L45) all land in the first registration, and a one-core boot gets 600 s (L19).
 */
const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 840_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 180_000;
const PROBE_PLUGIN_ID = 'oit-state-probe';

const STATE_FILES = [
  'active-file.json',
  'active-note-frontmatter.json',
  'active-note.md',
  'console-messages.json',
  'dom.txt',
  'editor.json',
  'notices.json',
  `${PROBE_PLUGIN_ID}-data.json`,
  'runtime-errors.json',
  'tabs.json',
  'workspace.json'
];

const temporaryVault = new TemporaryVault();
let outputDirectory = '';

/*
 * The probe plugin throws from its own code. An error thrown from the test's own closure is muted on Android: the
 * closure runs as a WebDriver Execute Script, whose script Chromium treats as cross-origin, so the page's `error` event
 * carries only `Script error.` and no `error` object. A plugin's code is the page's own, which is the case that matters.
 * The test calls the method on the plugin instance, so the probe needs no global (L104).
 */
const PROBE_PLUGIN_MAIN = `const { Plugin } = require('obsidian');
class P extends Plugin {
  probeThrow() {
    setTimeout(() => {
      throw new Error('oit state probe runtime error');
    }, 0);
    Promise.reject(new Error('oit state probe rejection'));
  }
}
module.exports = P; exports.default = P;
`;

beforeAll(async () => {
  temporaryVault.populate({
    [`.obsidian/plugins/${PROBE_PLUGIN_ID}/main.js`]: PROBE_PLUGIN_MAIN,
    [`.obsidian/plugins/${PROBE_PLUGIN_ID}/manifest.json`]: JSON.stringify({
      author: 'obsidian-integration-testing',
      description: 'Dummy plugin for the Android failure state dump.',
      id: PROBE_PLUGIN_ID,
      isDesktopOnly: false,
      minAppVersion: '1.0.0',
      name: PROBE_PLUGIN_ID,
      version: '1.0.0'
    })
  });
  await temporaryVault.register();
  await reloadPlugin({ dataJsonText: '{"probe":true}', pluginId: PROBE_PLUGIN_ID, vaultPath: temporaryVault.path });
  outputDirectory = await mkdtemp(path.join(tmpdir(), 'oit-failure-state-android-'));
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
  await rm(outputDirectory, { force: true, recursive: true });
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

function getTransport(): ObsidianTransport {
  const registered = getMostRecentRegisteredVault();
  if (registered?.path !== temporaryVault.path) {
    throw new Error('The suite vault is not the most recently registered one.');
  }
  return registered.transport;
}

describe('failure state dump on Android', () => {
  it('writes the screenshot and every state file, none of them as an error file', async () => {
    const transport = getTransport();
    await startFailureStateRecorder({ transport, vaultPath: temporaryVault.path });

    await evalInObsidian({
      async callback({ app, lib, obsidianModule, probePluginId }): Promise<void> {
        const file = await app.vault.create('state-probe.md', '---\nprobe: yes\n---\nprobe body\n');
        await lib.waitUntil({
          message: 'the probe note frontmatter to be parsed',
          predicate: () => app.metadataCache.getFileCache(file)?.frontmatter !== undefined
        });
        await app.workspace.getLeaf(true).openFile(file);

        document.body.createEl('input', { cls: 'oit-state-probe-input', value: 'typed value' });
        document.body.createEl('input', { attr: { type: 'password' }, cls: 'oit-state-probe-password', value: 'secret-value' });

        console.warn('oit state probe message', { answer: 42 });
        new obsidianModule.Notice('oit state probe notice');
        const probeThrow = Reflect.get(app.plugins.getPlugin(probePluginId) ?? {}, 'probeThrow') as () => void;
        probeThrow();
        await new Promise((resolve) => {
          setTimeout(resolve, 500);
        });
      },
      input: { probePluginId: PROBE_PLUGIN_ID },
      vaultPath: temporaryVault.path
    });

    try {
      const result = await writeFailureArtifacts({
        baseName: 'android-state',
        outputDirectory,
        pluginId: PROBE_PLUGIN_ID,
        screencast: null,
        shouldCaptureScreenshot: true,
        transport,
        vaultPath: temporaryVault.path
      });

      expect(result.problems).toEqual([]);
      const screenshot = await readFile(result.screenshotPath ?? '');
      expect(isPng(new Uint8Array(screenshot))).toBe(true);

      const stateDirectory = path.join(outputDirectory, 'android-state-state');
      expect(result.stateDirectory).toBe(stateDirectory);
      const files = await readdir(stateDirectory);
      expect(files.filter((file) => file.endsWith('.error.txt'))).toEqual([]);
      expect([...files].sort()).toEqual([...STATE_FILES].sort());

      async function readState(fileName: string): Promise<string> {
        return await readFile(path.join(stateDirectory, fileName), 'utf-8');
      }

      const dom = await readState('dom.txt');
      expect(dom).toContain('typed value');
      expect(dom).not.toContain('secret-value');
      expect(dom).not.toContain('<script');

      expect(await readState('console-messages.json')).toContain('oit state probe message');
      const runtimeErrors = await readState('runtime-errors.json');
      expect(runtimeErrors).toContain('oit state probe runtime error');
      expect(runtimeErrors).toContain('oit state probe rejection');
      expect(await readState('notices.json')).toContain('oit state probe notice');
      expect(JSON.parse(await readState('active-file.json'))).toEqual({ activeFile: 'state-probe.md' });
      expect(await readState('active-note.md')).toBe('---\nprobe: yes\n---\nprobe body\n');
      expect(JSON.parse(await readState('active-note-frontmatter.json'))).toEqual({ frontmatter: { probe: 'yes' } });
      expect(await readState('editor.json')).toContain('probe body');
      expect(await readState('tabs.json')).toContain('state-probe');
      expect(await readState('workspace.json')).toContain('"main"');
      expect(await readState(`${PROBE_PLUGIN_ID}-data.json`)).toBe('{"probe":true}');
    } finally {
      await evalInObsidian({
        callback({ app }): void {
          for (const element of document.body.querySelectorAll('.oit-state-probe-input, .oit-state-probe-password')) {
            element.remove();
          }
          app.workspace.detachLeavesOfType('markdown');
        },
        vaultPath: temporaryVault.path
      });
    }
  }, TEST_TIMEOUT_IN_MILLISECONDS);
});
