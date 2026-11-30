/**
 * @file
 *
 * The pure half of the failure state dump: what the page answers when a failed test's state is read, the files that
 * answer becomes, and which plugin is under test.
 *
 * A failed test's screenshot shows what the window looked like, not why. The state dump writes, beside it, the DOM,
 * the console messages, runtime errors and notices recorded while the test ran, the active file, its text and
 * frontmatter, the editor, the tabs, the workspace layout and the plugin under test's `data.json`.
 *
 * Ported from the failure artifacts of [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) (1e1923c,
 * `src/artifacts/failure-artifacts.ts` and `src/dev/diagnostics.ts`), which is:
 *
 * Copyright (c) Christian B. B. Houmann. Licensed under the MIT License: permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT
 * WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
 *
 * Kept from it: the file set and names, the DOM snapshot's rules (the whole body, input values except passwords,
 * no scripts or styles, SVG contents dropped, one tag per line), the recorder's shape (console levels, `error` and
 * `unhandledrejection`, notices seen through a `MutationObserver` because plugins construct the `Notice` they
 * imported, a cap of 100 entries each), and an `.error.txt` file in place of a part that could not be read. Changed
 * for this harness: the page is read through `evalInObsidian`, so it works on Android as well as desktop; the whole
 * state is one evaluation with each part caught on its own; and the recorder is reset at the start of every test.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * How many entries of each kind the in-page recorder keeps; the oldest is dropped first.
 */
export const MAX_FAILURE_STATE_RECORDED_ENTRY_COUNT = 100;

const JSON_INDENT = 2;

/**
 * The names of the files a state dump writes. A part that could not be read is written as `<name>.error.txt`.
 */
export const FAILURE_STATE_FILE_NAMES = {
  activeFile: 'active-file.json',
  activeNote: 'active-note.md',
  activeNoteFrontmatter: 'active-note-frontmatter.json',
  consoleMessages: 'console-messages.json',
  dom: 'dom.txt',
  editor: 'editor.json',
  notices: 'notices.json',
  runtimeErrors: 'runtime-errors.json',
  tabs: 'tabs.json',
  workspace: 'workspace.json'
} as const;

/**
 * Parameters for {@link buildFailureStateFiles}.
 */
export interface BuildFailureStateFilesParams {
  /**
   * The plugin under test, or `null` when there is none.
   */
  readonly pluginId: null | string;

  /**
   * What the page answered.
   */
  readonly read: FailureStateRead;
}

/**
 * One console message the recorder saw.
 */
export interface FailureStateConsoleMessage {
  /**
   * When it was logged, in the page's milliseconds since the epoch.
   */
  readonly at: number;

  /**
   * The console method.
   */
  readonly level: string;

  /**
   * The arguments joined as one line of text.
   */
  readonly text: string;

  /**
   * The arguments, each copied through JSON when it can be and formatted as text when it cannot.
   */
  readonly values: readonly unknown[];
}

/**
 * The editor of the active file.
 */
export interface FailureStateEditor {
  /**
   * The file the editor shows, or `null` when it shows none.
   */
  readonly filePath: null | string;

  /**
   * The selections, each as an anchor and a head position.
   */
  readonly selections: readonly unknown[];

  /**
   * The editor's text.
   */
  readonly text: string;
}

/**
 * One file of a state dump.
 */
export interface FailureStateFile {
  /**
   * Its contents.
   */
  readonly content: string;

  /**
   * Its name inside the state directory.
   */
  readonly fileName: string;

  /**
   * Whether it records a part that could not be read.
   */
  readonly isError: boolean;
}

/**
 * One notice the recorder saw appear.
 */
export interface FailureStateNotice {
  /**
   * When it appeared, in the page's milliseconds since the epoch.
   */
  readonly at: number;

  /**
   * Its text.
   */
  readonly message: string;
}

/**
 * The notices of a state dump.
 */
export interface FailureStateNotices {
  /**
   * Every notice that appeared while the test ran, the hidden ones included.
   */
  readonly raised: readonly FailureStateNotice[];

  /**
   * The texts of the notices on screen when the state was read.
   */
  readonly visible: readonly string[];
}

/**
 * One part of the page's answer: its value, or why it could not be read.
 */
export type FailureStatePart<T> = FailureStatePartError | FailureStatePartValue<T>;

/**
 * A part of the page's answer that could not be read.
 */
export interface FailureStatePartError {
  /**
   * Why it could not be read.
   */
  readonly error: string;
}

/**
 * A part of the page's answer that was read.
 */
export interface FailureStatePartValue<T> {
  /**
   * What was read.
   */
  readonly value: T;
}

/**
 * The plugin under test's `data.json`.
 */
export interface FailureStatePluginData {
  /**
   * Where it was looked for, vault-relative.
   */
  readonly path: string;

  /**
   * Its text, or `null` when there is no such file.
   */
  readonly text: null | string;
}

/**
 * What the page answers when a failed test's state is read.
 */
export interface FailureStateRead {
  /**
   * The active file's vault path, or `null` when no file is active.
   */
  readonly activeFile: FailureStatePart<null | string>;

  /**
   * The active Markdown file's text, or `null` when the active file is not Markdown or there is none.
   */
  readonly activeNote: FailureStatePart<null | string>;

  /**
   * The active Markdown file's frontmatter as the metadata cache parsed it, or `null` when it has none.
   */
  readonly activeNoteFrontmatter: FailureStatePart<unknown>;

  /**
   * The console messages recorded while the test ran.
   */
  readonly consoleMessages: FailureStatePart<readonly FailureStateConsoleMessage[]>;

  /**
   * The body's HTML, one tag per line.
   */
  readonly dom: FailureStatePart<string>;

