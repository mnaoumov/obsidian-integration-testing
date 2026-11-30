// eslint-disable-next-line import-x/no-unassigned-import -- Registers the matchers under test, as a consumer's `setupFiles` entry would.
import '../vitest/matchers.ts';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;

const vault = new TemporaryVault();

beforeAll(async () => {
  vault.populate({
    '.obsidian/plugins/probe-plugin/data.json': '{"isOn":true,"count":2}',
    'broken.json': '{',
    'data.json': '{"items":[1,2]}',
    'Folder/': undefined,
    'Notes/broken-frontmatter.md': '---\nkey: [unclosed\n---\nBody\n',
    'Notes/note.md': '---\ntags:\n  - alpha\ncount: 3\n---\n# Heading\n\nBody text.\n',
    'Notes/plain.md': 'Just text.\n'
  });
  await vault.register();
  await evalInObsidian({
    async callback({ app }): Promise<void> {
      const file = app.vault.getFileByPath('Notes/note.md');
      if (!file) {
        throw new Error('Notes/note.md is not indexed.');
      }
      await app.workspace.getLeaf(true).openFile(file);
    },
    vaultPath: vault.path
  });
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await vault.dispose();
});

describe('vault matchers', () => {
  it('should assert files and folders, and list the folder of a missing one', async () => {
    await expect(vault).toHaveFile('Notes/note.md');
    await expect(vault).toHaveFile('Folder');
    await expect(vault).not.toHaveFile('Notes/missing.md');
    await expect(expect(vault).toHaveFile('Notes/missing.md')).rejects.toThrow(
      'Expected the vault path "Notes/missing.md" to exist, but it does not.\nThe folder "Notes" holds: "broken-frontmatter.md", "note.md", "plain.md".'
    );
  });

  it('should assert file text', async () => {
    await expect(vault).toHaveFileContaining('Notes/plain.md', 'Just');
    await expect(vault).not.toHaveFileContaining('Notes/plain.md', 'Nope');
    await expect(expect(vault).toHaveFileContaining('Notes/plain.md', 'Nope')).rejects.toThrow('but it is:\nJust text.');
    await expect(expect(vault).not.toHaveFileContaining('Notes/missing.md', 'Nope')).rejects.toThrow('to exist, but it does not.');
  });

  it('should parse frontmatter with Obsidian, and compare it with asymmetric matchers', async () => {
    await expect(vault).toHaveFrontmatter('Notes/note.md', { count: 3, tags: ['alpha'] });
    await expect(vault).toHaveFrontmatter('Notes/note.md', { count: expect.any(Number), tags: expect.arrayContaining(['alpha']) });
    await expect(vault).toHaveFrontmatter('Notes/plain.md', null);
    await expect(expect(vault).toHaveFrontmatter('Notes/note.md', { count: 4 })).rejects.toThrow('but it is {"tags":["alpha"],"count":3}');
    await expect(expect(vault).toHaveFrontmatter('Notes/broken-frontmatter.md', {})).rejects.toThrow('to parse, but it does not');
  });

  it('should assert a note\'s frontmatter and body', async () => {
    await expect(vault).toHaveNote('Notes/note.md', { body: '# Heading\n\nBody text.\n', bodyIncludes: 'Body', frontmatter: { count: 3, tags: ['alpha'] } });
    await expect(expect(vault).toHaveNote('Notes/note.md', { bodyIncludes: 'Absent' })).rejects.toThrow('- body: expected to include "Absent"');
  });

  it('should assert JSON files', async () => {
    await expect(vault).toHaveJsonFile('data.json');
    await expect(vault).toHaveJsonFile('data.json', { items: [1, 2] });
    await expect(vault).not.toHaveJsonFile('data.json', { items: [] });
    await expect(expect(vault).toHaveJsonFile('broken.json')).rejects.toThrow('to hold valid JSON, but it does not parse');
  });

  it('should assert plugin data', async () => {
    await expect(vault).toHavePluginData('probe-plugin', { count: 2, isOn: true });
    await expect(vault).toHavePluginData('absent-plugin', null);
    await expect(expect(vault).toHavePluginData('probe-plugin', {})).rejects.toThrow('but it is {"isOn":true,"count":2}. The plugin "probe-plugin" is not installed.');
  });

  it('should assert the active file, its tab, its editor and the workspace tree', async () => {
    await expect(vault).toHaveActiveFile('Notes/note.md');
    await expect(expect(vault).toHaveActiveFile('Notes/plain.md')).rejects.toThrow('the active file is "Notes/note.md".\nOpen files: ');
    await expect(vault).toHaveOpenTab('note', 'markdown');
    await expect(vault).not.toHaveOpenTab('note', 'canvas');
    await expect(vault).toHaveEditorTextContaining('Body text.');
    await expect(vault).toHaveWorkspaceNode('main');
    await expect(vault).toHaveWorkspaceNode('note');
    await expect(expect(vault).toHaveWorkspaceNode('Nowhere')).rejects.toThrow('- main');
  });

  it('should assert commands, and list the similar ones', async () => {
    await expect(vault).toHaveCommand('editor:toggle-bold');
    await expect(expect(vault).toHaveCommand('editor:no-such-command')).rejects.toThrow('Similar commands: ');
  });

  it('should refuse a received value that names no vault', async () => {
    await expect(expect({}).toHaveFile('a.md')).rejects.toThrow('The vault matchers take the vault as the received value');
  });
});
