/**
 * @file
 *
 * The page half of the vault matchers: one `evalInObsidian` read per kind of state a matcher asserts on. Each read
 * returns the actual state, so a failure message can show it.
 *
 * The matchers are ported from [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) (MIT); the notice, and
 * what was kept and changed, is in `vault-matchers.ts`.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian) covered by integration tests, not unit tests. */

import type { ObsidianTransport } from '../transport/transport.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';

/**
 * At most this many entries are listed in a state that names its neighbors, such as the folder of a missing file.
 */
export const MAX_VAULT_STATE_LISTED_ENTRY_COUNT = 30;

/**
 * Parameters for {@link readCommandState}.
 */
export interface ReadCommandStateParams extends VaultStateReadTarget {
  /**
   * The command id.
   */
  readonly commandId: string;
}

/**
 * Parameters for {@link readNoteState}.
 */
export interface ReadNoteStateParams extends VaultStateReadTarget {
  /**
   * The vault-relative path.
   */
  readonly path: string;

  /**
   * Whether to split a file as a note.
   */
  readonly shouldParseNote: boolean;
}

/**
 * Parameters for {@link readPluginDataState}.
 */
export interface ReadPluginDataStateParams extends VaultStateReadTarget {
  /**
   * The plugin id.
   */
  readonly pluginId: string;
}

/**
 * The active file and the files open in tabs.
 */
export interface VaultActiveFileState {
  /**
   * The files open in tabs, vault-relative.
   */
  readonly openFilePaths: readonly string[];

  /**
   * The active file, or `null` when no file is active.
   */
  readonly path: null | string;
}

/**
 * Whether a command exists, and the commands it could have been meant as.
 */
export interface VaultCommandState {
  /**
   * Whether the command is registered.
   */
  readonly isRegistered: boolean;

  /**
   * Registered commands of the same plugin (the part before `:`), or containing the id, capped.
   */
  readonly similarCommandIds: readonly string[];
}

/**
 * The active editor's text.
 */
export interface VaultEditorState {
  /**
   * The file the active editor shows, or `null`.
   */
  readonly filePath: null | string;

  /**
   * The active editor's text, or `null` when no editor is active.
   */
  readonly text: null | string;
}

/**
 * What a vault path holds.
 */
export interface VaultFileState {
  /**
   * What the path is.
   */
  readonly kind: 'file' | 'folder' | 'missing';

  /**
   * The entries of the parent folder, capped, when the path is missing; `null` when the parent folder is missing too
   * or the path exists.
   */
  readonly parentEntries: null | readonly string[];

  /**
   * The parent folder, vault-relative (`''` for the vault root).
   */
  readonly parentPath: string;

  /**
   * The normalized vault-relative path.
   */
  readonly path: string;

  /**
   * The file's text, or `null` when it is not a file.
   */
  readonly text: null | string;
}

/**
 * A note's text split the way Obsidian splits it.
 */
export interface VaultNoteParts {
  /**
   * The text after the frontmatter block.
   */
  readonly body: string;

  /**
   * The parsed frontmatter, `null` when the note has none.
   */
  readonly frontmatter: null | Record<string, unknown>;

  /**
   * The YAML error, when the frontmatter block does not parse.
   */
  readonly frontmatterError: null | string;
}

/**
 * What a vault path holds, and its note parts when it is a file.
 */
export interface VaultNoteState {
  /**
   * The path.
   */
  readonly file: VaultFileState;

  /**
   * The note parts, `null` when the path is not a file.
   */
  readonly note: null | VaultNoteParts;
}

/**
 * A plugin's `data.json`.
 */
export interface VaultPluginDataState {
  /**
   * The vault-relative path of `data.json`.
   */
  readonly dataPath: string;

  /**
   * Whether the plugin is installed (has a manifest).
   */
  readonly isInstalled: boolean;

  /**
   * The text of `data.json`, or `null` when it does not exist.
   */
  readonly text: null | string;
}

/**
 * Which window a read targets.
 */
export interface VaultStateReadTarget {
  /**
   * The transport driving the window, or the ambient one.
   */
  readonly transport?: ObsidianTransport | undefined;

  /**
   * The vault whose window to read.
   */
  readonly vaultPath: string;
}

/**
 * One open tab.
 */
export interface VaultTabState {
  /**
   * The tab's title.
   */
  readonly title: string;

