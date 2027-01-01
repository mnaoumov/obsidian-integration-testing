---
title: Vault matchers
description: Assert files, notes, frontmatter, JSON, plugin data, the active file, tabs, the editor, commands and the workspace with `expect(vault).toHave...` in Vitest or Jest.
sidebar:
    order: 18
---

The vault matchers turn the state of a live vault into one-line assertions. Each one reads the state through `evalInObsidian`, so it works on desktop and Android, and a failure shows what it found: the folder of a missing file, the open tabs, the commands of the same plugin, the workspace tree.

```ts
const vault = getTemporaryVault();

await expect(vault).toHaveFile('Notes/note.md');
await expect(vault).toHaveFrontmatter('Notes/note.md', { tags: expect.arrayContaining(['alpha']) });
await expect(vault).not.toHaveFile('Notes/old.md');
```

Every matcher is asynchronous, so `await` it. The received value is the vault: a `TemporaryVault`, or any `{ path, transport? }`.

## Registering them

They are opt-in.

- **Vitest:** add `obsidian-integration-testing/vitest-matchers` to the integration project's `setupFiles`, after `obsidian-integration-testing/vitest-setup`.
- **Jest:** add `obsidian-integration-testing/jest-matchers` to `setupFilesAfterEnv`. It registers on the `expect` global Jest injects, so `setupFiles`, which runs before `expect` exists, and `injectGlobals: false` both fail with a message saying so.

Either module also declares the matchers on the framework's `Matchers` types (for Jest, both the `expect` package's and `@types/jest`'s `jest.Matchers`). On Vitest 4 that declaration needs `skipLibCheck: true` in your `tsconfig.json`, because it repeats the type parameters Vitest 5 gives `Matchers`. For another framework, pass `obsidianVaultMatchers` from the main entry to its `expect.extend`.

## The matchers

| Matcher | Passes when |
| --- | --- |
| `toHaveFile(path)` | The vault path exists, as a file or a folder |
| `toHaveFileContaining(path, needle)` | The file exists and its text contains `needle` |
| `toHaveFrontmatter(path, expected)` | The note's whole frontmatter equals `expected`; `null` means it has none |
| `toHaveNote(path, { frontmatter?, body?, bodyIncludes? })` | Every field given matches the note |
| `toHaveJsonFile(path, expected?)` | The file holds valid JSON, equal to `expected` when one is given |
| `toHavePluginData(pluginId, expected)` | The plugin's `data.json`, parsed, equals `expected`; `null` means there is none |
| `toHaveActiveFile(path)` | `path` is the active file; `null` means no file is active |
| `toHaveOpenTab(title, viewType?)` | A tab with this title is open, of this view type when one is given |
| `toHaveEditorTextContaining(needle)` | The active editor's text contains `needle` |
| `toHaveCommand(commandId)` | The command is registered |
| `toHaveWorkspaceNode(label)` | The workspace tree has a node with this label: `main`, `left` or `right` for a root split, `split` or `tabs` for another parent, the tab title for a leaf |

Paths are vault-relative and go through Obsidian's `normalizePath`. Files are read through the vault adapter, so a path under `.obsidian` works, and a fresh write is seen without waiting for Obsidian's index.

Frontmatter is split and parsed in the page with Obsidian's own `getFrontMatterInfo` and `parseYaml`, and the body is the text after the frontmatter block. Expected values are compared with the framework's `equals`, so asymmetric matchers such as `expect.any(Number)` work inside them. Frontmatter that does not parse fails `toHaveFrontmatter`, and `toHaveNote` when it expects frontmatter.

A content matcher (`toHaveFileContaining`, `toHaveFrontmatter`, `toHaveNote`, `toHaveJsonFile`) on a path that is not a file, or on frontmatter that does not parse, throws instead of failing, so it fails with `.not` as well: `.not.toHaveFileContaining` on a missing file is an error, not a pass.

## Credits

Ported from the matchers of [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) (MIT). The changes for this harness are listed in the notice at the top of `src/matchers/vault-matchers.ts`.
