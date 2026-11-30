import { isDeepStrictEqual } from 'node:util';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { ObsidianTransport } from '../transport/transport.ts';
import type {
  VaultMatcherContext,
  VaultMatcherResult
} from './vault-matchers.ts';
import type {
  VaultFileState,
  VaultNoteState,
  VaultPluginDataState,
  VaultWorkspaceNode
} from './vault-state.ts';

import { castTo } from '../type-guards.ts';
import {
  buildActiveFileResult,
  buildCommandResult,
  buildEditorTextResult,
  buildFileContainingResult,
  buildFileResult,
  buildFrontmatterResult,
  buildJsonFileResult,
  buildNoteResult,
  buildOpenTabResult,
  buildPluginDataResult,
  buildWorkspaceNodeResult,
  MAX_VAULT_MATCHER_PREVIEW_LENGTH,
  obsidianVaultMatchers,
  resolveVaultMatcherTarget
} from './vault-matchers.ts';
import {
  readActiveFileState,
  readCommandState,
  readEditorState,
  readNoteState,
  readPluginDataState,
  readTabsState,
  readWorkspaceState
} from './vault-state.ts';

vi.mock('./vault-state.ts', () => ({
  readActiveFileState: vi.fn(),
  readCommandState: vi.fn(),
  readEditorState: vi.fn(),
  readNoteState: vi.fn(),
  readPluginDataState: vi.fn(),
  readTabsState: vi.fn(),
  readWorkspaceState: vi.fn()
}));

const context: VaultMatcherContext = {
  equals: (actual, expected) => isDeepStrictEqual(actual, expected)
};

async function checkPasses(result: Promise<VaultMatcherResult>): Promise<boolean> {
  const awaited = await result;
  return awaited.pass;
}

function fileState(overrides: Partial<VaultFileState>): VaultFileState {
  return { kind: 'file', parentEntries: null, parentPath: 'folder', path: 'folder/note.md', text: 'text', ...overrides };
}

function noteState(overrides: null | Partial<VaultNoteState['note']>, file?: Partial<VaultFileState>): VaultNoteState {
  return {
    file: fileState(file ?? {}),
    note: overrides === null ? null : { body: 'Body text', frontmatter: { a: 1 }, frontmatterError: null, ...overrides }
  };
}

const missing = fileState({ kind: 'missing', parentEntries: ['other.md', 'sub/'], text: null });

describe('resolveVaultMatcherTarget', () => {
  it('should take the path and transport of the received vault', () => {
    const transport = castTo<ObsidianTransport>({});
    expect(resolveVaultMatcherTarget({ path: '/vault', transport })).toEqual({ transport, vaultPath: '/vault' });
    expect(resolveVaultMatcherTarget({ path: '/vault' })).toEqual({ transport: undefined, vaultPath: '/vault' });
  });

  it.each([null, 'vault', {}, { path: 1 }])('should refuse %j', (received) => {
    expect(() => resolveVaultMatcherTarget(received)).toThrow(TypeError);
  });

  it('should still describe a value JSON cannot stringify', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(() => resolveVaultMatcherTarget(circular)).toThrow('[object Object]');
    expect(() => resolveVaultMatcherTarget(undefined)).toThrow('received undefined');
  });
});

describe('buildActiveFileResult', () => {
  it('should pass on the expected active file', () => {
    const result = buildActiveFileResult({ openFilePaths: ['a.md'], path: 'a.md' }, 'a.md');
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected the active file not to be "a.md", but it is.');
  });

  it('should pass on no active file when none is expected', () => {
    const result = buildActiveFileResult({ openFilePaths: [], path: null }, null);
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected a file to be active, but none is.');
  });

  it('should show the actual active file and the open files', () => {
    expect(buildActiveFileResult({ openFilePaths: ['b.md', 'c.md'], path: 'b.md' }, 'a.md').message())
      .toBe('Expected the active file to be "a.md", but the active file is "b.md".\nOpen files: "b.md", "c.md".');
    expect(buildActiveFileResult({ openFilePaths: [], path: null }, 'a.md').message())
      .toBe('Expected the active file to be "a.md", but no file is active.\nOpen files: (none).');
    expect(buildActiveFileResult({ openFilePaths: [], path: 'b.md' }, null).message())
      .toBe('Expected no active file, but the active file is "b.md".\nOpen files: (none).');
  });
});

