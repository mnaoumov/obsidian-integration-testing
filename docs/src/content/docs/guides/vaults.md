---
title: Vaults and fixtures
description: Temporary vaults, fixture files written before Obsidian opens, demo-vault seeding, and non-plugin consumers.
sidebar:
    order: 4
---

Every run works against a temporary vault. The global setup creates one for you; `TemporaryVault` lets you create more, and `populate` puts fixture files in either.

The same `populate` map shape is used everywhere: `path` → file content, a path ending with `/` and empty content creates an empty folder, and parent directories are created automatically.

## A disposable vault of your own

```ts
import type { TFile } from 'obsidian';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ContextId, evalInObsidian, TemporaryVault } from 'obsidian-integration-testing';

interface Context {
  file: TFile;
}

const vault = new TemporaryVault();

vault.populate({
  'note.md': '# Hello',
  'folder/nested.md': 'nested content'
});

const contextId = new ContextId<Context>();

beforeAll(async () => {
  await vault.register();

  // Resolve the pre-populated file into a TFile and store it in the context
  await evalInObsidian({
    contextId,
    callback: async ({ app, context }) => {
      const file = app.vault.getFileByPath('note.md');
      if (!file) {
        throw new Error('File not found');
      }
      context.file = file;
    },
    vaultPath: vault.path
  });
});

afterAll(async () => {
  await contextId.dispose(vault.path);
  await vault.dispose();
});

it('should read a pre-populated file', async () => {
  const content = await evalInObsidian({
    callback: ({ app }) => app.vault.adapter.read('note.md'),
    vaultPath: vault.path
  });
  expect(content).toBe('# Hello');
});
```

Both `TemporaryVault` and `ContextId` implement `AsyncDisposable`, so `await using` handles cleanup.

### `dispose()` deletes only a directory the handle created

`dispose()` always unregisters the vault from Obsidian, but it removes the **directory** only when that handle is the one that created it — a `new TemporaryVault()` with no path, as above. A handle built over a path you supplied unregisters and leaves the files where they are.

That is what makes the handle `getTemporaryVault()` returns safe: it wraps the vault the global setup provisioned for the whole run, so an `afterAll(() => vault.dispose())` that looks symmetric would otherwise delete the directory out from under the open window and every test file that had not run yet.

Pass `shouldRemoveDirectoryOnDispose` to override the default in either direction:

```ts
// Delete a directory this handle did not create.
const vault = new TemporaryVault(myScratchPath, { shouldRemoveDirectoryOnDispose: true });
```

## Pre-populate before Obsidian opens

For large fixtures, write the files **before** Obsidian opens the vault, so its startup scan indexes them in a single pass. Writing thousands of notes *after* open and forcing a re-scan is far slower and less reliable.

### Vitest

Create your own `globalSetup` module with `createSetup({ populate })` and point the config at it. `populate` is a thunk, so a large fixture is built on demand, once, in the setup process:

```ts
// integration-global-setup.ts
import { createSetup } from 'obsidian-integration-testing/vitest-global-setup-plugin';

export const { setup, teardown } = createSetup({
  populate: () => ({
    'note.md': '# Hello',
    'folder/nested.md': 'nested content'
  })
});
```

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./integration-global-setup.ts']
  }
});
```

### Jest

The same `createSetup({ populate })` factory, but Jest needs `globalSetup` and `globalTeardown` to be separate modules, each with a **default-export** function. Build the pair once in a shared module and re-export each half as a default:

```ts
// integration-global-setup.ts — shared createSetup pair
import { createSetup } from 'obsidian-integration-testing/jest-global-setup-plugin';

export const { setup, teardown } = createSetup({
  populate: () => ({
    'note.md': '# Hello',
    'folder/nested.md': 'nested content'
  })
});

export default setup;
```

```ts
// integration-global-teardown.ts
import { teardown } from './integration-global-setup.ts';

