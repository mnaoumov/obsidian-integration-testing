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
import { getMostRecentRegisteredVault } from '../vault/registered-vaults.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { isPng } from './capture-screenshot.ts';
import {
  startFailureScreencast,
  writeFailureArtifacts
} from './failure-artifacts.ts';
import { startFailureStateRecorder } from './failure-state.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 60_000;
const KEPT_FRAME_COUNT = 3;
const CHURN_DURATION_IN_MILLISECONDS = 1500;

interface FramesIndex {
  readonly framesKept: number;
  readonly index: readonly FramesIndexEntry[];
}

interface FramesIndexEntry {
  readonly file: string;
}

const temporaryVault = new TemporaryVault();
let outputDirectory = '';

beforeAll(async () => {
  await temporaryVault.register();
  outputDirectory = await mkdtemp(path.join(tmpdir(), 'oit-failure-artifacts-'));
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
  await rm(outputDirectory, { force: true, recursive: true });
});

function checkIsJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
}

async function churnThePage(): Promise<void> {
  await evalInObsidian({
    callback: async ({ durationInMilliseconds }) => {
      const element = document.body.createDiv({ cls: 'oit-failure-artifacts-churn' });
      const startedAt = Date.now();
      while (Date.now() - startedAt < durationInMilliseconds) {
        element.setText(String(Date.now()));
        await new Promise((resolve) => {
          setTimeout(resolve, 30);
        });
      }
      element.remove();
    },
    input: { durationInMilliseconds: CHURN_DURATION_IN_MILLISECONDS },
    vaultPath: temporaryVault.path
  });
}

function getTransport(): ObsidianTransport {
  const registered = getMostRecentRegisteredVault();
  if (registered?.path !== temporaryVault.path) {
    throw new Error('The suite vault is not the most recently registered one.');
  }
  return registered.transport;
}

