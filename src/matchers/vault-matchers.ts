/**
 * @file
 *
 * Matchers for vault state, for Vitest and Jest alike: `expect(vault).toHaveFile(path)`, `toHaveNote`,
 * `toHaveFrontmatter`, `toHaveActiveFile` and the rest. Each one reads the live state through `evalInObsidian` and,
 * when it fails, shows the state it found.
 *
 * The object here names no test framework. `obsidian-integration-testing/vitest-matchers` and
 * `obsidian-integration-testing/jest-matchers` register it with `expect.extend` and declare the matchers on each
 * framework's `Matchers` interface.
 *
 * Ported from the matchers of [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) (1e1923c,
 * `src/matchers.ts`), which is:
 *
 * Copyright (c) Christian B. B. Houmann. Licensed under the MIT License: permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT
 * WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
 *
 * Kept from it: the eleven matcher names and what each one asserts, and the `toHaveNote` expectation shape
 * (`frontmatter`, `body`, `bodyIncludes`). Changed for this harness: the received value is the vault (a
 * `TemporaryVault`, or `{ path, transport? }`) rather than a CLI client, so the plugin id moved into
 * `toHavePluginData`'s arguments; every read goes through `evalInObsidian`, so the matchers work on Android as well as
 * desktop; frontmatter is split and parsed in the page with Obsidian's own `getFrontMatterInfo` and `parseYaml`;
 * values are compared with the framework's `equals`, so asymmetric matchers such as `expect.any(String)` work inside
 * an expected frontmatter; `toHaveJsonFile` takes an optional expected value; every failure message shows the state
 * that was found: the missing file's folder, the open tabs, the commands of the same plugin, the workspace tree; and
 * a content matcher on a path that is not a file, or on frontmatter that does not parse, throws rather than failing,
 * so `.not` cannot pass on it (in the source it did).
 */

import type { ObsidianTransport } from '../transport/transport.ts';
import type {
  VaultActiveFileState,
  VaultCommandState,
  VaultEditorState,
  VaultFileState,
  VaultNoteState,
  VaultPluginDataState,
  VaultTabState,
  VaultWorkspaceNode
} from './vault-state.ts';

import {
  readActiveFileState,
  readCommandState,
  readEditorState,
  readNoteState,
  readPluginDataState,
  readTabsState,
  readWorkspaceState
} from './vault-state.ts';

/**
 * A text longer than this is cut in a failure message.
 */
export const MAX_VAULT_MATCHER_PREVIEW_LENGTH = 2000;

/**
 * Parameters for {@link buildFrontmatterResult}.
 */
export type BuildFrontmatterResultParams = NoteStateResultParams<null | Record<string, unknown>>;

/**
 * Parameters for {@link buildJsonFileResult}.
 */
export interface BuildJsonFileResultParams {
  /**
   * The matcher context.
   */
  readonly context: VaultMatcherContext;

  /**
   * The expected value, read only when {@link BuildJsonFileResultParams.hasExpected} is set.
   */
  readonly expected: unknown;

  /**
   * Whether a value was expected.
   */
  readonly hasExpected: boolean;

  /**
   * The state read.
   */
  readonly state: VaultFileState;
}

/**
 * Parameters for {@link buildNoteResult}.
 */
export type BuildNoteResultParams = NoteStateResultParams<NoteExpectation>;

/**
 * Parameters for {@link buildOpenTabResult}.
 */
export interface BuildOpenTabResultParams {
  /**
   * The open tabs.
   */
  readonly tabs: readonly VaultTabState[];

  /**
   * The title.
   */
  readonly title: string;

  /**
   * The view type, if one is required.
   */
  readonly viewType: string | undefined;
}

/**
 * Parameters for {@link buildPluginDataResult}.
 */
export interface BuildPluginDataResultParams {
  /**
   * The matcher context.
   */
  readonly context: VaultMatcherContext;

  /**
   * The expected data.
   */
  readonly expected: unknown;

  /**
   * The plugin id.
   */
  readonly pluginId: string;

  /**
   * The state read.
   */
  readonly state: VaultPluginDataState;
}

/**
 * What `toHaveNote` expects of a note. Every field given must match; a note with none given only has to be a file.
 */
