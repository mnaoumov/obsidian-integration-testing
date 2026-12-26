import { noopAsync } from '@mnaoumov/typescript-lib/function';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  buildHiddenVaultOpenExpression,
  buildMoveWindowOffscreenExpression,
  buildPopoutHidingExpression
} from './hidden-window.ts';

const MAX_RIGHT = 3000;
const OFFSCREEN_X = 3200;

/**
 * A stand-in for an Electron `BrowserWindow`.
 */
interface BrowserWindowStub {
  readonly getPosition: () => number[];
  readonly id: number;
  readonly isFocusable: () => boolean;
  readonly isFocused: () => boolean;
  readonly isVisible: () => boolean;
  readonly setFocusable: ReturnType<typeof vi.fn>;
  readonly setPosition: ReturnType<typeof vi.fn>;
}

/**
 * The state a {@link BrowserWindowStub} starts with.
 */
interface CreateBrowserWindowParams {
  readonly id?: number;
  readonly isFocused?: boolean;
  readonly isVisible?: boolean;
  readonly x?: number;
}

/**
 * A stand-in for a popout's page.
 */
interface PopoutStub {
  readonly browserWindow: BrowserWindowStub;
  readonly focus: () => void;
  readonly page: object;
}

/**
 * A stand-in for the page the expression runs in.
 */
interface WindowStub {
  readonly __obsidianIntegrationTesting?: unknown;
  readonly electron?: unknown;
  readonly open: (this: void, ...arguments_: unknown[]) => unknown;
  readonly require?: unknown;
}

function createBrowserWindow(params: CreateBrowserWindowParams = {}): BrowserWindowStub {
  let isFocusable = true;
  let position = [params.x ?? 0, 0];
  return {
    getPosition: () => position,
    id: params.id ?? 1,
    isFocusable: () => isFocusable,
    isFocused: () => params.isFocused ?? true,
    isVisible: () => params.isVisible ?? true,
    setFocusable: vi.fn((isNewlyFocusable: boolean) => {
      isFocusable = isNewlyFocusable;
    }),
    setPosition: vi.fn((x: number, y: number) => {
      position = [x, y];
    })
  };
}

function createPopout(): PopoutStub {
  const browserWindow = createBrowserWindow();
  const listeners: (() => void)[] = [];
  return {
    browserWindow,
    focus: (): void => {
      for (const listener of listeners) {
        listener();
      }
    },
    page: {
      addEventListener: (_type: string, listener: () => void): void => {
        listeners.push(listener);
      },
      // A popout has no `window.electron` yet when `window.open` returns.
      require: (name: string): unknown => name === 'electron' ? {} : createRemote([browserWindow])
    }
  };
}

function createRemote(browserWindows: BrowserWindowStub[]): object {
  return {
    BrowserWindow: { getAllWindows: () => [...browserWindows] },
    getCurrentWindow: () => browserWindows[0],
    screen: { getAllDisplays: () => [{ bounds: { width: 1000, x: 0 } }, { bounds: { width: 2000, x: 1000 } }] }
  };
}

function createWindow(overrides: Record<string, unknown> = {}): WindowStub {
  const windowStub: Record<string, unknown> & WindowStub = { open: () => null, setTimeout: (handler: () => void, delay: number) => globalThis.setTimeout(handler, delay), ...overrides };
  windowStub['top'] ??= windowStub;
  return windowStub;
}

function evaluate(expression: string, windowStub: object, platform = 'win32'): unknown {
  // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- The expression is source text the page evaluates; evaluating it is the test.
  return new Function('window', 'process', `return ${expression};`)(windowStub, { platform });
}

