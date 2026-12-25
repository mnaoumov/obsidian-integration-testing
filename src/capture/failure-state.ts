/**
 * @file
 *
 * Records and reads the state a failed test leaves: an in-page recorder for console messages, runtime errors and
 * notices, installed or reset at the start of every test, and one bounded read of the DOM, the recorder, the active
 * file, the editor, the tabs, the layout and the plugin under test's `data.json` when it fails.
 *
 * Ported from [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) (MIT); the notice, and what was kept and
 * changed, is in `failure-state-options.ts`.
 *
 * Both halves go through `evalInObsidian`, so they work on Android as on desktop, and neither throws: a test that
 * failed because the instance died must still report its own failure.
 */

/* v8 ignore start -- Integration-time code (drives a live Obsidian) covered by integration tests, not unit tests. */

import type { PageStateHolder } from '../namespace/page-state.ts';
import type { ObsidianTransport } from '../transport/transport.ts';
import type {
  FailureStateConsoleMessage,
  FailureStateEditor,
  FailureStateNotice,
  FailureStateNotices,
  FailureStatePart,
  FailureStatePluginData,
  FailureStateRead,
  FailureStateRuntimeError
} from './failure-state-options.ts';

import { errorToString } from '../error-to-string.ts';
import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { log } from '../log.ts';
import { MAX_FAILURE_STATE_RECORDED_ENTRY_COUNT } from './failure-state-options.ts';

/**
 * How long installing or resetting the recorder may take at the start of a test before the test goes on without
 * it. Short, because it runs before every test: a dead instance must not hold each one for long.
 */
export const FAILURE_STATE_RECORDER_START_TIMEOUT_IN_MILLISECONDS = 10_000;

/**
 * Parameters for {@link readFailureState}.
 */
export interface ReadFailureStateParams {
  /**
   * The plugin under test, whose `data.json` to read, or `null` for none.
   */
  readonly pluginId: null | string;

  /**
   * The transport driving the window.
   */
  readonly transport: ObsidianTransport;

  /**
   * The vault whose window to read.
   */
  readonly vaultPath: string;
}

/**
 * Parameters for {@link startFailureStateRecorder}.
 */
export interface StartFailureStateRecorderParams {
  /**
   * The transport driving the window.
   */
  readonly transport: ObsidianTransport;

  /**
   * The vault whose window to record.
   */
  readonly vaultPath: string;
}

// The recorder's state is page state in the harness namespace, because the install and the read are separate
// evaluations. The key is spelled out in each closure, which is serialized and cannot reach module scope; the holder
// is kept local, like every other holder of the harness namespace, so it never leaks into consumer types.
type RecorderHolder = PageStateHolder<RecorderPageState>;

interface RecorderPageState {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The recorder is created on first use and lives on the page.
  failureState?: RecorderState;
}

interface RecorderState {
  readonly consoleMessages: FailureStateConsoleMessage[];
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Changed when a cap is passed in again.
  maxEntryCount: number;
  readonly notices: FailureStateNotice[];
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Set on every reset.
  resetAtInMilliseconds: number;
  readonly runtimeErrors: FailureStateRuntimeError[];
}

/**
 * Reads a failed test's state from its window. Never throws: each part that cannot be read carries its error, and an
 * evaluation that fails as a whole gives every part that error.
 *
 * @param params - Which window, and the plugin under test.
 * @returns The page's answer.
 */
