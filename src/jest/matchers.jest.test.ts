/**
 * @jest-environment node
 */

// eslint-disable-next-line import-x/no-unassigned-import -- Registers the matchers under test, as a consumer's `setupFilesAfterEnv` entry would.
import './matchers.ts';

describe('jest vault matchers', () => {
  it('should register every vault matcher on expect', () => {
    const assertion = expect({ path: '/vault' });
    for (
      const name of [
        'toHaveActiveFile',
        'toHaveCommand',
        'toHaveEditorTextContaining',
        'toHaveFile',
        'toHaveFileContaining',
        'toHaveFrontmatter',
        'toHaveJsonFile',
        'toHaveNote',
        'toHaveOpenTab',
        'toHavePluginData',
        'toHaveWorkspaceNode'
      ] as const
    ) {
      expect(typeof assertion[name]).toBe('function');
    }
  });

  it('should run a matcher through Jest, asynchronously', async () => {
    await expect(expect(null).toHaveFile('a.md')).rejects.toThrow('The vault matchers take the vault as the received value');
  });
});