describe('buildMoveWindowOffscreenExpression', () => {
  it('should move the window beyond every display and give the focus back', () => {
    const browserWindow = createBrowserWindow();
    const windowStub = createWindow({ electron: { remote: createRemote([browserWindow]) } });

    expect(evaluate(buildMoveWindowOffscreenExpression(false), windowStub)).toBe('moved');
    expect(browserWindow.setPosition).toHaveBeenCalledWith(OFFSCREEN_X, 0);
    expect(browserWindow.setFocusable).toHaveBeenCalledWith(false);
  });

  it('should leave the focus alone on a window that does not hold it', () => {
    const browserWindow = createBrowserWindow({ isFocused: false });
    evaluate(buildMoveWindowOffscreenExpression(false), createWindow({ electron: { remote: createRemote([browserWindow]) } }));
    expect(browserWindow.setFocusable).not.toHaveBeenCalled();
  });

  it('should leave the focus alone outside Windows', () => {
    const browserWindow = createBrowserWindow();
    evaluate(buildMoveWindowOffscreenExpression(false), createWindow({ electron: { remote: createRemote([browserWindow]) } }), 'linux');
    expect(browserWindow.setPosition).toHaveBeenCalled();
    expect(browserWindow.setFocusable).not.toHaveBeenCalled();
  });

  it('should only give the focus back when the window is already off-screen', () => {
    const browserWindow = createBrowserWindow({ x: MAX_RIGHT });
    const windowStub = createWindow({ electron: { remote: createRemote([browserWindow]) } });

    expect(evaluate(buildMoveWindowOffscreenExpression(true), windowStub)).toBe('already-offscreen');
    expect(browserWindow.setPosition).not.toHaveBeenCalled();
    expect(browserWindow.setFocusable).toHaveBeenCalledWith(false);
  });

  it('should use the built-in remote module of old versions', () => {
    const browserWindow = createBrowserWindow();
    const windowStub = createWindow({ require: () => ({ remote: createRemote([browserWindow]) }) });
    expect(evaluate(buildMoveWindowOffscreenExpression(false), windowStub)).toBe('moved');
  });

  it('should tell a page that is still loading from one with no bridge', () => {
    expect(evaluate(buildMoveWindowOffscreenExpression(false), createWindow())).toBe('not-ready');
    expect(evaluate(buildMoveWindowOffscreenExpression(false), createWindow({ app: {} }))).toBe('no-bridge');
  });
});

describe('buildHiddenVaultOpenExpression', () => {
  function openVault(browserWindows: BrowserWindowStub[], newWindow?: BrowserWindowStub, platform?: string): unknown {
    const windowStub = createWindow({
      electron: { remote: createRemote(browserWindows) },
      openVault: () => {
        if (newWindow) {
          browserWindows.push(newWindow);
        }
        return noopAsync();
      }
    });
    Object.assign(windowStub, { electron: { remote: { ...createRemote([]), BrowserWindow: { getAllWindows: () => [...browserWindows] } } } });
    return evaluate(buildHiddenVaultOpenExpression('window.openVault()'), windowStub, platform);
  }

  it('should hide only the new window, before it is shown', async () => {
    const existing = createBrowserWindow({ id: 1 });
    const created = createBrowserWindow({ id: 2, isFocused: false, isVisible: false });

    await expect(openVault([existing], created)).resolves.toBe('hidden');
    expect(created.setPosition).toHaveBeenCalledWith(OFFSCREEN_X, 0);
    expect(created.setFocusable).toHaveBeenCalledWith(false);
    expect(existing.setPosition).not.toHaveBeenCalled();
  });

  it('should leave a window that is already shown focusable', async () => {
    const created = createBrowserWindow({ id: 2 });
    await expect(openVault([], created)).resolves.toBe('hidden');
    expect(created.setFocusable).not.toHaveBeenCalled();
  });

  it('should leave the new window focusable outside Windows', async () => {
    const created = createBrowserWindow({ id: 2, isVisible: false });
    await expect(openVault([], created, 'darwin')).resolves.toBe('hidden');
    expect(created.setFocusable).not.toHaveBeenCalled();
  });

  it('should say when no window was created', async () => {
    await expect(openVault([createBrowserWindow()])).resolves.toBe('no-new-window');
  });

  it('should still open the vault with no bridge', async () => {
    const openVaultSpy = vi.fn();
    await expect(evaluate(buildHiddenVaultOpenExpression('window.openVault()'), createWindow({ openVault: openVaultSpy }))).resolves.toBe('no-bridge');
    expect(openVaultSpy).toHaveBeenCalledOnce();
  });

  it('should report a move that failed rather than fail the open', async () => {
    const created = createBrowserWindow({ id: 2, isVisible: false });
    created.setPosition.mockImplementation(() => {
      throw new Error('gone');
    });
    await expect(openVault([], created)).resolves.toBe('Error: gone');
  });
});