export async function readFailureState(params: ReadFailureStateParams): Promise<FailureStateRead> {
  const { pluginId, transport, vaultPath } = params;

  try {
    // `type`, not `interface`: `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
    // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- See above.
    type ReadInput = {
      readonly pluginId: null | string;
    };

    return await evalInObsidian<ReadInput, FailureStateRead>({
      async callback({ app, pluginId: pluginIdInPage }): Promise<FailureStateRead> {
        async function readPart<T>(read: () => Promise<T> | T): Promise<FailureStatePart<T>> {
          try {
            return { value: await read() };
          } catch (error: unknown) {
            return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
          }
        }

        // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the failure-state recorder is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
        const recorder = (globalThis as unknown as RecorderHolder).__obsidianIntegrationTesting.state.failureState;
        function requireRecorder(): RecorderState {
          if (!recorder) {
            throw new Error('The recorder was not installed in this page: the test started before the worker reached Obsidian, or the page reloaded since.');
          }
          return recorder;
        }

        const activeFile = app.workspace.getActiveFile();
        const markdownFile = activeFile?.extension === 'md' ? activeFile : null;

        return {
          activeFile: await readPart(() => activeFile?.path ?? null),
          activeNote: await readPart(async () => markdownFile ? await app.vault.read(markdownFile) : null),
          activeNoteFrontmatter: await readPart(() => markdownFile ? app.metadataCache.getFileCache(markdownFile)?.frontmatter ?? null : null),
          consoleMessages: await readPart(() => requireRecorder().consoleMessages),
          dom: await readPart(() => {
            // The whole body, so modals and notices are in it beside the workspace. Input values other than
            // passwords are copied into attributes, scripts, styles and SVG contents are dropped, and every tag
            // starts a line, so the file stays small and searchable.
            const body = document.body.cloneNode(true);
            if (!(body instanceof HTMLElement)) {
              throw new TypeError('The body did not clone as an element.');
            }
            const fieldSelector = 'input:not([type="password"]), textarea';
            const liveFields = [...document.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(fieldSelector)];
            for (const [index, field] of body.querySelectorAll(fieldSelector).entries()) {
              field.setAttribute('value', liveFields[index]?.value ?? '');
            }
            for (const removed of body.querySelectorAll('script, style')) {
              removed.remove();
            }
            for (const svg of body.querySelectorAll('svg')) {
              svg.replaceChildren();
            }
            return body.outerHTML.replaceAll('><', '>\n<');
          }),
          editor: await readPart((): FailureStateEditor | null => {
            const activeEditor = app.workspace.activeEditor;
            const editor = activeEditor?.editor;
            if (!editor) {
              return null;
            }
            return {
              filePath: activeEditor.file?.path ?? null,
              selections: editor.listSelections(),
              text: editor.getValue()
            };
          }),
          notices: await readPart((): FailureStateNotices => ({
            raised: requireRecorder().notices,
            visible: [...document.querySelectorAll('.notice-container > .notice')].map((notice) => (notice.querySelector('.notice-message') ?? notice).textContent)
          })),
          pluginData: pluginIdInPage === null
            ? null
            : await readPart(async (): Promise<FailureStatePluginData> => {
              const directory = app.plugins.manifests[pluginIdInPage]?.dir ?? `${app.vault.configDir}/plugins/${pluginIdInPage}`;
              const dataPath = `${directory}/data.json`;
              const isExists = await app.vault.adapter.exists(dataPath);
              return { path: dataPath, text: isExists ? await app.vault.adapter.read(dataPath) : null };
            }),
          runtimeErrors: await readPart(() => requireRecorder().runtimeErrors),
          tabs: await readPart(() => {
            const mostRecentLeaf = app.workspace.getMostRecentLeaf();
            const rootNames = new Map<unknown, string>([
              [app.workspace.leftSplit, 'left'],
              [app.workspace.rightSplit, 'right'],
              [app.workspace.rootSplit, 'main']
            ]);
            const tabs: unknown[] = [];
            app.workspace.iterateAllLeaves((leaf) => {
              tabs.push({
                id: leaf.id,
                isMostRecent: leaf === mostRecentLeaf,
                root: rootNames.get(leaf.getRoot()) ?? 'floating',
                title: leaf.getDisplayText(),
                viewState: leaf.getViewState()
              });
            });
            return tabs;
          }),
          workspace: await readPart(() => app.workspace.getLayout())
        };
      },
      input: { pluginId },
      transport,
      vaultPath
    });
  } catch (error: unknown) {
    const failed = { error: `The state could not be read: ${errorToString(error)}` };
    return {
      activeFile: failed,
      activeNote: failed,
      activeNoteFrontmatter: failed,
      consoleMessages: failed,
      dom: failed,
      editor: failed,
      notices: failed,
      pluginData: pluginId === null ? null : failed,
      runtimeErrors: failed,
      tabs: failed,
      workspace: failed
    };
  }
}

/**
 * Installs the in-page recorder for console messages, runtime errors and notices, or empties it when it is already
 * installed, so a failed test's files hold only what happened while it ran. Never throws.
 *
 * The console methods are wrapped once per page, each in a `Proxy` that keeps calling the method it wrapped and
 * shows that method's own properties. A page reload discards the recorder; the next test installs it again.
 *
 * @param params - Which window.
 */
