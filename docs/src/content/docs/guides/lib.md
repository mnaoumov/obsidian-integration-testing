---
title: The `lib` bag
description: Share your own helpers with serialized callbacks, write notes that actually reach disk, open a settings tab that renders, and set vault config a late reload cannot undo.
sidebar:
    order: 3
---

A callback is serialized with `toString()` and **cannot import modules**, so it cannot reach your utility library directly. Every callback instead receives a `lib` argument: one bag that provider packages populate with their whole (renderer-safe) library, so closures call shared helpers instead of hand-rolling them.

`lib` is `{}` until a provider registers a resolver. The harness's own [trusted-input helpers](/obsidian-integration-testing/guides/user-input/) and the ones below arrive the same way.

## Register a resolver

A provider registers a **renderer-side resolver** with `registerLibResolver` from its per-worker test setup (a `setupFiles` entry — the same place the context resolvers are registered). The resolver runs inside Obsidian and returns an object; every registered resolver's result is merged (`Object.assign`) into the single `lib` bag, so multiple providers compose.

The resolver is serialized too, so it must be self-contained — for example, read a value a fixture plugin published on `window`:

```ts
// provider's setup file (registered via setupFiles)
import { registerLibResolver } from 'obsidian-integration-testing';

registerLibResolver(() => window.__myLibraryModule__);
```

Make `lib` type-safe by augmenting the `Lib` interface. Multiple augmentations merge, mirroring the runtime merge:

```ts
declare module 'obsidian-integration-testing' {
  interface Lib {
    getThing(id: string): Thing;
  }
}

const name = await evalInObsidian({
  callback: ({ lib: { getThing } }) => getThing('a').name
});
```

## `createNote` — a write that is verified to land

**Use `lib.createNote({ content, path })` instead of `app.vault.create` in any suite that may run on Android.** The emulator transport loses roughly **0.9 %** of `vault.create` writes — measured at 7 lost in 800 creates, over two runs of a 400-create stress harness.

What a lost write looks like, captured at the moment of failure and before any repair:

