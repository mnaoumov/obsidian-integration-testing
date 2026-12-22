import { join } from 'node:path';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FailureStateRead } from './failure-state-options.ts';

import {
  buildFailureStateDirectoryName,
  buildFailureStateFiles,
  buildPluginDataFileName,
  FAILURE_STATE_FILE_NAMES,
  readPluginUnderTestId
} from './failure-state-options.ts';

const mockReadFile = vi.hoisted(() => vi.fn<(path: string, encoding: string) => Promise<string>>());

vi.mock('node:fs/promises', () => ({
  readFile: mockReadFile
}));

const PROJECT_ROOT = join('/tmp', 'project');

function buildRead(overrides: Partial<FailureStateRead> = {}): FailureStateRead {
  return {
    activeFile: { value: 'note.md' },
    activeNote: { value: '---\ntag: a\n---\nbody\n' },
    activeNoteFrontmatter: { value: { tag: 'a' } },
    consoleMessages: { value: [{ at: 1, level: 'log', text: 'hello', values: ['hello'] }] },
    dom: { value: '<body>\n</body>' },
    editor: { value: { filePath: 'note.md', selections: [], text: 'body' } },
    notices: { value: { raised: [{ at: 2, message: 'Saved' }], visible: ['Saved'] } },
    pluginData: null,
    runtimeErrors: { value: [] },
    tabs: { value: [{ id: 'leaf' }] },
    workspace: { value: { main: {} } },
    ...overrides
  };
}

function fileNames(read: FailureStateRead, pluginId: null | string = null): string[] {
  return buildFailureStateFiles({ pluginId, read }).map((file) => file.fileName);
}

describe('buildFailureStateFiles', () => {
  it('writes every part, in a stable order, when a Markdown file is active', () => {
    expect(fileNames(buildRead())).toEqual([
      FAILURE_STATE_FILE_NAMES.dom,
      FAILURE_STATE_FILE_NAMES.consoleMessages,
      FAILURE_STATE_FILE_NAMES.runtimeErrors,
      FAILURE_STATE_FILE_NAMES.notices,
      FAILURE_STATE_FILE_NAMES.activeFile,
      FAILURE_STATE_FILE_NAMES.activeNote,
      FAILURE_STATE_FILE_NAMES.activeNoteFrontmatter,
      FAILURE_STATE_FILE_NAMES.editor,
      FAILURE_STATE_FILE_NAMES.tabs,
      FAILURE_STATE_FILE_NAMES.workspace
    ]);
  });

  it('writes the DOM and the note text as they are, and the rest as JSON', () => {
    const files = buildFailureStateFiles({ pluginId: null, read: buildRead() });
    const byName = new Map(files.map((file) => [file.fileName, file]));

    expect(byName.get(FAILURE_STATE_FILE_NAMES.dom)?.content).toBe('<body>\n</body>');
    expect(byName.get(FAILURE_STATE_FILE_NAMES.activeNote)?.content).toBe('---\ntag: a\n---\nbody\n');
    expect(JSON.parse(byName.get(FAILURE_STATE_FILE_NAMES.activeFile)?.content ?? '')).toEqual({ activeFile: 'note.md' });
    expect(JSON.parse(byName.get(FAILURE_STATE_FILE_NAMES.activeNoteFrontmatter)?.content ?? '')).toEqual({ frontmatter: { tag: 'a' } });
    expect(byName.get(FAILURE_STATE_FILE_NAMES.notices)?.content.endsWith('\n')).toBe(true);
    expect(files.every((file) => !file.isError)).toBe(true);
  });

  it('writes a value JSON cannot represent as null', () => {
    const files = buildFailureStateFiles({ pluginId: null, read: buildRead({ workspace: { value: undefined } }) });

    expect(files.find((file) => file.fileName === FAILURE_STATE_FILE_NAMES.workspace)?.content).toBe('null\n');
  });

  it('leaves out the note and its frontmatter when no Markdown file is active', () => {
    const names = fileNames(buildRead({ activeNote: { value: null } }));

    expect(names).not.toContain(FAILURE_STATE_FILE_NAMES.activeNote);
    expect(names).not.toContain(FAILURE_STATE_FILE_NAMES.activeNoteFrontmatter);
  });

  it('writes a part that could not be read as an .error.txt file', () => {
    const files = buildFailureStateFiles({
      pluginId: null,
      read: buildRead({ activeNote: { error: 'Error: gone' }, dom: { error: 'TypeError: no body' } })
    });

    expect(files).toContainEqual({ content: 'TypeError: no body\n', fileName: `${FAILURE_STATE_FILE_NAMES.dom}.error.txt`, isError: true });
    expect(files).toContainEqual({ content: 'Error: gone\n', fileName: `${FAILURE_STATE_FILE_NAMES.activeNote}.error.txt`, isError: true });
    expect(files.map((file) => file.fileName)).toContain(FAILURE_STATE_FILE_NAMES.activeNoteFrontmatter);
  });

  it('copies the plugin data.json byte for byte', () => {
    const files = buildFailureStateFiles({
      pluginId: 'my-plugin',
      read: buildRead({ pluginData: { value: { path: '.obsidian/plugins/my-plugin/data.json', text: '{"a":1}' } } })
    });

    expect(files.at(-1)).toEqual({ content: '{"a":1}', fileName: 'my-plugin-data.json', isError: false });
  });

  it('says so when the plugin has no data.json', () => {
    const files = buildFailureStateFiles({
      pluginId: 'my-plugin',
      read: buildRead({ pluginData: { value: { path: '.obsidian/plugins/my-plugin/data.json', text: null } } })
    });

    expect(files.at(-1)).toEqual({
      content: 'The plugin has no data.json at .obsidian/plugins/my-plugin/data.json.\n',
      fileName: 'my-plugin-data.json.error.txt',
      isError: true
    });
  });

  it('writes an .error.txt file when the plugin data could not be read', () => {
    const files = buildFailureStateFiles({ pluginId: 'my-plugin', read: buildRead({ pluginData: { error: 'Error: denied' } }) });

    expect(files.at(-1)).toEqual({ content: 'Error: denied\n', fileName: 'my-plugin-data.json.error.txt', isError: true });
  });

  it('writes no plugin data without a plugin under test', () => {
    const names = fileNames(buildRead({ pluginData: { value: { path: 'x', text: '{}' } } }));

    expect(names.some((name) => name.endsWith('-data.json'))).toBe(false);
  });

  it('writes no plugin data when the page read none', () => {
    expect(fileNames(buildRead(), 'my-plugin').some((name) => name.endsWith('-data.json'))).toBe(false);
  });
});