describe('buildCommandResult', () => {
  it('should pass on a registered command', () => {
    const result = buildCommandResult({ isRegistered: true, similarCommandIds: [] }, 'p:c');
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected the command "p:c" not to be registered, but it is.');
  });

  it('should list the similar commands', () => {
    const result = buildCommandResult({ isRegistered: false, similarCommandIds: ['p:other'] }, 'p:c');
    expect(result.pass).toBe(false);
    expect(result.message()).toBe('Expected the command "p:c" to be registered, but it is not.\nSimilar commands: "p:other".');
  });
});

describe('buildEditorTextResult', () => {
  it('should fail with no active editor', () => {
    const result = buildEditorTextResult({ filePath: null, text: null }, 'x');
    expect(result.pass).toBe(false);
    expect(result.message()).toBe('Expected the active editor\'s text to contain "x", but no editor is active.');
  });

  it('should pass on contained text, naming the file', () => {
    const result = buildEditorTextResult({ filePath: 'a.md', text: 'abc' }, 'b');
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected the active editor\'s text ("a.md") not to contain "b", but it does:\nabc');
  });

  it('should show the text when it lacks the needle', () => {
    const result = buildEditorTextResult({ filePath: null, text: 'abc' }, 'z');
    expect(result.pass).toBe(false);
    expect(result.message()).toBe('Expected the active editor\'s text to contain "z", but it is:\nabc');
  });

  it('should cut a long text', () => {
    const text = 'a'.repeat(MAX_VAULT_MATCHER_PREVIEW_LENGTH + 5);
    expect(buildEditorTextResult({ filePath: null, text }, 'z').message()).toContain('... (5 more characters)');
  });
});

describe('buildFileResult', () => {
  it('should pass on a file and a folder', () => {
    expect(buildFileResult(fileState({})).message()).toBe('Expected the vault path "folder/note.md" not to exist, but it is a file.');
    expect(buildFileResult(fileState({ kind: 'folder', text: null })).pass).toBe(true);
  });

  it('should list the folder of a missing path', () => {
    const result = buildFileResult(missing);
    expect(result.pass).toBe(false);
    expect(result.message()).toBe('Expected the vault path "folder/note.md" to exist, but it does not.\nThe folder "folder" holds: "other.md", "sub/".');
  });

  it('should say when the folder is missing too, or is the vault root', () => {
    expect(buildFileResult(fileState({ kind: 'missing', text: null })).message()).toContain('The folder "folder" does not exist either.');
    expect(buildFileResult(fileState({ kind: 'missing', parentEntries: [], parentPath: '', text: null })).message())
      .toContain('The vault root holds: (none).');
  });
});

describe('buildFileContainingResult', () => {
  it('should pass and fail on the needle', () => {
    const passed = buildFileContainingResult(fileState({}), 'ex');
    expect(passed.pass).toBe(true);
    expect(passed.message()).toBe('Expected "folder/note.md" not to contain "ex", but it does:\ntext');
    const failed = buildFileContainingResult(fileState({}), 'zz');
    expect(failed.pass).toBe(false);
    expect(failed.message()).toBe('Expected "folder/note.md" to contain "zz", but it is:\ntext');
  });

  it('should fail on a missing path and a folder', () => {
    const missingResult = buildFileContainingResult(missing, 'x');
    expect(missingResult.isPreconditionFailure).toBe(true);
    expect(missingResult.message()).toContain('to exist, but it does not.');
    const folder = buildFileContainingResult(fileState({ kind: 'folder', text: null }), 'x');
    expect(folder.pass).toBe(false);
    expect(folder.message()).toBe('Expected "folder/note.md" to be a file, but it is a folder.');
  });
});