  /**
   * The tab's view type.
   */
  readonly viewType: string;
}

/**
 * One node of the workspace tree.
 */
export interface VaultWorkspaceNode {
  /**
   * The child nodes.
   */
  readonly children: readonly VaultWorkspaceNode[];

  /**
   * `main`, `left` or `right` for a root split, `split` or `tabs` for another parent, the tab title for a leaf.
   */
  readonly label: string;

  /**
   * The view type of a leaf, else `null`.
   */
  readonly viewType: null | string;
}

interface EvalTarget {
  readonly transport?: ObsidianTransport;
  readonly vaultPath: string;
}

/**
 * Reads the active file and the files open in tabs.
 *
 * @param target - Which window.
 * @returns The state.
 */
export async function readActiveFileState(target: VaultStateReadTarget): Promise<VaultActiveFileState> {
  return await evalInObsidian({
    callback({ app }): VaultActiveFileState {
      const openFilePaths: string[] = [];
      app.workspace.iterateAllLeaves((leaf) => {
        const state = leaf.getViewState().state;
        const file = state?.['file'];
        if (typeof file === 'string' && !openFilePaths.includes(file)) {
          openFilePaths.push(file);
        }
      });
      return { openFilePaths, path: app.workspace.getActiveFile()?.path ?? null };
    },
    ...toEvalTarget(target)
  });
}

/**
 * Reads whether a command is registered.
 *
 * @param params - Which window, and the command id.
 * @returns The state.
 */
export async function readCommandState(params: ReadCommandStateParams): Promise<VaultCommandState> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
  type Input = {
    readonly commandId: string;
    readonly maxCount: number;
  };
  return await evalInObsidian<Input, VaultCommandState>({
    callback({ app, commandId, maxCount }): VaultCommandState {
      const ids = Object.keys(app.commands.commands).sort();
      const separatorIndex = commandId.indexOf(':');
      const prefix = separatorIndex === -1 ? null : commandId.slice(0, separatorIndex + 1);
      const similarCommandIds = ids
        .filter((id) => id !== commandId && (prefix === null ? id.includes(commandId) : id.startsWith(prefix)))
        .slice(0, maxCount);
      return { isRegistered: ids.includes(commandId), similarCommandIds };
    },
    input: { commandId: params.commandId, maxCount: MAX_VAULT_STATE_LISTED_ENTRY_COUNT },
    ...toEvalTarget(params)
  });
}

/**
 * Reads the active editor's text.
 *
 * @param target - Which window.
 * @returns The state.
 */
export async function readEditorState(target: VaultStateReadTarget): Promise<VaultEditorState> {
  return await evalInObsidian({
    callback({ app }): VaultEditorState {
      const activeEditor = app.workspace.activeEditor;
      const editor = activeEditor?.editor;
      return { filePath: activeEditor?.file?.path ?? null, text: editor ? editor.getValue() : null };
    },
    ...toEvalTarget(target)
  });
}

/**
 * Reads what a vault path holds, and its note parts when it is a file.
 *
 * @param params - Which window, the path, and whether to split the file as a note.
 * @returns The state.
 */
