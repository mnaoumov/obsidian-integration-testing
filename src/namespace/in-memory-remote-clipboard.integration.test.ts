/**
 * @file
 *
 * Proves `lib.useInMemoryClipboard` replaces `electron.remote.clipboard`, the clipboard Obsidian pastes images
 * and files through, by driving Obsidian's own paste code (AGENTS.md L92).
 *
 * Electron 44 replaced that clipboard's synchronous methods with promise-based ones, so both kinds of shell
 * matter. The first case runs on the locally installed shell. The second pins Obsidian 1.15.1 (Electron 43),
 * which may download a whole installer, so it is opt-in via `OBSIDIAN_TEST_ELECTRON_43_CLIPBOARD=1`.
 */

import {
  mkdtemp,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { CdpConnection } from '../desktop/connect-to-cdp.ts';

import { connectToCdp } from '../desktop/connect-to-cdp.ts';

const LAUNCH_TIMEOUT_IN_MILLISECONDS = 1_800_000;

const ELECTRON_43_OBSIDIAN_VERSION = '1.15.1';

const FILE_CONTENT = 'copied in the file manager';

// The name has a space and a non-ASCII letter, which the file URL encodes and the Windows file name does not.
const FILE_NAME = 'copied é.txt';

// A 1x1 PNG.
const PNG_IN_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * The part of Obsidian's clipboard manager that pastes the file or image the system clipboard holds.
 */
interface ClipboardManagerLike {
  readonly insertNativeClipboardFile: () => Promise<void>;
}

/**
 * The part of a Markdown view's source mode the tests reach.
 */
interface EditModeLike {
  readonly clipboardManager: ClipboardManagerLike;
}

/**
 * The part of `require('electron')` the tests call.
 */
interface ElectronLike {
  readonly nativeImage: NativeImageModuleLike;
  readonly remote: RemoteLike;
}

/**
 * The options of a `Blob`.
 */
interface MainBlobOptions {
  readonly type: string;
}

/**
 * The part of a main-process module the tests call: `buffer` has `Blob`, and `electron` has `ClipboardItem` from
 * Electron 44.
 */
interface MainModuleLike {
  readonly Blob: new (parts: readonly Uint8Array[], options: MainBlobOptions) => unknown;
  readonly ClipboardItem?: new (items: Record<string, unknown>) => unknown;
}

/**
 * The part of Electron's `NativeImage` the tests call.
 */
interface NativeImageLike {
  readonly toPNG: () => Uint8Array;
}

/**
 * The part of Electron's `nativeImage` module the tests call.
 */
interface NativeImageModuleLike {
  readonly createFromBuffer: (buffer: Buffer) => NativeImageLike;
}

/**
 * The part of `electron.remote.app` the tests call.
 */
interface RemoteAppLike {
  readonly getVersion: () => string;
}

/**
 * The part of `electron.remote.clipboard` the tests call.
 */
interface RemoteClipboardLike {
  readonly write: (items: readonly unknown[]) => unknown;
  readonly writeImage: (image: NativeImageLike) => unknown;
}

/**
 * The part of `electron.remote` the tests call.
 */
interface RemoteLike {
  readonly app: RemoteAppLike;
  readonly clipboard: RemoteClipboardLike;
  readonly require: (id: string) => MainModuleLike;
}

const CASES = [
  { isEnabled: true, name: 'on the installed shell', options: {} },
  {
    isEnabled: process.env['OBSIDIAN_TEST_ELECTRON_43_CLIPBOARD'] === '1',
    name: `on Obsidian ${ELECTRON_43_OBSIDIAN_VERSION} (Electron 43)`,
    options: { obsidianInstallerVersion: ELECTRON_43_OBSIDIAN_VERSION, obsidianVersion: ELECTRON_43_OBSIDIAN_VERSION }
  }
];

describe.for(CASES.filter(({ isEnabled }) => isEnabled))('useInMemoryClipboard and electron.remote.clipboard $name', ({ options }) => {
  let connection: CdpConnection;
  let filePath: string;
  let sourceDirectory: string;

  beforeAll(async () => {
    sourceDirectory = await mkdtemp(join(tmpdir(), 'in-memory-remote-clipboard-'));
    filePath = join(sourceDirectory, FILE_NAME);
    await writeFile(filePath, FILE_CONTENT);
    connection = await connectToCdp({ ...options, isObsidianAppVisible: false });
  }, LAUNCH_TIMEOUT_IN_MILLISECONDS);

  afterAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A failed launch leaves it unset.
    await connection?.dispose();
    await rm(sourceDirectory, { force: true, recursive: true });
  }, LAUNCH_TIMEOUT_IN_MILLISECONDS);

  afterEach(async () => {
    await connection.evalInObsidian({
      callback({ lib: { getInMemoryClipboard } }): void {
        getInMemoryClipboard()?.restore();
      }
    });
  });

  it('should paste a seeded image into a note', async () => {
    const result = await connection.evalInObsidian({
      async callback({ app, lib: { useInMemoryClipboard, waitUntil }, obsidianModule, pngInBase64 }) {
        const note = await app.vault.create('paste-image.md', '');
        await app.workspace.getLeaf().openFile(note);
        const clipboard = useInMemoryClipboard({ pngImage: Uint8Array.from(atob(pngInBase64), (char) => char.codePointAt(0) ?? 0) });
        const view = app.workspace.getActiveViewOfType(obsidianModule.MarkdownView);
        await (Reflect.get(view ?? {}, 'editMode') as EditModeLike).clipboardManager.insertNativeClipboardFile();
        await waitUntil({
          message: 'the image to be saved and linked',
          predicate: () => app.vault.getFiles().some((file) => file.extension === 'png') && view?.editor.getValue() !== ''
        });
        const image = app.vault.getFiles().find((file) => file.extension === 'png');
        return {
          imageSignature: image ? [...new Uint8Array(await app.vault.readBinary(image)).slice(0, 4)] : null,
          isElectronRemoteClipboardReplaced: clipboard.isElectronRemoteClipboardReplaced,
          noteText: view?.editor.getValue()
        };
      },
      input: { pngInBase64: PNG_IN_BASE64 }
    });

    expect(result.isElectronRemoteClipboardReplaced).toBe(true);
    expect(result.noteText).toMatch(/^!\[\[Pasted image \d+\.png\]\]/);
    expect(result.imageSignature).toEqual([0x89, 0x50, 0x4E, 0x47]);
  });

  it('should paste a seeded file into a note', async () => {
    const result = await connection.evalInObsidian({
      async callback({ app, fileName, lib: { useInMemoryClipboard, waitUntil }, obsidianModule, seededFilePath }) {
        const note = await app.vault.create('paste-file.md', '');
        await app.workspace.getLeaf().openFile(note);
        useInMemoryClipboard({ filePath: seededFilePath });
        const view = app.workspace.getActiveViewOfType(obsidianModule.MarkdownView);
        await (Reflect.get(view ?? {}, 'editMode') as EditModeLike).clipboardManager.insertNativeClipboardFile();
        await waitUntil({
          message: 'the file to be saved and linked',
          predicate: () => app.vault.getFileByPath(fileName) !== null && view?.editor.getValue() !== ''
        });
        const file = app.vault.getFileByPath(fileName);
        return {
          content: file ? await app.vault.adapter.read(file.path) : null,
          noteText: view?.editor.getValue()
        };
      },
      input: { fileName: FILE_NAME, seededFilePath: filePath }
    });

    expect(result.content).toBe(FILE_CONTENT);
    expect(result.noteText).toContain(FILE_NAME);
  });

  it('should keep an image written the way Obsidian copies one', async () => {
    const result = await connection.evalInObsidian({
      async callback({ lib: { useInMemoryClipboard }, pngInBase64 }) {
        const electron = Reflect.get(globalThis as object, 'electron') as ElectronLike;
        const clipboard = useInMemoryClipboard({ text: 'seed' });
        const { remote } = electron;
        const image = electron.nativeImage.createFromBuffer(globalThis.Buffer.from(pngInBase64, 'base64'));
        const { ClipboardItem: MainClipboardItem } = remote.require('electron');
        // Electron 44 and later have `ClipboardItem` in the main process, and Obsidian writes one made there.
        if (MainClipboardItem) {
          const { Blob: MainBlob } = remote.require('node:buffer');
          await remote.clipboard.write([new MainClipboardItem({ 'image/png': new MainBlob([image.toPNG()], { type: 'image/png' }) })]);
        } else {
          await remote.clipboard.writeImage(image);
        }
        const [item] = await navigator.clipboard.read();
        return {
          imageSignature: [...(clipboard.pngImage ?? [])].slice(0, 4),
          navigatorTypes: item ? [...item.types] : null,
          text: clipboard.text
        };
      },
      input: { pngInBase64: PNG_IN_BASE64 }
    });

    expect(result).toEqual({
      imageSignature: [0x89, 0x50, 0x4E, 0x47],
      navigatorTypes: ['image/png'],
      text: ''
    });
  });

  it('should drop the seeded image and file when text is written', async () => {
    const result = await connection.evalInObsidian({
      async callback({ lib: { useInMemoryClipboard }, seededFilePath }) {
        const clipboard = useInMemoryClipboard({ filePath: seededFilePath, pngImage: new Uint8Array([1]) });
        const seeded = { filePath: clipboard.filePath, pngImage: [...(clipboard.pngImage ?? [])] };
        await navigator.clipboard.writeText('text');
        return { filePath: clipboard.filePath, pngImage: clipboard.pngImage, seeded, text: clipboard.text };
      },
      input: { seededFilePath: filePath }
    });

    expect(result).toEqual({
      filePath: null,
      pngImage: null,
      seeded: { filePath, pngImage: [1] },
      text: 'text'
    });
  });

  it('should keep the rest of electron.remote working, and put the original back on restore', async () => {
    const result = await connection.evalInObsidian({
      callback({ lib: { useInMemoryClipboard } }) {
        const electron = Reflect.get(globalThis as object, 'electron') as ElectronLike;
        const originalRemote = electron.remote;
        const clipboard = useInMemoryClipboard();
        const isReplaced = electron.remote !== originalRemote;
        const version = electron.remote.app.getVersion();
        clipboard.restore();
        return {
          isOriginalBack: electron.remote === originalRemote,
          isReplaced,
          isVersionSame: version === originalRemote.app.getVersion()
        };
      }
    });

    expect(result).toEqual({ isOriginalBack: true, isReplaced: true, isVersionSame: true });
  });
});