describe('buildFailureStateDirectoryName', () => {
  it('appends -state to the base name', () => {
    expect(buildFailureStateDirectoryName('suite--test')).toBe('suite--test-state');
  });
});

describe('buildPluginDataFileName', () => {
  it('names the copy after the plugin', () => {
    expect(buildPluginDataFileName('my-plugin')).toBe('my-plugin-data.json');
  });

  it('replaces characters Windows refuses', () => {
    const CONTROL_CHARACTER = '\u{1}';
    expect(buildPluginDataFileName(`a/b:c${CONTROL_CHARACTER}d`)).toBe('a-b-c-d-data.json');
  });
});

describe('readPluginUnderTestId', () => {
  beforeEach(() => {
    mockReadFile.mockReset();
  });

  it('reads the id from manifest.json at the project root', async () => {
    mockReadFile.mockResolvedValue(JSON.stringify({ id: 'my-plugin' }));

    await expect(readPluginUnderTestId(PROJECT_ROOT)).resolves.toBe('my-plugin');
    expect(mockReadFile).toHaveBeenCalledWith(join(PROJECT_ROOT, 'manifest.json'), 'utf-8');
  });

  it('answers null when there is no manifest', async () => {
    mockReadFile.mockRejectedValue(new Error('ENOENT'));

    await expect(readPluginUnderTestId(PROJECT_ROOT)).resolves.toBeNull();
  });

  it('answers null for a manifest that is not JSON', async () => {
    mockReadFile.mockResolvedValue('{ not json');

    await expect(readPluginUnderTestId(PROJECT_ROOT)).resolves.toBeNull();
  });

  it.each([
    ['no id', '{}'],
    ['an empty id', '{"id":""}'],
    ['a numeric id', '{"id":1}']
  ])('answers null for a manifest with %s', async (_label, manifestText) => {
    mockReadFile.mockResolvedValue(manifestText);

    await expect(readPluginUnderTestId(PROJECT_ROOT)).resolves.toBeNull();
  });
});