  /**
   * The active editor, or `null` when there is none.
   */
  readonly editor: FailureStatePart<FailureStateEditor | null>;

  /**
   * The notices.
   */
  readonly notices: FailureStatePart<FailureStateNotices>;

  /**
   * The plugin under test's `data.json`, or `null` when no plugin is under test.
   */
  readonly pluginData: FailureStatePart<FailureStatePluginData> | null;

  /**
   * The runtime errors recorded while the test ran.
   */
  readonly runtimeErrors: FailureStatePart<readonly FailureStateRuntimeError[]>;

  /**
   * Every leaf of the workspace.
   */
  readonly tabs: FailureStatePart<readonly unknown[]>;

  /**
   * The workspace layout, as `Workspace.getLayout` returns it.
   */
  readonly workspace: FailureStatePart<unknown>;
}

/**
 * One runtime error the recorder saw.
 */
export interface FailureStateRuntimeError {
  /**
   * When it was raised, in the page's milliseconds since the epoch.
   */
  readonly at: number;

  /**
   * Its message.
   */
  readonly message: string;

  /**
   * Whether it came from an `error` or an `unhandledrejection` event.
   */
  readonly source: 'error' | 'unhandledrejection';

  /**
   * Its stack, or `null` when it had none.
   */
  readonly stack: null | string;
}

/**
 * The plugin id field of a `manifest.json`, before it is known to hold a string.
 */
interface ManifestIdShape {
  readonly id?: unknown;
}

/**
 * Builds the name of the state dump's directory.
 *
 * @param baseName - The base name the failed test's artifacts share.
 * @returns `<baseName>-state`.
 */
export function buildFailureStateDirectoryName(baseName: string): string {
  return `${baseName}-state`;
}

/**
 * Turns the page's answer into the files of a state dump.
 *
 * A part that could not be read becomes `<name>.error.txt`. The active note and its frontmatter are written only when
 * a Markdown file is active, and the plugin data only when a plugin is under test; its file is `<pluginId>-data.json`,
 * holding the file's text exactly as it is on disk.
 *
 * @param params - The page's answer and the plugin under test.
 * @returns The files, in a stable order.
 */
export function buildFailureStateFiles(params: BuildFailureStateFilesParams): FailureStateFile[] {
  const { pluginId, read } = params;
  const files: FailureStateFile[] = [];

  addPart(files, FAILURE_STATE_FILE_NAMES.dom, read.dom, (dom) => dom);
  addPart(files, FAILURE_STATE_FILE_NAMES.consoleMessages, read.consoleMessages, toJson);
  addPart(files, FAILURE_STATE_FILE_NAMES.runtimeErrors, read.runtimeErrors, toJson);
  addPart(files, FAILURE_STATE_FILE_NAMES.notices, read.notices, toJson);
  addPart(files, FAILURE_STATE_FILE_NAMES.activeFile, read.activeFile, (activeFile) => toJson({ activeFile }));

  const hasActiveNote = 'error' in read.activeNote || read.activeNote.value !== null;
  if (hasActiveNote) {
    addPart(files, FAILURE_STATE_FILE_NAMES.activeNote, read.activeNote, String);
    addPart(files, FAILURE_STATE_FILE_NAMES.activeNoteFrontmatter, read.activeNoteFrontmatter, (frontmatter) => toJson({ frontmatter }));
  }

  addPart(files, FAILURE_STATE_FILE_NAMES.editor, read.editor, toJson);
  addPart(files, FAILURE_STATE_FILE_NAMES.tabs, read.tabs, toJson);
  addPart(files, FAILURE_STATE_FILE_NAMES.workspace, read.workspace, toJson);

  if (pluginId !== null && read.pluginData !== null) {
    const fileName = buildPluginDataFileName(pluginId);
    if ('error' in read.pluginData) {
      files.push({ content: `${read.pluginData.error}\n`, fileName: `${fileName}.error.txt`, isError: true });
    } else if (read.pluginData.value.text === null) {
      files.push({
        content: `The plugin has no data.json at ${read.pluginData.value.path}.\n`,
        fileName: `${fileName}.error.txt`,
        isError: true
      });
    } else {
      files.push({ content: read.pluginData.value.text, fileName, isError: false });
    }
  }

  return files;
}

/**
 * Builds the file name of the plugin's `data.json` copy, with any character Windows refuses replaced.
 *
 * @param pluginId - The plugin's id.
 * @returns `<pluginId>-data.json`.
 */
export function buildPluginDataFileName(pluginId: string): string {
  // eslint-disable-next-line no-control-regex -- Control characters are not allowed in Windows file names.
  return `${pluginId.replaceAll(/[\u{0}-\u{1F}<>:"/\\|?*]+/gu, '-')}-data.json`;
}

/**
 * Reads the id of the plugin a project builds from the `manifest.json` at its root.
 *
 * @param projectRoot - The project root.
 * @returns The id, or `null` when there is no readable manifest or it has no string id.
 */
export async function readPluginUnderTestId(projectRoot: string): Promise<null | string> {
  let text: string;
  try {
    text = await readFile(path.join(projectRoot, 'manifest.json'), 'utf-8');
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse(text) as ManifestIdShape;
    return typeof manifest.id === 'string' && manifest.id !== '' ? manifest.id : null;
  } catch {
    return null;
  }
}

function addPart<T>(files: FailureStateFile[], fileName: string, part: FailureStatePart<T>, format: (value: T) => string): void {
  if ('error' in part) {
    files.push({ content: `${part.error}\n`, fileName: `${fileName}.error.txt`, isError: true });
    return;
  }
  files.push({ content: format(part.value), fileName, isError: false });
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, JSON_INDENT) ?? 'null'}\n`;
}