export default teardown;
```

```ts
// jest.config.ts
export default {
  globalSetup: '<rootDir>/integration-global-setup.ts',
  globalTeardown: '<rootDir>/integration-global-teardown.ts'
};
```

Both files share the same `createSetup` instance through the common module, so `teardown` cleans up exactly what `setup` created.

### Manual

When wiring `TemporaryVault` yourself, without a framework global setup, call `vault.populate()` before `vault.register()`, as shown above.

On Android the vault Obsidian opens is a copy on the device. To add files after `register()`, call `vault.populate()` and then `await vault.syncToDevice()`. When it resolves, the files and folders are in `app.vault`, so a test needs no wait of its own. Obsidian leaves out hidden files, such as those under `.obsidian/`. On desktop the call does nothing: Obsidian reads the files where `populate` wrote them, and its file watcher reports them a moment later.

## The Obsidian settings the harness writes

The global setup writes four settings into its vault's `app.json` before Obsidian opens it, because no user is there to answer or see what Obsidian's own defaults do:

| Setting | Value | What Obsidian's own default does |
| --- | --- | --- |
| `alwaysUpdateLinks` | `true` | A rename that touches links waits for an answer to a dialog. |
| `mobileNativeInterface` | `false` | From Obsidian 1.16.0, a phone draws menus, notices and search fields outside the page, where a test cannot read or press them. |
| `settingsPopoutWindow` | `false` | The settings open in a second window. |
| `trashOption` | `'local'` | `app.fileManager.trashFile` sends the file to the system trash of the machine, and Obsidian freezes if that trash does not work. |

The first three replace the values your own `app.json` in `populate` has for these keys. `trashOption` is written only when your `app.json` does not have it. With `'local'`, a trashed file goes to the `.trash` folder of the vault. A test that needs another value sets it for its own length with `withAppConfig`, which puts the old one back:

```ts
import { withAppConfig } from 'obsidian-integration-testing';