describe('failure artifacts integration', () => {
  it('keeps only the most recent screencast frames, each a JPEG', async () => {
    const transport = getTransport();
    const recording = await startFailureScreencast({ frameCount: KEPT_FRAME_COUNT, transport, vaultPath: temporaryVault.path });
    expect(recording).not.toBeNull();
    await churnThePage();
    const frames = await recording?.stop() ?? [];

    expect(frames.length).toBeGreaterThan(0);
    expect(frames.length).toBeLessThanOrEqual(KEPT_FRAME_COUNT);
    expect(recording?.totalFrameCount()).toBeGreaterThan(KEPT_FRAME_COUNT);
    for (const frame of frames) {
      expect(checkIsJpeg(frame.data)).toBe(true);
    }

    // Stopping twice is safe, and a stopped recording sends nothing more.
    const countAfterStop = recording?.totalFrameCount();
    await churnThePage();
    await recording?.stop();
    expect(recording?.totalFrameCount()).toBe(countAfterStop);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('writes the screenshot and the kept frames with their index', async () => {
    const transport = getTransport();
    const recording = await startFailureScreencast({ frameCount: KEPT_FRAME_COUNT, transport, vaultPath: temporaryVault.path });
    try {
      await churnThePage();
      const result = await writeFailureArtifacts({
        baseName: 'writes-both',
        outputDirectory,
        screencast: recording,
        shouldCaptureScreenshot: true,
        shouldCaptureState: false,
        transport,
        vaultPath: temporaryVault.path
      });

      expect(result.problems).toEqual([]);
      expect(result.screenshotPath).toBe(path.join(outputDirectory, 'writes-both.png'));
      const screenshot = await readFile(result.screenshotPath ?? '');
      expect(isPng(new Uint8Array(screenshot))).toBe(true);

      expect(result.framesDirectory).toBe(path.join(outputDirectory, 'writes-both-frames'));
      const files = await readdir(result.framesDirectory ?? '');
      expect(files).toContain('frames.json');
      expect(files.filter((file) => file.endsWith('.jpg'))).toHaveLength(result.frameCount);
      const indexText = await readFile(path.join(result.framesDirectory ?? '', 'frames.json'), 'utf-8');
      const index = JSON.parse(indexText) as FramesIndex;
      expect(index.framesKept).toBe(result.frameCount);
      expect(index.index[0]?.file).toBe('frame-0001.jpg');
    } finally {
      await recording?.stop();
    }
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('reports a transport that cannot capture instead of throwing', async () => {
    // Only `captureScreenshot` is read, so a transport without it is all this case needs.
    const withoutCapture = { isMobile: false } as ObsidianTransport;
    const result = await writeFailureArtifacts({
      baseName: 'no-capture',
      outputDirectory,
      screencast: null,
      shouldCaptureScreenshot: true,
      shouldCaptureState: false,
      transport: withoutCapture,
      vaultPath: temporaryVault.path
    });
    expect(result.screenshotPath).toBeNull();
    expect(result.problems).toEqual(['screenshot: the transport cannot capture screenshots']);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('records through a console method a plugin patched first, without hiding the patch', async () => {
    const transport = getTransport();
    await evalInObsidian({
      callback({ fixtures }): void {
        const pageState = Reflect.get(Reflect.get(globalThis, '__obsidianIntegrationTesting') as object, 'state') as object;
        // Without its state on the page, the next start installs a new recorder over the patch below.
        Reflect.deleteProperty(pageState, 'failureState');
        const original = console.error;
        const calls: unknown[] = [];
        function patchedError(...values: unknown[]): void {
          calls.push(...values);
        }
        console.error = Object.assign(patchedError, { patchMarker: true });
        Object.assign(fixtures, {
          patchedConsoleCalls: calls,
          restoreConsoleError(): void {
            console.error = original;
            Reflect.deleteProperty(pageState, 'failureState');
          }
        });
      },
      vaultPath: temporaryVault.path
    });
    await startFailureStateRecorder({ transport, vaultPath: temporaryVault.path });

    const seen = await evalInObsidian({
      callback({ fixtures }): unknown {
        try {
          console.error('oit patched console message');
          const pageState = Reflect.get(Reflect.get(globalThis, '__obsidianIntegrationTesting') as object, 'state') as object;
          return {
            calls: Reflect.get(fixtures, 'patchedConsoleCalls'),
            isMarkerVisible: Object.hasOwn(console.error, 'patchMarker'),
            isRecorded: (JSON.stringify(Reflect.get(pageState, 'failureState')) ?? '').includes('oit patched console message'),
            name: console.error.name
          };
        } finally {
          (Reflect.get(fixtures, 'restoreConsoleError') as () => void)();
        }
      },
      vaultPath: temporaryVault.path
    });

    expect(seen).toEqual({
      calls: ['oit patched console message'],
      isMarkerVisible: true,
      isRecorded: true,
      name: 'patchedError'
    });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('writes the state dump: DOM, console, errors, notices, note, editor, tabs, layout and plugin data', async () => {
    const transport = getTransport();
    await startFailureStateRecorder({ transport, vaultPath: temporaryVault.path });

    await evalInObsidian({
      async callback({ app, lib, obsidianModule }): Promise<void> {
        const dataDirectory = `${app.vault.configDir}/plugins/oit-state-probe`;
        if (!await app.vault.adapter.exists(dataDirectory)) {
          await app.vault.adapter.mkdir(dataDirectory);
        }
        await app.vault.adapter.write(`${dataDirectory}/data.json`, '{"probe":true}');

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
        setTimeout(() => {
          throw new Error('oit state probe runtime error');
        }, 0);
        // eslint-disable-next-line @typescript-eslint/no-floating-promises -- Left unhandled on purpose, for the recorder to see.
        Promise.reject(new Error('oit state probe rejection'));
        await new Promise((resolve) => {
          setTimeout(resolve, 200);
        });
      },
      vaultPath: temporaryVault.path
    });

    try {
      const result = await writeFailureArtifacts({
        baseName: 'writes-state',
        outputDirectory,
        pluginId: 'oit-state-probe',
        screencast: null,
        shouldCaptureScreenshot: false,
        transport,
        vaultPath: temporaryVault.path
      });

      expect(result.problems).toEqual([]);
      const stateDirectory = path.join(outputDirectory, 'writes-state-state');
      expect(result.stateDirectory).toBe(stateDirectory);
      const files = await readdir(stateDirectory);
      expect(files).toHaveLength(11);
      expect(files).toEqual(expect.arrayContaining([
        'active-file.json',
        'active-note-frontmatter.json',
        'active-note.md',
        'console-messages.json',
        'dom.txt',
        'editor.json',
        'notices.json',
        'oit-state-probe-data.json',
        'runtime-errors.json',
        'tabs.json',
        'workspace.json'
      ]));
      expect(result.stateFileCount).toBe(files.length);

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
      expect(await readState('oit-state-probe-data.json')).toBe('{"probe":true}');

      // A new test starts with an empty recorder.
      await startFailureStateRecorder({ transport, vaultPath: temporaryVault.path });
      const afterReset = await writeFailureArtifacts({
        baseName: 'after-reset',
        outputDirectory,
        pluginId: null,
        screencast: null,
        shouldCaptureScreenshot: false,
        transport,
        vaultPath: temporaryVault.path
      });
      expect(afterReset.problems).toEqual([]);
      const resetMessages = await readFile(path.join(outputDirectory, 'after-reset-state', 'console-messages.json'), 'utf-8');
      expect(resetMessages).not.toContain('oit state probe message');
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