export async function startFailureStateRecorder(params: StartFailureStateRecorderParams): Promise<void> {
  const { transport, vaultPath } = params;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the recorder did not start within ${String(FAILURE_STATE_RECORDER_START_TIMEOUT_IN_MILLISECONDS)}ms`));
    }, FAILURE_STATE_RECORDER_START_TIMEOUT_IN_MILLISECONDS);
  });
  try {
    await Promise.race([installRecorder(transport, vaultPath), timeout]);
  } catch (error: unknown) {
    log(`[failure-artifacts] Could not start the failure state recorder (non-fatal): ${errorToString(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function installRecorder(transport: ObsidianTransport, vaultPath: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- `evalInObsidian` takes an input assignable to `Record<string, unknown>`.
  type RecorderInput = {
    readonly maxEntryCount: number;
  };

  await evalInObsidian<RecorderInput, null>({
    callback({ maxEntryCount }): null {
      // eslint-disable-next-line no-restricted-syntax -- Approved double cast: the failure-state recorder is our internal Window augmentation, intentionally kept local (not declared globally) to avoid leaking into consumer types.
      const holder = globalThis as unknown as RecorderHolder;
      const existing = holder.__obsidianIntegrationTesting.state.failureState;
      if (existing) {
        existing.consoleMessages.length = 0;
        existing.notices.length = 0;
        existing.runtimeErrors.length = 0;
        existing.maxEntryCount = maxEntryCount;
        existing.resetAtInMilliseconds = Date.now();
        return null;
      }

      const state: RecorderState = {
        consoleMessages: [],
        maxEntryCount,
        notices: [],
        resetAtInMilliseconds: Date.now(),
        runtimeErrors: []
      };
      holder.__obsidianIntegrationTesting.state.failureState = state;

      function push<T>(entries: T[], entry: T): void {
        entries.push(entry);
        while (entries.length > state.maxEntryCount) {
          entries.shift();
        }
      }

      // eslint-disable-next-line unicorn/consistent-function-scoping -- The callback is serialized into the page and cannot reach module scope.
      function formatValue(value: unknown): string {
        if (typeof value === 'string') {
          return value;
        }
        if (value instanceof Error) {
          return value.stack ?? `${value.name}: ${value.message}`;
        }
        try {
          return JSON.stringify(value) ?? String(value);
        } catch {
          return String(value);
        }
      }

      function copyValue(value: unknown): unknown {
        if (value instanceof Error) {
          return formatValue(value);
        }
        try {
          return JSON.parse(JSON.stringify(value) ?? 'null');
        } catch {
          return formatValue(value);
        }
      }

      for (const level of ['debug', 'error', 'info', 'log', 'warn'] as const) {
        // eslint-disable-next-line @typescript-eslint/unbound-method, no-console -- Wrapping the method, which is called back with `console` as `this`.
        const original = console[level];
        // A `Proxy`, not a plain wrapper: a plugin may have patched this method before the recorder came, and a test
        // that inspects its patch in the slot must still see that function's own properties, name and prototype.
        // eslint-disable-next-line no-console -- Recording every console method, not logging.
        console[level] = new Proxy(original, {
          apply(target, _thisArgument, values: unknown[]): void {
            try {
              push(state.consoleMessages, {
                at: Date.now(),
                level,
                text: values.map((value) => formatValue(value)).join(' '),
                values: values.map((value) => copyValue(value))
              });
            } catch {
              // A message that cannot be recorded is still logged.
            }
            target.apply(console, values);
          }
        });
      }

      function pushRuntimeError(source: 'error' | 'unhandledrejection', reason: unknown): void {
        const isErrorLike = typeof reason === 'object' && reason !== null && 'message' in reason;
        const stack = isErrorLike && 'stack' in reason ? reason.stack : null;
        push(state.runtimeErrors, {
          at: Date.now(),
          message: String(isErrorLike ? reason.message : reason),
          source,
          stack: typeof stack === 'string' ? stack : null
        });
      }

      globalThis.addEventListener('error', (errorEvent) => {
        pushRuntimeError('error', errorEvent.error ?? errorEvent.message);
      });
      globalThis.addEventListener('unhandledrejection', (rejectionEvent) => {
        pushRuntimeError('unhandledrejection', rejectionEvent.reason);
      });

      // Notices are seen in the DOM: a plugin constructs the `Notice` it imported, so replacing a global would miss
      // it.
      const seenNotices = new WeakSet<Element>();
      function recordNotice(notice: Element): void {
        if (seenNotices.has(notice)) {
          return;
        }
        seenNotices.add(notice);
        push(state.notices, {
          at: Date.now(),
          message: (notice.querySelector('.notice-message') ?? notice).textContent
        });
      }
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) {
              continue;
            }
            if (node.classList.contains('notice') && node.parentElement?.classList.contains('notice-container')) {
              recordNotice(node);
            } else if (node.classList.contains('notice-container')) {
              for (const notice of node.querySelectorAll(':scope > .notice')) {
                recordNotice(notice);
              }
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
      return null;
    },
    input: { maxEntryCount: MAX_FAILURE_STATE_RECORDED_ENTRY_COUNT },
    transport,
    vaultPath
  });
}

/* v8 ignore stop */
