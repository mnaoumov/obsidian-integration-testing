import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  describe,
  expect,
  it
} from 'vitest';

import { connectToCdp } from './connect-to-cdp.ts';

// How long the startup plugin holds every animation frame back once the layout is ready, well past the
// Moment the vault is ready: the gap a fresh CI runner's first launch shows, which cannot be caused on demand.
const FRAME_HOLD_IN_MILLISECONDS = 8000;
const TEST_TIMEOUT_IN_MILLISECONDS = 120_000;
const PLUGIN_ID = 'slow-first-frame-probe';

const PLUGIN_SOURCE = `const { Plugin } = require('obsidian');
class P extends Plugin {
  onload() {
    const original = window.requestAnimationFrame;
    this.register(() => { window.requestAnimationFrame = original; });
    this.app.workspace.onLayoutReady(() => {
      const holdEnd = Date.now() + ${String(FRAME_HOLD_IN_MILLISECONDS)};
      window.requestAnimationFrame = (callback) => {
        const remaining = holdEnd - Date.now();
        if (remaining <= 0) {
          this.isHoldOver = true;
          return original.call(window, callback);
        }
        return window.setTimeout(() => { this.isHoldOver = true; original.call(window, callback); }, remaining);
      };
    });
  }
}
module.exports = P; exports.default = P;
`;

describe('a window that draws no frame for seconds after its vault is ready', () => {
  it('is handed over only once it has drawn one', async () => {
    const vaultPath = mkdtempSync(join(tmpdir(), 'slow-first-frame-'));
    const pluginDirectory = join(vaultPath, '.obsidian', 'plugins', PLUGIN_ID);
    mkdirSync(pluginDirectory, { recursive: true });
    writeFileSync(join(pluginDirectory, 'main.js'), PLUGIN_SOURCE);
    writeFileSync(
      join(pluginDirectory, 'manifest.json'),
      JSON.stringify({
        author: 'obsidian-integration-testing',
        description: 'Holds animation frames back after the layout is ready.',
        id: PLUGIN_ID,
        isDesktopOnly: false,
        minAppVersion: '1.0.0',
        name: PLUGIN_ID,
        version: '1.0.0'
      })
    );
    writeFileSync(join(vaultPath, '.obsidian', 'community-plugins.json'), JSON.stringify([PLUGIN_ID]));

    try {
      const connection = await connectToCdp({
        isObsidianAppVisible: false,
        shouldRemoveVaultOnDispose: false,
        vault: vaultPath
      });
      try {
        expect(await connection.invoke(`String(app.plugins.getPlugin('${PLUGIN_ID}').isHoldOver === true)`)).toBe('true');
      } finally {
        await connection.dispose();
      }
    } finally {
      rmSync(vaultPath, { force: true, recursive: true });
    }
  }, TEST_TIMEOUT_IN_MILLISECONDS);
});