| Probe                                 | Value                   |
| ------------------------------------- | ----------------------- |
| `adapter.stat(path).size`             | `0`                     |
| `adapter.stat(path).size` + 500 ms    | `0`                     |
| `vault.read(file).length`             | `0`                     |
| `vault.cachedRead(file).length`       | `0`                     |
| `file.stat.size` (Obsidian's `TFile`) | `38` — the full content |

So the write is lost **below** Obsidian: `TFile.stat` says it wrote the content, the filesystem holds zero bytes, and it does not heal on its own. It is not a trash/recreate race — creating a fresh, never-used path fails at the same rate as recreating a just-trashed one.

The consequence for a suite is worse than the rate suggests: at ~34 creates per run there is a **~26 %** chance of at least one lost write, and whichever test loses that lottery is the one that fails — on a `waitUntil` for content that was never written. It moves between tests run to run, which is exactly why it reads as a per-test flake rather than one shared cause.

`createNote` creates the note, **reads it back**, and rewrites it through `vault.modify` (which lands correctly) until the content matches, up to three repairs. Verification is by read-back and never by `TFile.stat` — `stat` is precisely the field that lies here. If the content still has not landed, it throws naming the path and both lengths, so a genuinely broken write fails loudly instead of being retried forever. On a transport that does not lose writes the first read matches and nothing is rewritten, so it is safe to use everywhere.

```ts
const heading = await evalInObsidian({
  callback: async ({ app, lib: { createNote, waitUntil }, obsidianModule }) => {
    // Guaranteed on disk before the wait below can depend on it.
    const file = await createNote({ content: '# Title\n', path: 'note.md' });
    await app.workspace.getLeaf().openFile(file);
    await waitUntil({
      message: 'the rendered heading did not appear',
      predicate: () => Boolean(document.querySelector('.markdown-preview-view h1'))
    });
    return document.querySelector('.markdown-preview-view h1')?.textContent ?? null;
  }
});
```

Whether `modify` / `process` writes can be lost the same way is **not** measured — only `create` was stressed — so a content assertion that fails elsewhere may share this cause.

## `openSettingsTab` — a settings tab that actually renders

**Use `lib.openSettingsTab({ tabId })` — never a bare `app.setting.open()` — to put a settings tab on screen.** `app.setting.open()` on its own does nothing a test can observe: `app.setting.containerEl` is built at startup and is never in the document, and `open()` does not attach it, so the modal builds into a detached tree. `open()` returns without throwing and the document you then read, or screenshot, is untouched. Plugins have concluded from this that the settings tab cannot be captured at all.

It can. The container just has to be appended to `document.body` **before** `open()` — and the order is the whole trick. Attaching afterwards is too late: whatever the modal rendered on open has already gone into the detached container, so the modal appears on screen showing the wrong thing while looking entirely successful. `openSettingsTab` does it in the right order for you, then waits until the requested tab has genuinely rendered, and resolves to the setting names it drew.

```ts
import { captureObsidianScreenshot, openObsidianSettingsTab } from 'obsidian-integration-testing';

// From the test body — the usual case for a screenshot suite.
const names = await openObsidianSettingsTab({ tabId: 'my-plugin-id' });
expect(names).toContain('Should handle renames');
await captureObsidianScreenshot();

// From inside a callback that also probes the rendered DOM.
const hasToggle = await evalInObsidian({
  callback: async ({ lib: { openSettingsTab } }) => {
    await openSettingsTab({ tabId: 'my-plugin-id' });
    return Boolean(document.querySelector('.setting-item .checkbox-container'));
  }
});
```

`tabId` is **required**, and that is deliberate. Opening the modal without naming a tab renders nothing at all on a test instance: the modal restores whichever tab the profile last used, and a harness-owned profile has never opened one — so `activeTab` stays `null` and no row is drawn. An id that matches no tab is rejected immediately, listing the ids that do exist, rather than spending the whole timeout looking exactly like the modal-does-not-render symptom. Both core tabs and plugin tabs are searched.

A tab that legitimately draws no `.setting-item-name` rows (Hotkeys, for instance) resolves to an empty array; the render itself has still been waited for. Close the modal again with `app.setting.close()` — the attach is idempotent, so the tab can simply be re-opened afterwards.

## `useInMemoryClipboard` — a clipboard the test owns

**Use `lib.useInMemoryClipboard()` in any test that copies or pastes.** The system clipboard fails a test in two ways. The harness keeps its window hidden and unfocused, and Chromium refuses `navigator.clipboard` to a document that does not have focus. And the system clipboard belongs to whoever uses the machine: a test overwrites it, and anything else running there can change it between the test's write and its read.

`useInMemoryClipboard` replaces the window's clipboard with one held in memory until you restore it:

- `navigator.clipboard`'s `writeText`, `readText`, `write` and `read` (text, HTML and PNG items).
- Electron's `clipboard` module (`readText`, `writeText`, `readHTML`, `writeHTML`, `readImage`, `writeImage`, `read`, `readBuffer`, `write`, `has`, `availableFormats`, `clear`), when the window has `require` and the shell still gives a renderer that module (Electron 45, in the Obsidian 1.16.2 installer, does not). That module is shared by every window, so it is replaced for all of them.
- `electron.remote.clipboard`, the main process's clipboard, in the window and in the main window. Obsidian pastes an image or a file through it. It has the methods the shell's own has: synchronous ones up to Electron 43, promise-based ones from Electron 44.

It returns the clipboard: `text`, `html`, `pngImage` (the bytes) and `filePath` are what it holds now, `writtenTexts` lists every text written, oldest first, and `restore()` puts the original methods back. Seed it with `text`, `html`, `pngImage` or `filePath`, and pass `window` for a popout. A write replaces everything the clipboard held, as on a real one.

`pngImage` is what a copied image looks like to Obsidian, and `filePath` is a file copied in the system's file manager. Only Electron's clipboards hand a file out, so `filePath` has no effect on mobile.

Two routes still reach the system clipboard: code that kept a reference to `electron.remote` from before the clipboard was installed or that calls `require('@electron/remote')`, and a paste the browser itself performs (`webContents.paste()`, a trusted `Mod+V`), whose `ClipboardEvent` Chromium fills in.

```ts
const copied = await evalInObsidian({
  callback: async ({ app, lib: { useInMemoryClipboard } }) => {
    const clipboard = useInMemoryClipboard({ text: 'seeded' });
    try {
      await app.commands.executeCommandById('my-plugin:copy-link');
      return clipboard.text;
    } finally {
      clipboard.restore();
    }
  }
});
expect(copied).toBe('[[Note]]');
```

The clipboard stays installed across evaluations, so a test can install it in one callback, trigger the copy in another, and read it in a third with `lib.getInMemoryClipboard()`, which returns `null` once nothing is installed. Restore it in a `finally` or an `afterEach`: an installed clipboard answers every later test in that window. Installing a second one restores the first.

The clipboard is also `Disposable` where the renderer has `Symbol.dispose` (Electron 35, Chromium 134, and later). Prefer `try`/`finally` inside a callback all the same: a bundler that lowers `using` puts its helper at the top of the test module, outside the callback, and a serialized callback cannot reach it.

## `useVaultConfig` — vault settings a late reload cannot undo

**Use `lib.useVaultConfig({ values })` or `lib.withVaultConfig({ values, callback })` instead of a bare `app.vault.setConfig` in a test.** A bare `setConfig` can be undone a second later. Obsidian saves the change to `app.json` through a 1 s debounce, its file watcher sees the write and calls `vault.reloadConfig`, a 500 ms debouncer, and on a slow device that reload can read a value saved earlier and overwrite the one the test has set since. A plugin's Android suite failed this way twice in a row. Obsidian 1.16.2 and later leave a value that is not saved yet alone, but a reload there still drops a saved one that another program, such as a sync client, has changed in `app.json`. The override holds both off.

`useVaultConfig`:

1. holds `vault.reloadConfig` off: it cancels a reload already queued, then replaces it with a function that does nothing;
2. records whether the vault had each key, and its value;
3. sets the values and saves them to `app.json` at once.

`restore()` puts each key back (it deletes a key the vault did not have, so Obsidian's default applies again), saves, and only then lets `reloadConfig` through again, so a later reload finds nothing on disk newer than what is in memory. A change made to `app.json` by another program while the override is installed is not read until the next reload after `restore()`.

For a flow inside one callback, `withVaultConfig` restores by itself, even when the callback throws:

```ts
const spellcheck = await evalInObsidian({
  callback: ({ app, lib: { withVaultConfig } }) =>
    withVaultConfig({
      callback: async () => {
        await app.commands.executeCommandById('my-plugin:open-picker');
        return document.querySelector('.prompt-input')?.getAttribute('spellcheck') ?? null;
      },
      values: { spellcheck: true }
    })
});
```

A flow spread over several `evalInObsidian` calls keeps the override on a `ContextId`, and restores it in a Node `finally`:

```ts
const contextId = new ContextId<{ override?: VaultConfigOverride }>();
try {
  await evalInObsidian({
    callback: async ({ context, lib: { useVaultConfig } }) => {
      context.override = await useVaultConfig({ values: { spellcheck: true } });
    },
    contextId
  });
  // ... more evaluations, each well inside the per-eval cap ...
} finally {
  await evalInObsidian({
    callback: async ({ context }) => {
      await context.override?.restore();
    },
    contextId
  });
  await contextId.dispose();
}
```

`lib.getVaultConfigOverride()` returns the installed override, or `null`, so an `afterEach` can restore one a failed test left behind. Installing a second override restores the first. `heldReloadCount` says how many reloads were held off. The override is also `AsyncDisposable` where the renderer has `Symbol.asyncDispose`; prefer `try`/`finally` inside a callback for the reason given for the clipboard above.

## Related

- [`registerLibResolver` API reference](/obsidian-integration-testing/api/namespace/lib-registry/registerLibResolver/)
- [`Lib` API reference](/obsidian-integration-testing/api/eval/eval-in-obsidian/Lib/)
- [`openObsidianSettingsTab` API reference](/obsidian-integration-testing/api/namespace/open-obsidian-settings-tab/openObsidianSettingsTab/)