export async function readNoteState(params: ReadNoteStateParams): Promise<VaultNoteState> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
  type Input = {
    readonly maxCount: number;
    readonly path: string;
    readonly shouldParseNote: boolean;
  };
  return await evalInObsidian<Input, VaultNoteState>({
    async callback({ app, maxCount, obsidianModule, path, shouldParseNote }): Promise<VaultNoteState> {
      const adapter = app.vault.adapter;
      const normalizedPath = obsidianModule.normalizePath(path);
      const slashIndex = normalizedPath.lastIndexOf('/');
      const parentPath = slashIndex === -1 ? '' : normalizedPath.slice(0, slashIndex);
      const stat = await adapter.stat(normalizedPath);
      if (!stat) {
        const parentListPath = parentPath === '' ? '/' : parentPath;
        let parentEntries: null | string[] = null;
        if (await adapter.exists(parentListPath)) {
          const listed = await adapter.list(parentListPath);
          parentEntries = [...listed.folders.map((folder) => `${folder}/`), ...listed.files]
            // `list` returns vault-relative paths; keep the names, which is what the parent folder holds.
            .map((entry) => {
              const name = entry.endsWith('/') ? entry.slice(0, -1) : entry;
              return entry.slice(name.lastIndexOf('/') + 1);
            })
            .sort()
            .slice(0, maxCount);
        }
        return { file: { kind: 'missing', parentEntries, parentPath, path: normalizedPath, text: null }, note: null };
      }
      if (stat.type === 'folder') {
        return { file: { kind: 'folder', parentEntries: null, parentPath, path: normalizedPath, text: null }, note: null };
      }
      const text = await adapter.read(normalizedPath);
      const file: VaultFileState = { kind: 'file', parentEntries: null, parentPath, path: normalizedPath, text };
      if (!shouldParseNote) {
        return { file, note: null };
      }
      const info = obsidianModule.getFrontMatterInfo(text);
      const body = text.slice(info.contentStart);
      if (!info.exists) {
        return { file, note: { body, frontmatter: null, frontmatterError: null } };
      }
      try {
        const parsed: unknown = obsidianModule.parseYaml(info.frontmatter);
        const frontmatter = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : {};
        return { file, note: { body, frontmatter, frontmatterError: null } };
      } catch (error: unknown) {
        return { file, note: { body, frontmatter: null, frontmatterError: error instanceof Error ? error.message : String(error) } };
      }
    },
    input: { maxCount: MAX_VAULT_STATE_LISTED_ENTRY_COUNT, path: params.path, shouldParseNote: params.shouldParseNote },
    ...toEvalTarget(params)
  });
}

/**
 * Reads a plugin's `data.json`.
 *
 * @param params - Which window, and the plugin id.
 * @returns The state.
 */
export async function readPluginDataState(params: ReadPluginDataStateParams): Promise<VaultPluginDataState> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
  type Input = {
    readonly pluginId: string;
  };
  return await evalInObsidian<Input, VaultPluginDataState>({
    async callback({ app, pluginId }): Promise<VaultPluginDataState> {
      const manifest = app.plugins.manifests[pluginId];
      const directory = manifest?.dir ?? `${app.vault.configDir}/plugins/${pluginId}`;
      const dataPath = `${directory}/data.json`;
      const text = await app.vault.adapter.exists(dataPath) ? await app.vault.adapter.read(dataPath) : null;
      return { dataPath, isInstalled: manifest !== undefined, text };
    },
    input: { pluginId: params.pluginId },
    ...toEvalTarget(params)
  });
}

/**
 * Reads the open tabs.
 *
 * @param target - Which window.
 * @returns The tabs, in workspace order.
 */
export async function readTabsState(target: VaultStateReadTarget): Promise<readonly VaultTabState[]> {
  return await evalInObsidian({
    callback({ app }): VaultTabState[] {
      const tabs: VaultTabState[] = [];
      app.workspace.iterateAllLeaves((leaf) => {
        tabs.push({ title: leaf.getDisplayText(), viewType: leaf.view.getViewType() });
      });
      return tabs;
    },
    ...toEvalTarget(target)
  });
}

/**
 * Reads the workspace tree: the three root splits and everything under them.
 *
 * @param target - Which window.
 * @returns The root nodes.
 */
export async function readWorkspaceState(target: VaultStateReadTarget): Promise<readonly VaultWorkspaceNode[]> {
  return await evalInObsidian({
    callback({ app, obsidianModule }): VaultWorkspaceNode[] {
      function toNode(item: unknown, label: null | string): VaultWorkspaceNode {
        if (item instanceof obsidianModule.WorkspaceLeaf) {
          return { children: [], label: label ?? item.getDisplayText(), viewType: item.view.getViewType() };
        }
        const parent = item instanceof obsidianModule.WorkspaceParent ? item : null;
        const children = parent ? parent.children.map((child) => toNode(child, null)) : [];
        const type = parent instanceof obsidianModule.WorkspaceTabs ? 'tabs' : 'split';
        return { children, label: label ?? type, viewType: null };
      }
      return [
        toNode(app.workspace.rootSplit, 'main'),
        toNode(app.workspace.leftSplit, 'left'),
        toNode(app.workspace.rightSplit, 'right')
      ];
    },
    ...toEvalTarget(target)
  });
}

function toEvalTarget(target: VaultStateReadTarget): EvalTarget {
  return target.transport === undefined ? { vaultPath: target.vaultPath } : { transport: target.transport, vaultPath: target.vaultPath };
}

/* v8 ignore stop */