describe('buildPopoutHidingExpression', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should move a popout at once and give the focus back only after it took it', () => {
    const popout = createPopout();
    const originalOpen = vi.fn(() => popout.page);
    const windowStub = createWindow({ open: originalOpen });
    expect(evaluate(buildPopoutHidingExpression(), windowStub)).toBe('installed');

    expect(windowStub.open('about:blank', '_blank')).toBe(popout.page);
    expect(originalOpen).toHaveBeenCalledWith('about:blank', '_blank');
    expect(popout.browserWindow.setPosition).toHaveBeenCalledWith(OFFSCREEN_X, 0);
    expect(popout.browserWindow.setFocusable).not.toHaveBeenCalled();

    popout.focus();
    expect(popout.browserWindow.setFocusable).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(popout.browserWindow.setFocusable).toHaveBeenCalledWith(false);
  });

  it('should survive a popout that closed before the focus was given back', () => {
    const popout = createPopout();
    popout.browserWindow.setFocusable.mockImplementation(() => {
      throw new Error('Object has been destroyed');
    });
    const windowStub = createWindow({ open: () => popout.page });
    evaluate(buildPopoutHidingExpression(), windowStub);
    windowStub.open();
    popout.focus();
    expect(() => {
      vi.runAllTimers();
    }).not.toThrow();
  });

  it('should wrap a page once', () => {
    const windowStub = createWindow();
    evaluate(buildPopoutHidingExpression(), windowStub);
    const { open } = windowStub;
    expect(evaluate(buildPopoutHidingExpression(), windowStub)).toBe('already-installed');
    expect(windowStub.open).toBe(open);
  });

  it('should keep the namespace a page already has', () => {
    const state = { other: 1 };
    const windowStub = createWindow({ __obsidianIntegrationTesting: { state, version: '1' } });
    evaluate(buildPopoutHidingExpression(), windowStub);
    expect(windowStub.__obsidianIntegrationTesting).toStrictEqual({ state: { isPopoutHidingInstalled: true, other: 1 }, version: '1' });
  });

  it('should leave a frame alone', () => {
    const windowStub = createWindow({ top: {} });
    const { open } = windowStub;
    expect(evaluate(buildPopoutHidingExpression(), windowStub)).toBe('not-top');
    expect(windowStub.open).toBe(open);
  });

  it('should pass on a window that did not open', () => {
    const windowStub = createWindow();
    evaluate(buildPopoutHidingExpression(), windowStub);
    expect(windowStub.open()).toBeNull();
  });

  it('should pass on a popout with no bridge', () => {
    const page = {};
    const windowStub = createWindow({ open: () => page });
    evaluate(buildPopoutHidingExpression(), windowStub);
    expect(windowStub.open()).toBe(page);
  });

  it('should pass on a popout it cannot move, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const popout = createPopout();
    popout.browserWindow.setPosition.mockImplementation(() => {
      throw new Error('gone');
    });
    const windowStub = createWindow({ open: () => popout.page });
    evaluate(buildPopoutHidingExpression(), windowStub);
    expect(windowStub.open()).toBe(popout.page);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