export interface NoteExpectation {
  /**
   * The exact text after the frontmatter block.
   */
  readonly body?: string;

  /**
   * Text the body must contain.
   */
  readonly bodyIncludes?: string;

  /**
   * The whole frontmatter, compared with the framework's `equals` (so asymmetric matchers work), or `null` for a
   * note without frontmatter.
   */
  readonly frontmatter?: null | Record<string, unknown>;
}

/**
 * The parameters {@link buildFrontmatterResult} and {@link buildNoteResult} share.
 */
export interface NoteStateResultParams<Expected> {
  /**
   * The matcher context.
   */
  readonly context: VaultMatcherContext;

  /**
   * What is expected.
   */
  readonly expected: Expected;

  /**
   * The state read.
   */
  readonly state: VaultNoteState;
}

/**
 * The matchers, as a consumer calls them. Every one is asynchronous, so it is awaited:
 * `await expect(vault).toHaveFile('note.md')`.
 */
export interface ObsidianVaultMatchers {
  /**
   * Asserts the active file, by vault-relative path, or that no file is active when `path` is `null`.
   *
   * @param path - The expected active file.
   */
  readonly toHaveActiveFile: (path: null | string) => Promise<void>;

  /**
   * Asserts that a command is registered.
   *
   * @param commandId - The full command id, `<plugin id>:<command id>` for a plugin command.
   */
  readonly toHaveCommand: (commandId: string) => Promise<void>;

  /**
   * Asserts that the active editor's text contains `needle`.
   *
   * @param needle - The text to find.
   */
  readonly toHaveEditorTextContaining: (needle: string) => Promise<void>;

  /**
   * Asserts that a vault path exists, as a file or a folder.
   *
   * @param path - The vault-relative path.
   */
  readonly toHaveFile: (path: string) => Promise<void>;

  /**
   * Asserts that a file exists and its text contains `needle`.
   *
   * @param path - The vault-relative path.
   * @param needle - The text to find.
   */
  readonly toHaveFileContaining: (path: string, needle: string) => Promise<void>;

  /**
   * Asserts a note's whole frontmatter.
   *
   * @param path - The vault-relative path.
   * @param expected - The frontmatter, or `null` for none.
   */
  readonly toHaveFrontmatter: (path: string, expected: null | Record<string, unknown>) => Promise<void>;

  /**
   * Asserts that a file holds valid JSON, and, when `expected` is given, equal to it.
   *
   * @param path - The vault-relative path.
   * @param expected - The parsed value it must equal.
   */
  readonly toHaveJsonFile: (path: string, expected?: unknown) => Promise<void>;

  /**
   * Asserts a note's frontmatter and body.
   *
   * @param path - The vault-relative path.
   * @param expected - What the note must hold.
   */
  readonly toHaveNote: (path: string, expected: NoteExpectation) => Promise<void>;

  /**
   * Asserts that a tab with this title is open, of this view type when one is given.
   *
   * @param title - The tab title.
   * @param viewType - The view type.
   */
  readonly toHaveOpenTab: (title: string, viewType?: string) => Promise<void>;

  /**
   * Asserts a plugin's `data.json`, parsed; `null` means there is none.
   *
   * @param pluginId - The plugin id.
   * @param expected - The data.
   */
  readonly toHavePluginData: (pluginId: string, expected: unknown) => Promise<void>;

  /**
   * Asserts that the workspace tree has a node with this label: `main`, `left` or `right` for a root split, `split`
   * or `tabs` for another parent, the tab title for a leaf.
   *
   * @param label - The node label.
   */
  readonly toHaveWorkspaceNode: (label: string) => Promise<void>;
}

/**
 * The vault a matcher reads, resolved from the received value.
 */
export interface ResolvedVaultMatcherTarget {
  /**
   * The transport, else the ambient one.
   */
  readonly transport?: ObsidianTransport | undefined;

  /**
   * The vault's path on the host.
   */
  readonly vaultPath: string;
}

/**
 * What the matchers need of the framework's matcher context. Vitest's and Jest's both provide it.
 */
export interface VaultMatcherContext {
  /**
   * The framework's deep equality, which understands asymmetric matchers.
   *
   * @param actual - The actual value.
   * @param expected - The expected value.
   * @returns Whether they are equal.
   */
  readonly equals: (actual: unknown, expected: unknown) => boolean;