describe('buildFrontmatterResult', () => {
  it('should compare with the context equality', () => {
    const passed = buildFrontmatterResult({ context, expected: { a: 1 }, state: noteState({}) });
    expect(passed.pass).toBe(true);
    expect(passed.message()).toBe('Expected the frontmatter of "folder/note.md" not to equal {"a":1}, but it does.');
    const failed = buildFrontmatterResult({ context, expected: { a: 2 }, state: noteState({}) });
    expect(failed.pass).toBe(false);
    expect(failed.message()).toBe('Expected the frontmatter of "folder/note.md" to equal {"a":2}, but it is {"a":1}.');
  });

  it('should fail on a missing note and on frontmatter that does not parse', () => {
    expect(buildFrontmatterResult({ context, expected: null, state: noteState(null, missing) }).pass).toBe(false);
    const broken = buildFrontmatterResult({ context, expected: null, state: noteState({ frontmatter: null, frontmatterError: 'bad YAML' }) });
    expect(broken.pass).toBe(false);
    expect(broken.message()).toBe('Expected the frontmatter of "folder/note.md" to parse, but it does not: bad YAML');
  });
});

describe('buildJsonFileResult', () => {
  it('should fail on a missing file', () => {
    expect(buildJsonFileResult({ context, expected: undefined, hasExpected: false, state: missing }).pass).toBe(false);
  });

  it('should fail on invalid JSON', () => {
    const result = buildJsonFileResult({ context, expected: undefined, hasExpected: false, state: fileState({ text: '{' }) });
    expect(result.pass).toBe(false);
    expect(result.message()).toMatch(/^Expected "folder\/note.md" to hold valid JSON, but it does not parse \(.+\):\n\{$/);
  });

  it('should pass on valid JSON with no expected value', () => {
    const result = buildJsonFileResult({ context, expected: undefined, hasExpected: false, state: fileState({ text: '{"a":1}' }) });
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected "folder/note.md" not to hold valid JSON, but it does:\n{"a":1}');
  });

  it('should compare with the expected value', () => {
    const state = fileState({ text: '{"a":1}' });
    const passed = buildJsonFileResult({ context, expected: { a: 1 }, hasExpected: true, state });
    expect(passed.pass).toBe(true);
    expect(passed.message()).toBe('Expected "folder/note.md" not to hold {"a":1}, but it does.');
    const failed = buildJsonFileResult({ context, expected: { a: 2 }, hasExpected: true, state });
    expect(failed.pass).toBe(false);
    expect(failed.message()).toBe('Expected "folder/note.md" to hold {"a":2}, but it holds {"a":1}.');
  });
});

describe('buildNoteResult', () => {
  it('should pass on a matching note, and on a file with nothing expected', () => {
    const result = buildNoteResult({ context, expected: { body: 'Body text', bodyIncludes: 'dy', frontmatter: { a: 1 } }, state: noteState({}) });
    expect(result.pass).toBe(true);
    expect(result.message()).toContain('not to match');
    expect(buildNoteResult({ context, expected: {}, state: noteState({ frontmatterError: 'bad' }) }).pass).toBe(true);
  });

  it('should list every mismatch', () => {
    const result = buildNoteResult({ context, expected: { body: 'Other', bodyIncludes: 'zz', frontmatter: { a: 2 } }, state: noteState({}) });
    expect(result.pass).toBe(false);
    expect(result.message()).toBe([
      'Expected "folder/note.md" to match {"body":"Other","bodyIncludes":"zz","frontmatter":{"a":2}}, but:',
      '- frontmatter: expected {"a":2}, found {"a":1}',
      '- body: expected "Other", found "Body text"',
      '- body: expected to include "zz", found "Body text"'
    ].join('\n'));
  });

  it('should fail on a missing note and on frontmatter that does not parse when frontmatter is expected', () => {
    expect(buildNoteResult({ context, expected: {}, state: noteState(null, missing) }).pass).toBe(false);
    expect(buildNoteResult({ context, expected: { frontmatter: null }, state: noteState({ frontmatterError: 'bad' }) }).message())
      .toContain('to parse');
  });
});

describe('buildOpenTabResult', () => {
  const tabs = [{ title: 'Note', viewType: 'markdown' }];

  it('should match on the title, and on the view type when given', () => {
    const passed = buildOpenTabResult({ tabs, title: 'Note', viewType: undefined });
    expect(passed.pass).toBe(true);
    expect(passed.message()).toBe('Expected no tab titled "Note" to be open, but one is.');
    expect(buildOpenTabResult({ tabs, title: 'Note', viewType: 'markdown' }).pass).toBe(true);
  });

  it('should list the open tabs', () => {
    const failed = buildOpenTabResult({ tabs, title: 'Note', viewType: 'canvas' });
    expect(failed.pass).toBe(false);
    expect(failed.message()).toBe('Expected a tab titled "Note" of view type "canvas" to be open, but the open tabs are: "Note (markdown)".');
  });
});

describe('buildPluginDataResult', () => {
  function pluginState(overrides: Partial<VaultPluginDataState>): VaultPluginDataState {
    return { dataPath: '.obsidian/plugins/p/data.json', isInstalled: true, text: '{"a":1}', ...overrides };
  }

  it('should compare the parsed data', () => {
    const passed = buildPluginDataResult({ context, expected: { a: 1 }, pluginId: 'p', state: pluginState({}) });
    expect(passed.pass).toBe(true);
    expect(passed.message()).toBe('Expected the data of the plugin "p" not to equal {"a":1}, but it does.');
    expect(buildPluginDataResult({ context, expected: { a: 2 }, pluginId: 'p', state: pluginState({}) }).message())
      .toBe('Expected the data of the plugin "p" to equal {"a":2}, but it is {"a":1}.');
  });

  it('should read a missing data.json as null, and name a plugin that is not installed', () => {
    expect(buildPluginDataResult({ context, expected: null, pluginId: 'p', state: pluginState({ text: null }) }).pass).toBe(true);
    expect(buildPluginDataResult({ context, expected: {}, pluginId: 'p', state: pluginState({ isInstalled: false, text: null }) }).message())
      .toBe('Expected the data of the plugin "p" to equal {}, but ".obsidian/plugins/p/data.json" does not exist. The plugin "p" is not installed.');
  });

  it('should fail on data.json that does not parse', () => {
    const result = buildPluginDataResult({ context, expected: {}, pluginId: 'p', state: pluginState({ text: '{' }) });
    expect(result.pass).toBe(false);
    expect(result.message()).toContain('does not parse');
  });
});

describe('buildWorkspaceNodeResult', () => {
  const roots: VaultWorkspaceNode[] = [
    { children: [{ children: [{ children: [], label: 'Note', viewType: 'markdown' }], label: 'tabs', viewType: null }], label: 'main', viewType: null },
    { children: [], label: 'left', viewType: null }
  ];

  it('should find a nested node', () => {
    const result = buildWorkspaceNodeResult(roots, 'Note');
    expect(result.pass).toBe(true);
    expect(result.message()).toBe('Expected the workspace to have no node labelled "Note", but it has one.');
  });

  it('should show the tree', () => {
    expect(buildWorkspaceNodeResult(roots, 'Missing').message()).toBe([
      'Expected the workspace to have a node labelled "Missing", but it is:',
      '- main',
      '  - tabs',
      '    - Note (markdown)',
      '- left'
    ].join('\n'));
  });
});

describe('obsidianVaultMatchers', () => {
  const vault = { path: '/vault' };
  const target = { transport: undefined, vaultPath: '/vault' };

  beforeEach(() => {
    vi.mocked(readNoteState).mockResolvedValue(noteState({}));
  });

  it('should read the state each matcher asserts on', async () => {
    vi.mocked(readActiveFileState).mockResolvedValue({ openFilePaths: [], path: 'a.md' });
    vi.mocked(readCommandState).mockResolvedValue({ isRegistered: true, similarCommandIds: [] });
    vi.mocked(readEditorState).mockResolvedValue({ filePath: null, text: 'abc' });
    vi.mocked(readPluginDataState).mockResolvedValue({ dataPath: 'd', isInstalled: true, text: '1' });
    vi.mocked(readTabsState).mockResolvedValue([{ title: 'T', viewType: 'v' }]);
    vi.mocked(readWorkspaceState).mockResolvedValue([{ children: [], label: 'main', viewType: null }]);

    expect(await checkPasses(obsidianVaultMatchers.toHaveActiveFile.call(context, vault, 'a.md'))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveCommand.call(context, vault, 'p:c'))).toBe(true);
    expect(readCommandState).toHaveBeenCalledWith({ ...target, commandId: 'p:c' });
    expect(await checkPasses(obsidianVaultMatchers.toHaveEditorTextContaining.call(context, vault, 'b'))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveFile.call(context, vault, 'folder/note.md'))).toBe(true);
    expect(readNoteState).toHaveBeenCalledWith({ ...target, path: 'folder/note.md', shouldParseNote: false });
    expect(await checkPasses(obsidianVaultMatchers.toHaveFileContaining.call(context, vault, 'folder/note.md', 'ex'))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveFrontmatter.call(context, vault, 'folder/note.md', { a: 1 }))).toBe(true);
    expect(readNoteState).toHaveBeenLastCalledWith({ ...target, path: 'folder/note.md', shouldParseNote: true });
    expect(await checkPasses(obsidianVaultMatchers.toHaveNote.call(context, vault, 'folder/note.md', { bodyIncludes: 'Body' }))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveOpenTab.call(context, vault, 'T'))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveOpenTab.call(context, vault, 'T', 'other'))).toBe(false);
    expect(await checkPasses(obsidianVaultMatchers.toHavePluginData.call(context, vault, 'p', 1))).toBe(true);
    expect(readPluginDataState).toHaveBeenCalledWith({ ...target, pluginId: 'p' });
    expect(await checkPasses(obsidianVaultMatchers.toHaveWorkspaceNode.call(context, vault, 'main'))).toBe(true);
  });

  it('should tell an expected JSON value from none', async () => {
    vi.mocked(readNoteState).mockResolvedValue(noteState(null, { text: '{"a":1}' }));
    expect(await checkPasses(obsidianVaultMatchers.toHaveJsonFile.call(context, vault, 'x.json'))).toBe(true);
    expect(await checkPasses(obsidianVaultMatchers.toHaveJsonFile.call(context, vault, 'x.json', { a: 2 }))).toBe(false);
    expect(await checkPasses(obsidianVaultMatchers.toHaveJsonFile.call(context, vault, 'x.json', undefined))).toBe(false);
  });

  it('should throw when the content matchers cannot check the state, so .not cannot pass', async () => {
    vi.mocked(readNoteState).mockResolvedValue(noteState(null, missing));
    await expect(obsidianVaultMatchers.toHaveFileContaining.call(context, vault, 'folder/note.md', 'x')).rejects.toThrow('to exist, but it does not.');
    await expect(obsidianVaultMatchers.toHaveJsonFile.call(context, vault, 'folder/note.md')).rejects.toThrow('to exist');
    await expect(obsidianVaultMatchers.toHaveNote.call(context, vault, 'folder/note.md', {})).rejects.toThrow('to exist');
    vi.mocked(readNoteState).mockResolvedValue(noteState({ frontmatter: null, frontmatterError: 'bad' }));
    await expect(obsidianVaultMatchers.toHaveFrontmatter.call(context, vault, 'folder/note.md', null)).rejects.toThrow('to parse, but it does not: bad');
  });

  it('should refuse an argument that is not a string', async () => {
    await expect(obsidianVaultMatchers.toHaveFile.call(context, vault, castTo<string>(1))).rejects.toThrow('path must be a string;');
    await expect(obsidianVaultMatchers.toHaveActiveFile.call(context, vault, castTo<string>(1))).rejects.toThrow('must be a string or null');
    await expect(obsidianVaultMatchers.toHaveFile.call(context, null, 'a.md')).rejects.toThrow(TypeError);
  });

  it('should accept null for no active file', async () => {
    vi.mocked(readActiveFileState).mockResolvedValue({ openFilePaths: [], path: null });
    expect(await checkPasses(obsidianVaultMatchers.toHaveActiveFile.call(context, vault, null))).toBe(true);
  });
});