await withAppConfig({
  configKey: 'mobileNativeInterface',
  value: true,
  callback: async () => {
    // The native interface is on here.
  }
});
```

A vault you register yourself on Android gets `mobileNativeInterface: false` only when it has no `app.json` of its own. If you populate one, put the key in it.

A vault you register yourself gets none of the other settings. If a test there trashes a file, put `"trashOption": "local"` in the `app.json` you populate.

## Seed a plugin's `demo-vault/`

A plugin's committed `demo-vault/` often needs more than the plugin under test — `CodeScript Toolkit` (`fix-require-modules`) to run its `codescript-toolkit-button` blocks, say, or the `demo-vault-helper` bootstrap. Two pieces make that a one-liner:

- **`enableCommunityPlugins`** — a `createSetup` option listing community-plugin ids to enable **in addition to** the plugin under test, after it is enabled. Each id's built files must already be in the vault (seed them below). It replaces the hand-rolled `beforeAll` that turned off restricted mode and called `enablePlugin(...)` in every demo-vault test.
- **`buildDemoVaultPopulate`** — reads the repo's `demo-vault/` tree, carries over selected `.obsidian/*` config (`app.json`, `appearance.json`, `core-plugins.json` by default), and seeds each injected plugin's binaries (plus an optional `data.json`), returning a `populate` map.

```ts
// integration-global-setup.ts
import { join } from 'node:path';
import { buildDemoVaultPopulate } from 'obsidian-integration-testing';
import { createSetup } from 'obsidian-integration-testing/vitest-global-setup-plugin';

const CST_ID = 'fix-require-modules';

export const { setup, teardown } = createSetup({
  // Turn on the seeded extra plugins (the plugin under test is enabled automatically).
  enableCommunityPlugins: [CST_ID],
  populate: () =>
    buildDemoVaultPopulate({
      demoVaultPath: join(process.cwd(), 'demo-vault'),
      // CST binaries come from the demo vault's local (gitignored) install; `data` writes its data.json.
      injectPlugins: [{ pluginId: CST_ID, data: { modulesRoot: '_assets' } }]
    })
});
```

`enableCommunityPlugins` also composes with `installPlugin: false`, enabling extras into an otherwise plugin-less vault.

### Install the injected plugins headlessly

An injected plugin's built files are **not in git** — `.obsidian/plugins/*` is gitignored — so a fresh clone, a new machine, or CI has nothing to seed and `buildDemoVaultPopulate` throws. Since a release preflight runs the integration tests, that is enough to block cutting a release. Two headless remedies, both of which download the plugin's published GitHub release assets into `demo-vault/.obsidian/plugins/<id>/` — the same folder Obsidian itself would have produced, so the shipped `*-demo-vault.zip` — which unzips into a single `*-demo-vault-<version>` folder — is unaffected:

- **`buildDemoVaultPopulateAsync`** — the self-healing drop-in. It installs whatever is missing and then builds the very same map, so the setup above needs one identifier changed and an `await`-able thunk (both the Vitest and Jest adapters accept a `populate` thunk that returns a promise):

  ```ts
  import { buildDemoVaultPopulateAsync } from 'obsidian-integration-testing';

  export const { setup, teardown } = createSetup({
    enableCommunityPlugins: [CST_ID],
    populate: () =>
      buildDemoVaultPopulateAsync({
        demoVaultPath: join(process.cwd(), 'demo-vault'),
        injectPlugins: [{ pluginId: CST_ID, data: { modulesRoot: '_assets' } }]
      })
  });
  ```

- **`bootstrap-demo-vault`** — the one-off CLI, for repairing a checkout without touching the setup:

  ```sh
  npx obsidian-integration-testing bootstrap-demo-vault
  npx obsidian-integration-testing bootstrap-demo-vault --plugin fix-require-modules --version 13.6.11
  ```

  With no `--plugin` it installs every id already present under `.obsidian/plugins/`, except the plugin the repo itself builds (the id in the `manifest.json` beside `demo-vault/`) and any plugin Obsidian's community registry does not list, such as `demo-vault-helper`; both are reported as skipped. A plugin named with `--plugin` is installed or fails. `--force` re-downloads plugins that are already installed; `--repo owner/name`, `--version <tag>` and `--min-version <version>` apply to a single `--plugin`.

### Keep an injected plugin current: `minVersion`

A plugin that is already installed is normally left alone, so a warm checkout keeps whatever version it first downloaded — for good, because the folder is gitignored. When the demo vault comes to depend on something only a newer release serves, a fresh clone passes while every machine with an old copy fails, and the error names the demo script rather than the plugin. Declare the floor on the injected plugin:

```ts
injectPlugins: [{ pluginId: CST_ID, minVersion: '13.8.0', data: { modulesRoot: '_assets' } }]
```

An installed copy whose `manifest.json` reports an older version (or none) is **stale**. `buildDemoVaultPopulateAsync` re-downloads it; the synchronous `buildDemoVaultPopulate` refuses it, naming both versions and the remedies. The CLI cannot read the setup, so it judges staleness only by the `--min-version` and `--version` it is given, and the refusal names the exact command, with that plugin's `--plugin`, `--repo`, `--version` and `--min-version` filled in. A pinned `version` is held the same way: a copy reporting any other version is stale too. Neither applies to a plugin read from an explicit `sourceDirectory`. Every seeded plugin's version is logged, so the copy a run actually used is in its log.

Each id resolves to its GitHub repository through **Obsidian's own community plugin registry** — the same `id` → `repo` table the in-app community browser installs from — so nothing is hardcoded. Pass `repo` on the injected plugin to skip that lookup (or to bootstrap a plugin that is not listed there), and `version` to pin a release tag instead of taking the latest.

An injected plugin that names an explicit `sourceDirectory` is deliberately **excluded**: that points at a local build output, not somewhere to download a release into. `buildDemoVaultPopulate` stays synchronous and keeps throwing — `fetch` has no synchronous form — but its message now names both remedies above.

## Non-plugin consumers

If your project is **not** a plugin — a tool that only needs a registered, empty vault to `evalInObsidian` against, such as a typings crawler — point `globalSetup` at the **`-no-plugin`** entry point instead of `-plugin`. It still launches one owned, off-screen Obsidian instance and publishes its endpoint to workers so each worker attaches to it, but it skips reading `dist/manifest.json`, copying a plugin, writing `community-plugins.json`, and enabling a plugin. No wrapper module is needed:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['obsidian-integration-testing/vitest-global-setup-no-plugin']
  }
});
```

```ts
// your.integration.test.ts — read the empty registered vault's path
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-no-plugin';
```

For Jest, use `obsidian-integration-testing/jest-global-setup-no-plugin` (`globalSetup`) plus `obsidian-integration-testing/jest-global-teardown-no-plugin` (`globalTeardown`). If you also need to pre-populate that empty vault, build the pair yourself with `createSetup({ installPlugin: false, populate })` from the `-plugin` factory and re-export its `setup` / `teardown`, following the wrapper pattern above.

## Related

- [`TemporaryVault` API reference](/obsidian-integration-testing/api/vault/temporary-vault/TemporaryVault/)
- [`buildDemoVaultPopulate` API reference](/obsidian-integration-testing/api/vault/demo-vault/demo-vault-populate/buildDemoVaultPopulate/)
- [Leftover cleanup](/obsidian-integration-testing/guides/leftover-cleanup/) — what happens to vaults a dead run left behind.
