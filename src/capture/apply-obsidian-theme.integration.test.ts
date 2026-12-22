import {
  readFile,
  writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { ObsidianTheme } from './apply-obsidian-theme.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { applyObsidianTheme } from './apply-obsidian-theme.ts';
import { captureObsidianScreenshot } from './capture-obsidian-screenshot.ts';

interface ReloadProbe {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The wrapped config reader increments this counter.
  appearanceReadCount: number;
  readonly originalReadConfigJson: (config: string) => Promise<null | object>;
}

// The probe lives in the harness's per-test fixture record rather than as a
// `window` property of this suite's own.
declare module '../eval/eval-in-obsidian.ts' {
  interface IntegrationTestingFixtures {
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The test installs and clears its probe.
    applyThemeReloadProbe?: ReloadProbe | undefined;
  }
}

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;

/*
 * A vault built in-worker, so its config folder starts with no `appearance.json`
 * at all: the theme exists only where a save puts it, which is the state the
 * reload drops it from. The body starts in whatever theme Obsidian's `system`
 * default resolves to on this host, so every case works relative to it rather
 * than assuming light.
 */
const temporaryVault = new TemporaryVault();
let vaultPath: string;
let initialTheme: ObsidianTheme;
let otherTheme: ObsidianTheme;

beforeAll(async () => {
  await temporaryVault.register();
  vaultPath = temporaryVault.path;
  initialTheme = await readBodyTheme();
  otherTheme = initialTheme === 'dark' ? 'light' : 'dark';
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
});

describe('applyObsidianTheme integration', () => {
  // The control, and deliberately first, while the vault's disk carries no theme.
  // Up to Obsidian 1.16.1 the reload drops the unsaved theme. From 1.16.2 it
  // leaves every key in `vault.unsavedConfig` alone, so the theme stays; the probe
  // then proves the reload ran, or the case would pass for one that never did.
  it('should lose a bare changeTheme to a config reload that lands before the save, unless Obsidian keeps unsaved keys', async () => {
    await installReloadProbe();
    let areUnsavedKeysKept: boolean;
    try {
      areUnsavedKeysKept = await evalInObsidian({
        callback({ app, themeName }): boolean {
          app.changeTheme(themeName);
          // Its own save would hide the loss on a slow host.
          app.vault.requestSaveConfig.cancel();
          return 'unsavedConfig' in app.vault;
        },
        input: { themeName: toThemeName(otherTheme) },
        vaultPath
      });

      await rewriteAppJson();
      await waitForReloadToRead();
    } finally {
      await removeReloadProbe();
    }

    await evalInObsidian({
      async callback({ bodyClass, lib: { waitUntil } }): Promise<void> {
        await waitUntil({
          message: `the body to carry ${bodyClass} after the reload`,
          predicate: () => document.body.classList.contains(bodyClass)
        });
      },
      input: { bodyClass: `theme-${areUnsavedKeysKept ? otherTheme : initialTheme}` },
      vaultPath
    });
  });

  it('should keep the theme it applied through the same reload', async () => {
    await applyObsidianTheme({
      theme: otherTheme,
      vaultPath
    });
    expect(await readBodyTheme()).toBe(otherTheme);

    await installReloadProbe();
    try {
      await rewriteAppJson();
      await waitForReloadToRead();
    } finally {
      await removeReloadProbe();
    }

    expect(await readBodyTheme()).toBe(otherTheme);
  });

  it('should refuse a capture once the theme has left the one it applied', async () => {
    await applyObsidianTheme({
      theme: otherTheme,
      vaultPath
    });
    await evalInObsidian({
      callback({ app, themeName }): void {
        app.changeTheme(themeName);
      },
      input: { themeName: toThemeName(initialTheme) },
      vaultPath
    });

    await expect(captureObsidianScreenshot({ vaultPath })).rejects.toThrow(
      `Refusing to capture a screenshot: applyObsidianTheme applied the ${otherTheme} theme, but the body is now ${initialTheme}`
    );
    expect(await captureObsidianScreenshot({ shouldVerifyTheme: false, vaultPath })).toBeInstanceOf(Uint8Array);

    await applyObsidianTheme({
      theme: initialTheme,
      vaultPath
    });
    expect(await captureObsidianScreenshot({ vaultPath })).toBeInstanceOf(Uint8Array);
  });
});

/**
 * Wraps `readConfigJson` to count the `appearance.json` reads that COMPLETE.
 *
 * A reload that finds nothing to change fires no `config-changed` event, so the
 * case that proves the fix needs another signal that the reload ran. Its read of
 * `appearance.json` is its last await; the rest is synchronous, and the wrapper's
 * own `then` runs ahead of the reload's continuation, so by the time a poll sees
 * the count the reload has finished.
 */
async function installReloadProbe(): Promise<void> {
  await evalInObsidian({
    callback({ app, fixtures }): void {
      const originalReadConfigJson = app.vault.readConfigJson.bind(app.vault);
      const probe: ReloadProbe = {
        appearanceReadCount: 0,
        originalReadConfigJson
      };
      fixtures.applyThemeReloadProbe = probe;
      app.vault.readConfigJson = async (config: string): Promise<null | object> => {
        const result = await originalReadConfigJson(config);
        if (config === 'appearance') {
          probe.appearanceReadCount++;
        }
        return result;
      };
    },
    vaultPath
  });
}

async function readBodyTheme(): Promise<ObsidianTheme> {
  return await evalInObsidian({
    callback(): ObsidianTheme {
      return document.body.classList.contains('theme-dark') ? 'dark' : 'light';
    },
    vaultPath
  });
}

async function removeReloadProbe(): Promise<void> {
  await evalInObsidian({
    callback({ app, fixtures }): void {
      if (fixtures.applyThemeReloadProbe) {
        app.vault.readConfigJson = fixtures.applyThemeReloadProbe.originalReadConfigJson;
      }
      fixtures.applyThemeReloadProbe = undefined;
    },
    vaultPath
  });
}

/**
 * Rewrites `app.json` byte for byte from outside Obsidian, as a sync client or
 * a second tool would, so the only thing that changes is its mtime - which is
 * exactly what makes Obsidian's file watcher run `reloadConfig`.
 */
async function rewriteAppJson(): Promise<void> {
  const appJsonPath = join(vaultPath, '.obsidian', 'app.json');
  let content = '{}';
  try {
    content = await readFile(appJsonPath, 'utf-8');
  } catch {
    // Not written yet: an empty config reads the same to Obsidian.
  }
  await writeFile(appJsonPath, content);
}

function toThemeName(theme: ObsidianTheme): 'moonstone' | 'obsidian' {
  return theme === 'dark' ? 'obsidian' : 'moonstone';
}

async function waitForReloadToRead(): Promise<void> {
  await evalInObsidian({
    async callback({ fixtures, lib: { waitUntil } }): Promise<void> {
      await waitUntil({
        message: 'the config reload the app.json rewrite triggers to read appearance.json',
        predicate: () => (fixtures.applyThemeReloadProbe?.appearanceReadCount ?? 0) > 0
      });
    },
    vaultPath
  });
}