  /**
   * Whether the assertion is negated with `.not`.
   */
  readonly isNot?: boolean | undefined;
}

/**
 * What a matcher returns to the framework.
 */
export interface VaultMatcherResult {
  /**
   * Set when the state could not be checked at all: a content matcher on a path that is not a file, or frontmatter
   * that does not parse. The matchers then throw the message, so `.not` fails too.
   */
  readonly isPreconditionFailure?: true;

  /**
   * The message for whichever way the assertion failed.
   *
   * @returns The message.
   */
  readonly message: () => string;

  /**
   * Whether the state matched.
   */
  readonly pass: boolean;
}

/**
 * The value under test: the vault, as a `TemporaryVault` or any object naming its path, with the transport to read
 * it through when it is not the ambient one.
 */
export interface VaultMatcherTarget {
  /**
   * The vault's path on the host.
   */
  readonly path: string;

  /**
   * The transport driving the vault's window, else the ambient one.
   */
  readonly transport?: ObsidianTransport | undefined;
}

/**
 * Builds the result of `toHaveActiveFile`.
 *
 * @param state - The state read.
 * @param expectedPath - The expected active file.
 * @returns The result.
 */
export function buildActiveFileResult(state: VaultActiveFileState, expectedPath: null | string): VaultMatcherResult {
  const isPass = state.path === expectedPath;
  const expected = expectedPath === null ? 'no active file' : `the active file to be ${quote(expectedPath)}`;
  return {
    message: () =>
      isPass
        ? (expectedPath === null ? 'Expected a file to be active, but none is.' : `Expected the active file not to be ${quote(expectedPath)}, but it is.`)
        : `Expected ${expected}, but ${state.path === null ? 'no file is active' : `the active file is ${quote(state.path)}`}.\nOpen files: ${listOrNone(state.openFilePaths)}.`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveCommand`.
 *
 * @param state - The state read.
 * @param commandId - The command id.
 * @returns The result.
 */
export function buildCommandResult(state: VaultCommandState, commandId: string): VaultMatcherResult {
  const isPass = state.isRegistered;
  return {
    message: () =>
      isPass
        ? `Expected the command ${quote(commandId)} not to be registered, but it is.`
        : `Expected the command ${quote(commandId)} to be registered, but it is not.\nSimilar commands: ${listOrNone(state.similarCommandIds)}.`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveEditorTextContaining`.
 *
 * @param state - The state read.
 * @param needle - The text to find.
 * @returns The result.
 */
export function buildEditorTextResult(state: VaultEditorState, needle: string): VaultMatcherResult {
  const isPass = state.text?.includes(needle) ?? false;
  return {
    message: (): string => {
      if (state.text === null) {
        return `Expected the active editor's text to contain ${quote(needle)}, but no editor is active.`;
      }
      const file = state.filePath === null ? '' : ` (${quote(state.filePath)})`;
      return isPass
        ? `Expected the active editor's text${file} not to contain ${quote(needle)}, but it does:\n${preview(state.text)}`
        : `Expected the active editor's text${file} to contain ${quote(needle)}, but it is:\n${preview(state.text)}`;
    },
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveFileContaining`.
 *
 * @param state - The state read.
 * @param needle - The text to find.
 * @returns The result.
 */
export function buildFileContainingResult(state: VaultFileState, needle: string): VaultMatcherResult {
  if (state.text === null) {
    return notAFile(state);
  }
  const text = state.text;
  const isPass = text.includes(needle);
  return {
    message: () =>
      isPass
        ? `Expected ${quote(state.path)} not to contain ${quote(needle)}, but it does:\n${preview(text)}`
        : `Expected ${quote(state.path)} to contain ${quote(needle)}, but it is:\n${preview(text)}`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveFile`.
 *
 * @param state - The state read.
 * @returns The result.
 */
export function buildFileResult(state: VaultFileState): VaultMatcherResult {
  const isPass = state.kind !== 'missing';
  return {
    message: () =>
      isPass
        ? `Expected the vault path ${quote(state.path)} not to exist, but it is a ${state.kind}.`
        : `Expected the vault path ${quote(state.path)} to exist, but it does not.\n${describeParent(state)}`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveFrontmatter`.
 *
 * @param params - The state read, the expected frontmatter and the matcher context.
 * @returns The result.
 */
export function buildFrontmatterResult(params: BuildFrontmatterResultParams): VaultMatcherResult {
  const { context, expected, state } = params;
  if (state.note === null) {
    return notAFile(state.file);
  }
  const note = state.note;
  if (note.frontmatterError !== null) {
    return frontmatterDoesNotParse(state.file.path, note.frontmatterError);
  }
  const isPass = context.equals(note.frontmatter, expected);
  return {
    message: () =>
      isPass
        ? `Expected the frontmatter of ${quote(state.file.path)} not to equal ${stringify(expected)}, but it does.`
        : `Expected the frontmatter of ${quote(state.file.path)} to equal ${stringify(expected)}, but it is ${stringify(note.frontmatter)}.`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveJsonFile`.
 *
 * @param params - The state read, whether a value is expected, the value and the matcher context.
 * @returns The result.
 */
export function buildJsonFileResult(params: BuildJsonFileResultParams): VaultMatcherResult {
  const { context, expected, hasExpected, state } = params;
  if (state.text === null) {
    return notAFile(state);
  }
  const text = state.text;
  let actual: unknown;
  try {
    actual = JSON.parse(text);
  } catch (error: unknown) {
    return {
      message: () => `Expected ${quote(state.path)} to hold valid JSON, but it does not parse (${String(error)}):\n${preview(text)}`,
      pass: false
    };
  }
  if (!hasExpected) {
    return {
      message: () => `Expected ${quote(state.path)} not to hold valid JSON, but it does:\n${preview(text)}`,
      pass: true
    };
  }
  const isPass = context.equals(actual, expected);
  return {
    message: () =>
      isPass
        ? `Expected ${quote(state.path)} not to hold ${stringify(expected)}, but it does.`
        : `Expected ${quote(state.path)} to hold ${stringify(expected)}, but it holds ${stringify(actual)}.`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveNote`.
 *
 * @param params - The state read, the expectation and the matcher context.
 * @returns The result.
 */
export function buildNoteResult(params: BuildNoteResultParams): VaultMatcherResult {
  const { context, expected, state } = params;
  if (state.note === null) {
    return notAFile(state.file);
  }
  const note = state.note;
  if (expected.frontmatter !== undefined && note.frontmatterError !== null) {
    return frontmatterDoesNotParse(state.file.path, note.frontmatterError);
  }
  const mismatches: string[] = [];
  if (expected.frontmatter !== undefined && !context.equals(note.frontmatter, expected.frontmatter)) {
    mismatches.push(`frontmatter: expected ${stringify(expected.frontmatter)}, found ${stringify(note.frontmatter)}`);
  }
  if (expected.body !== undefined && note.body !== expected.body) {
    mismatches.push(`body: expected ${stringify(expected.body)}, found ${stringify(note.body)}`);
  }
  if (expected.bodyIncludes !== undefined && !note.body.includes(expected.bodyIncludes)) {
    mismatches.push(`body: expected to include ${stringify(expected.bodyIncludes)}, found ${stringify(note.body)}`);
  }
  const isPass = mismatches.length === 0;
  return {
    message: () =>
      isPass
        ? `Expected ${quote(state.file.path)} not to match ${stringify(expected)}, but it does.`
        : `Expected ${quote(state.file.path)} to match ${stringify(expected)}, but:\n${mismatches.map((mismatch) => `- ${mismatch}`).join('\n')}`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveOpenTab`.
 *
 * @param params - The tabs read, the title and the view type.
 * @returns The result.
 */
export function buildOpenTabResult(params: BuildOpenTabResultParams): VaultMatcherResult {
  const { tabs, title, viewType } = params;
  const isPass = tabs.some((tab) => tab.title === title && (viewType === undefined || tab.viewType === viewType));
  const tabDescription = `tab titled ${quote(title)}${viewType === undefined ? '' : ` of view type ${quote(viewType)}`}`;
  return {
    message: () =>
      isPass
        ? `Expected no ${tabDescription} to be open, but one is.`
        : `Expected a ${tabDescription} to be open, but the open tabs are: ${listOrNone(tabs.map((tab) => `${tab.title} (${tab.viewType})`))}.`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHavePluginData`.
 *
 * @param params - The state read, the plugin id, the expected data and the matcher context.
 * @returns The result.
 */
export function buildPluginDataResult(params: BuildPluginDataResultParams): VaultMatcherResult {
  const { context, expected, pluginId, state } = params;
  let actual: unknown = null;
  if (state.text !== null) {
    const text = state.text;
    try {
      actual = JSON.parse(text);
    } catch (error: unknown) {
      return {
        message: () => `Expected the data of the plugin ${quote(pluginId)} to equal ${stringify(expected)}, but ${quote(state.dataPath)} does not parse (${String(error)}):\n${preview(text)}`,
        pass: false
      };
    }
  }
  const isPass = context.equals(actual, expected);
  const installed = state.isInstalled ? '' : ` The plugin ${quote(pluginId)} is not installed.`;
  return {
    message: () =>
      isPass
        ? `Expected the data of the plugin ${quote(pluginId)} not to equal ${stringify(expected)}, but it does.`
        : `Expected the data of the plugin ${quote(pluginId)} to equal ${stringify(expected)}, but ${state.text === null ? `${quote(state.dataPath)} does not exist` : `it is ${stringify(actual)}`}.${installed}`,
    pass: isPass
  };
}

/**
 * Builds the result of `toHaveWorkspaceNode`.
 *
 * @param roots - The workspace tree read.
 * @param label - The node label.
 * @returns The result.
 */
export function buildWorkspaceNodeResult(roots: readonly VaultWorkspaceNode[], label: string): VaultMatcherResult {
  const isPass = hasWorkspaceNode(roots, label);
  return {
    message: () =>
      isPass
        ? `Expected the workspace to have no node labelled ${quote(label)}, but it has one.`
        : `Expected the workspace to have a node labelled ${quote(label)}, but it is:\n${describeWorkspace(roots, '')}`,
    pass: isPass
  };
}

/**
 * Reads the vault a matcher's received value names.
 *
 * @param received - The value passed to `expect`.
 * @returns The vault path and transport.
 * @throws TypeError when the value names no vault.
 */
export function resolveVaultMatcherTarget(received: unknown): ResolvedVaultMatcherTarget {
  if (typeof received !== 'object' || received === null || !('path' in received) || typeof received.path !== 'string') {
    throw new TypeError(`The vault matchers take the vault as the received value, a TemporaryVault or { path, transport? }; received ${stringify(received)}.`);
  }
  const transport = 'transport' in received ? received.transport : undefined;

  return { transport: transport as ObsidianTransport | undefined, vaultPath: received.path };
}

/**
 * The matchers, for `expect.extend`. Each takes the vault as the received value; see {@link ObsidianVaultMatchers}
 * for the call side.
 */
export const obsidianVaultMatchers = {
  async toHaveActiveFile(this: VaultMatcherContext, received: unknown, path: null | string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path', true);
    return buildActiveFileResult(await readActiveFileState(target), path);
  },

  async toHaveCommand(this: VaultMatcherContext, received: unknown, commandId: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(commandId, 'commandId');
    return buildCommandResult(await readCommandState({ ...target, commandId }), commandId);
  },

  async toHaveEditorTextContaining(this: VaultMatcherContext, received: unknown, needle: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(needle, 'needle');
    return buildEditorTextResult(await readEditorState(target), needle);
  },

  async toHaveFile(this: VaultMatcherContext, received: unknown, path: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path');
    const state = await readNoteState({ ...target, path, shouldParseNote: false });
    return buildFileResult(state.file);
  },

  async toHaveFileContaining(this: VaultMatcherContext, received: unknown, path: string, needle: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path');
    assertString(needle, 'needle');
    const state = await readNoteState({ ...target, path, shouldParseNote: false });
    return throwOnPreconditionFailure(buildFileContainingResult(state.file, needle));
  },

  async toHaveFrontmatter(this: VaultMatcherContext, received: unknown, path: string, expected: null | Record<string, unknown>): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path');
    return throwOnPreconditionFailure(buildFrontmatterResult({ context: this, expected, state: await readNoteState({ ...target, path, shouldParseNote: true }) }));
  },

  async toHaveJsonFile(this: VaultMatcherContext, received: unknown, path: string, ...rest: unknown[]): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path');
    const state = await readNoteState({ ...target, path, shouldParseNote: false });
    return throwOnPreconditionFailure(buildJsonFileResult({ context: this, expected: rest[0], hasExpected: rest.length > 0, state: state.file }));
  },

  async toHaveNote(this: VaultMatcherContext, received: unknown, path: string, expected: NoteExpectation): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(path, 'path');
    return throwOnPreconditionFailure(buildNoteResult({ context: this, expected, state: await readNoteState({ ...target, path, shouldParseNote: true }) }));
  },

  async toHaveOpenTab(this: VaultMatcherContext, received: unknown, title: string, viewType?: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(title, 'title');
    return buildOpenTabResult({ tabs: await readTabsState(target), title, viewType });
  },

  async toHavePluginData(this: VaultMatcherContext, received: unknown, pluginId: string, expected: unknown): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(pluginId, 'pluginId');
    return buildPluginDataResult({ context: this, expected, pluginId, state: await readPluginDataState({ ...target, pluginId }) });
  },

  async toHaveWorkspaceNode(this: VaultMatcherContext, received: unknown, label: string): Promise<VaultMatcherResult> {
    const target = resolveVaultMatcherTarget(received);
    assertString(label, 'label');
    return buildWorkspaceNodeResult(await readWorkspaceState(target), label);
  }
};

function assertString(value: unknown, name: string, isNullAllowed = false): void {
  if (typeof value === 'string' || (isNullAllowed && value === null)) {
    return;
  }
  throw new TypeError(`The matcher argument ${name} must be a string${isNullAllowed ? ' or null' : ''}; received ${stringify(value)}.`);
}

function describeParent(state: VaultFileState): string {
  const folder = state.parentPath === '' ? 'the vault root' : `the folder ${quote(state.parentPath)}`;
  return state.parentEntries === null ? `${folder.charAt(0).toUpperCase()}${folder.slice(1)} does not exist either.` : `${folder.charAt(0).toUpperCase()}${folder.slice(1)} holds: ${listOrNone(state.parentEntries)}.`;
}

function describeWorkspace(nodes: readonly VaultWorkspaceNode[], indent: string): string {
  return nodes
    .map((node) => {
      const line = `${indent}- ${node.label}${node.viewType === null ? '' : ` (${node.viewType})`}`;
      return node.children.length === 0 ? line : `${line}\n${describeWorkspace(node.children, `${indent}  `)}`;
    })
    .join('\n');
}

function frontmatterDoesNotParse(path: string, frontmatterError: string): VaultMatcherResult {
  return {
    isPreconditionFailure: true,
    message: () => `Expected the frontmatter of ${quote(path)} to parse, but it does not: ${frontmatterError}`,
    pass: false
  };
}

function hasWorkspaceNode(nodes: readonly VaultWorkspaceNode[], label: string): boolean {
  return nodes.some((node) => node.label === label || hasWorkspaceNode(node.children, label));
}

function listOrNone(items: readonly string[]): string {
  return items.length === 0 ? '(none)' : items.map((item) => quote(item)).join(', ');
}

function notAFile(state: VaultFileState): VaultMatcherResult {
  return {
    isPreconditionFailure: true,
    message: () =>
      state.kind === 'folder'
        ? `Expected ${quote(state.path)} to be a file, but it is a folder.`
        : `Expected the vault path ${quote(state.path)} to exist, but it does not.\n${describeParent(state)}`,
    pass: false
  };
}

function preview(text: string): string {
  return text.length > MAX_VAULT_MATCHER_PREVIEW_LENGTH
    ? `${text.slice(0, MAX_VAULT_MATCHER_PREVIEW_LENGTH)}\n... (${String(text.length - MAX_VAULT_MATCHER_PREVIEW_LENGTH)} more characters)`
    : text;
}

function quote(text: string): string {
  return JSON.stringify(text);
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function throwOnPreconditionFailure(result: VaultMatcherResult): VaultMatcherResult {
  if (result.isPreconditionFailure) {
    throw new Error(result.message());
  }
  return result;
}
