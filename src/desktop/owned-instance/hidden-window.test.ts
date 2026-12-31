import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { EventEmitter } from 'node:events';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { buildHideWindowsExpression } from './hidden-window.ts';

const MAX_RIGHT = 3000;
const OFFSCREEN_X = 3200;
const MAXIMIZED_SIZE = [1000, 900];
const NORMAL_SIZE = [600, 400];
/**
 * Where a window is placed on a display by what it was created with.
 */
const REQUESTED_X = 200;
const VAULT_URL = 'app://obsidian.md/index.html';
const POPOUT_URL = 'about:blank';

/**
 * The state a {@link BrowserWindowStub} starts with.
 */
interface CreateBrowserWindowParams {
  readonly isFocused?: boolean;
  readonly isMaximized?: boolean;
  readonly isObsidianWindow?: boolean;
  readonly isVisible?: boolean;
  readonly requestedX?: number;
  readonly url?: string;
  readonly x?: number;
}

/**
 * A stand-in for an Electron `BrowserWindow`.
 */
// eslint-disable-next-line unicorn/prefer-event-target -- This doubles for an Electron object, which IS an `EventEmitter`; the code under test calls `.on(...)` / `.emit(...)` on it.
class BrowserWindowStub extends EventEmitter {
  private static lastId = 0;
  public readonly executeJavaScript = vi.fn(() => Promise.resolve(true));
  public readonly id: number;

  private isWindowFocusable = true;
  public readonly setFocusable = vi.fn((isFocusable: boolean) => {
    this.isWindowFocusable = isFocusable;
  });

  public url: string;
  public readonly webContents: EventEmitter;
  private isWindowFocused: boolean;
  private isWindowMaximized: boolean;
  private isWindowVisible: boolean;
  private position: number[];
  private size = NORMAL_SIZE;

  public constructor(params: CreateBrowserWindowParams = {}) {
    super();
    BrowserWindowStub.lastId++;
    this.id = BrowserWindowStub.lastId;
    this.isWindowFocused = params.isFocused ?? true;
    this.isWindowMaximized = params.isMaximized ?? false;
    this.isWindowVisible = params.isVisible ?? true;
    this.position = [params.x ?? 0, 0];
    this.url = params.url ?? VAULT_URL;
    // eslint-disable-next-line unicorn/prefer-event-target -- This doubles for an Electron object, which IS an `EventEmitter`; the code under test calls `.on(...)` / `.emit(...)` on it.
    this.webContents = Object.assign(new EventEmitter(), {
      executeJavaScript: this.executeJavaScript,
      getLastWebPreferences: () => ({ webviewTag: params.isObsidianWindow ?? true }),
      getURL: () => this.url
    });
  }

  public getPosition(): number[] {
    return this.position;
  }

  public getSize(): number[] {
    return this.size;
  }

  public isDestroyed(): boolean {
    return false;
  }

  public isFocusable(): boolean {
    return this.isWindowFocusable;
  }

  public isFocused(): boolean {
    return this.isWindowFocused;
  }

  public isMaximized(): boolean {
    return this.isWindowMaximized;
  }

  public isVisible(): boolean {
    return this.isWindowVisible;
  }

  /**
   * Shows the window on a display, as Windows does.
   */
  public maximize(): void {
    this.isWindowMaximized = true;
    this.isWindowVisible = true;
    this.position = [0, 0];
  }

  public setPosition(x: number, y: number): void {
    // Electron ignores a move that follows a maximize at once.
    if (!this.isWindowMaximized) {
      this.position = [x, y];
    }
  }

  public setSize(width: number, height: number): void {
    this.size = [width, height];
  }

  /**
   * Shows the window and gives it the OS focus, if it may have it.
   */
  public show(): void {
    this.isWindowVisible = true;
    if (!this.isWindowFocusable) {
      return;
    }

    this.isWindowFocused = true;
    this.emit('focus');
  }

  public unmaximize(): void {
    this.isWindowMaximized = false;
    this.position = [0, 0];
  }
}

/**
 * A stand-in for the main process of an Obsidian instance, with the page the expression runs in.
 */
class InstanceStub {
  // eslint-disable-next-line unicorn/prefer-event-target -- This doubles for an Electron object, which IS an `EventEmitter`; the code under test calls `.on(...)` / `.emit(...)` on it.
  public readonly app = new EventEmitter();
  public readonly warn = vi.fn();
  private readonly mainProcessGlobal = {};
  private readonly platform: string;
  private readonly windows: BrowserWindowStub[];

  public constructor(windows: BrowserWindowStub[], platform = 'win32') {
    this.windows = windows;
    this.platform = platform;
  }

  public createRemote(): object {
    return {
      getCurrentWindow: () => this.windows[0],
      require: () => ({ runInThisContext: (code: string): unknown => this.runInMainProcess(code) })
    };
  }

  /**
   * Creates a window the way Obsidian does: hidden, and reported by `browser-window-created`. Electron applies the position
   * it was asked for after that event.
   *
   * @param params - The state the window starts with.
   * @returns The window.
   */
  public createWindow(params: CreateBrowserWindowParams = {}): BrowserWindowStub {
    const browserWindow = new BrowserWindowStub({ isFocused: false, isVisible: false, ...params });
    this.windows.push(browserWindow);
    this.app.emit('browser-window-created', {}, browserWindow);
    if (params.requestedX !== undefined) {
      browserWindow.setPosition(params.requestedX, 0);
    }
    return browserWindow;
  }

  public evaluate(shouldCheckOpenWindows: boolean, page?: object): unknown {
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- The expression is source text the page evaluates; evaluating it is the test.
    return new Function('window', `return ${buildHideWindowsExpression(shouldCheckOpenWindows)};`)(page ?? { electron: { remote: this.createRemote() } });
  }

  /**
   * Opens a popout the way Electron does: `did-create-window` follows once the position the page asked for is applied.
   *
   * @param opener - The window whose page opens it.
   * @returns The popout.
   */
  public openPopout(opener: BrowserWindowStub): BrowserWindowStub {
    const popout = this.createWindow({ requestedX: REQUESTED_X, url: '' });
    popout.url = POPOUT_URL;
    opener.webContents.emit('did-create-window', popout);
    return popout;
  }

  private runInMainProcess(code: string): unknown {
    const [width, height] = MAXIMIZED_SIZE;
    const electron = {
      app: this.app,
      BrowserWindow: { getAllWindows: (): BrowserWindowStub[] => [...this.windows] },
      screen: {
        getAllDisplays: (): object[] => [{ bounds: { width: 1000, x: 0 } }, { bounds: { width: 2000, x: 1000 } }],
        getPrimaryDisplay: (): object => ({ workAreaSize: { height, width } })
      }
    };
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- As above, for the part that runs in the main process.
    return new Function('process', 'global', 'console', `return ${code};`)(
      { mainModule: { require: () => electron }, platform: this.platform },
      this.mainProcessGlobal,
      { warn: this.warn }
    );
  }
}

describe('buildHideWindowsExpression', () => {
  describe('the windows already open', () => {
    it('should move them beyond every display and give the focus back', () => {
      const vaultWindow = new BrowserWindowStub();
      const otherVaultWindow = new BrowserWindowStub({ isFocused: false });
      const instance = new InstanceStub([vaultWindow, otherVaultWindow]);

      expect(instance.evaluate(true)).toBe('moved');
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.setFocusable).toHaveBeenCalledWith(false);
      expect(otherVaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(otherVaultWindow.setFocusable).not.toHaveBeenCalled();
    });

    it('should still move one on an old Electron that cannot say whether it is focusable', () => {
      const vaultWindow = new BrowserWindowStub();
      Object.assign(vaultWindow, { isFocusable: undefined });
      expect(new InstanceStub([vaultWindow]).evaluate(true)).toBe('moved');
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
    });

    it('should leave the focus alone outside Windows', () => {
      const vaultWindow = new BrowserWindowStub();
      const hiddenWindow = new BrowserWindowStub({ isVisible: false });
      new InstanceStub([vaultWindow, hiddenWindow], 'linux').evaluate(true);
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.setFocusable).not.toHaveBeenCalled();
      expect(hiddenWindow.setFocusable).not.toHaveBeenCalled();
    });

    it('should never let one that is not shown yet take the focus', () => {
      const vaultWindow = new BrowserWindowStub({ isFocused: false, isVisible: false });
      new InstanceStub([vaultWindow]).evaluate(true);
      expect(vaultWindow.isFocusable()).toBe(false);
    });

    it('should give the focus back when one gets it later', async () => {
      const vaultWindow = new BrowserWindowStub({ isFocused: false });
      new InstanceStub([vaultWindow]).evaluate(true);
      vaultWindow.show();
      await vi.waitFor(() => {
        expect(vaultWindow.isFocusable()).toBe(false);
      });
    });

    it('should let the page of a popout see its focus before the focus goes back', async () => {
      const popout = new BrowserWindowStub({ url: POPOUT_URL });
      let reportPageFocus = noop;
      popout.executeJavaScript.mockReturnValue(
        new Promise((resolve) => {
          reportPageFocus = (): void => {
            resolve(true);
          };
        })
      );
      new InstanceStub([new BrowserWindowStub({ isFocused: false }), popout]).evaluate(true);

      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(popout.setFocusable).not.toHaveBeenCalled();
      reportPageFocus();
      await vi.waitFor(() => {
        expect(popout.isFocusable()).toBe(false);
      });
    });

    it('should leave a popout without the focus focusable', () => {
      const popout = new BrowserWindowStub({ isFocused: false, url: POPOUT_URL });
      new InstanceStub([new BrowserWindowStub(), popout]).evaluate(true);
      expect(popout.executeJavaScript).not.toHaveBeenCalled();
      expect(popout.setFocusable).not.toHaveBeenCalled();
    });

    it('should move one that is maximized, and keep it reported as maximized', () => {
      const popout = new BrowserWindowStub({ isMaximized: true, url: POPOUT_URL });
      new InstanceStub([new BrowserWindowStub(), popout]).evaluate(true);
      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(popout.isMaximized()).toBe(true);
      expect(popout.getSize()).toStrictEqual(MAXIMIZED_SIZE);
    });

    it('should leave alone a window that is not one of Obsidian\'s, unless the page is in it', () => {
      const ownWindow = new BrowserWindowStub({ isObsidianWindow: false });
      const otherWindow = new BrowserWindowStub({ isObsidianWindow: false });
      new InstanceStub([ownWindow, otherWindow]).evaluate(true);
      expect(ownWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(otherWindow.getPosition()).toStrictEqual([0, 0]);
    });

    it('should be looked at again only when asked to', () => {
      const vaultWindow = new BrowserWindowStub({ x: MAX_RIGHT });
      const instance = new InstanceStub([vaultWindow]);

      expect(instance.evaluate(false)).toBe('already-offscreen');
      expect(vaultWindow.getPosition()).toStrictEqual([MAX_RIGHT, 0]);
      vaultWindow.setPosition(0, 0);
      expect(instance.evaluate(false)).toBe('already-installed');
      expect(vaultWindow.getPosition()).toStrictEqual([0, 0]);
      expect(instance.evaluate(true)).toBe('moved');
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(instance.app.listenerCount('browser-window-created')).toBe(1);
      expect(vaultWindow.listenerCount('focus')).toBe(1);
    });
  });

  describe('the windows created later', () => {
    it('should hide a vault window before it is shown, so it never takes the focus', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const vaultWindow = instance.createWindow();
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.isVisible()).toBe(false);
      vaultWindow.show();
      expect(vaultWindow.isFocused()).toBe(false);
    });

    it('should only move it outside Windows', () => {
      const instance = new InstanceStub([new BrowserWindowStub()], 'darwin');
      instance.evaluate(true);
      const vaultWindow = instance.createWindow();
      const popout = instance.openPopout(vaultWindow);
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.setFocusable).not.toHaveBeenCalled();
      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(popout.setFocusable).not.toHaveBeenCalled();
      expect(popout.listenerCount('focus')).toBe(0);
    });

    it('should leave alone a window that is not one of Obsidian\'s', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const otherWindow = instance.createWindow({ isObsidianWindow: false, url: 'https://example.com/index.html' });
      otherWindow.show();
      expect(otherWindow.getPosition()).toStrictEqual([0, 0]);
      expect(otherWindow.setFocusable).not.toHaveBeenCalled();
      expect(otherWindow.isFocused()).toBe(true);
    });

    it('should hide a vault window that puts itself where it was saved', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const vaultWindow = instance.createWindow({ requestedX: REQUESTED_X });
      expect(vaultWindow.getPosition()).toStrictEqual([REQUESTED_X, 0]);
      vaultWindow.show();
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.isFocused()).toBe(false);
    });

    it('should hide a vault window that was saved as maximized', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const vaultWindow = instance.createWindow({ requestedX: REQUESTED_X });
      vaultWindow.maximize();
      expect(vaultWindow.isVisible()).toBe(false);
      vaultWindow.show();
      expect(vaultWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(vaultWindow.isMaximized()).toBe(true);
    });

    it('should leave a window where a test put it when it is shown again', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const vaultWindow = instance.createWindow();
      const popout = instance.openPopout(vaultWindow);
      vaultWindow.show();
      for (const browserWindow of [vaultWindow, popout]) {
        browserWindow.setPosition(REQUESTED_X, 0);
        browserWindow.show();
        expect(browserWindow.getPosition()).toStrictEqual([REQUESTED_X, 0]);
      }
    });

    it.each(['starter', 'help'])('should hide the %s window, known by its address', (name) => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const otherWindow = instance.createWindow({ isObsidianWindow: false, url: '' });
      otherWindow.url = `app://obsidian.md/${name}.html`;
      otherWindow.show();
      expect(otherWindow.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(otherWindow.isFocused()).toBe(false);
    });

    it('should hide a popout that puts itself where its page asked for, whichever window opens it', async () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      instance.evaluate(true);
      const popout = instance.openPopout(instance.createWindow());
      const nestedPopout = instance.openPopout(popout);
      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(nestedPopout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);

      expect(popout.isFocusable()).toBe(true);
      popout.show();
      await vi.waitFor(() => {
        expect(popout.isFocusable()).toBe(false);
      });
    });

    it('should survive a popout that closed before the focus was given back', async () => {
      const vaultWindow = new BrowserWindowStub();
      const instance = new InstanceStub([vaultWindow]);
      instance.evaluate(true);
      const popout = instance.openPopout(vaultWindow);
      popout.executeJavaScript.mockRejectedValue(new Error('Object has been destroyed'));
      popout.show();
      await noopAsync();
      expect(popout.executeJavaScript).toHaveBeenCalledOnce();
      expect(popout.isFocusable()).toBe(true);
    });

    it('should warn about one it cannot hide rather than fail its creation', () => {
      const vaultWindow = new BrowserWindowStub();
      const instance = new InstanceStub([vaultWindow]);
      instance.evaluate(true);
      const brokenWindow = new BrowserWindowStub();
      vi.spyOn(brokenWindow, 'setPosition').mockImplementation(() => {
        throw new Error('gone');
      });
      instance.app.emit('browser-window-created', {}, brokenWindow);
      brokenWindow.show();
      vaultWindow.webContents.emit('did-create-window', brokenWindow);
      expect(brokenWindow.isVisible()).toBe(true);
      expect(instance.warn).toHaveBeenCalledTimes(3);
    });
  });

  describe('maximizing', () => {
    it('should keep a hidden window off-screen at the size of a maximized one', () => {
      const vaultWindow = new BrowserWindowStub();
      const instance = new InstanceStub([vaultWindow]);
      instance.evaluate(true);
      const popout = instance.openPopout(vaultWindow);
      const onMaximize = vi.fn();
      const onUnmaximize = vi.fn();
      popout.on('maximize', onMaximize);
      popout.on('unmaximize', onUnmaximize);

      popout.maximize();
      popout.maximize();
      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(popout.isVisible()).toBe(false);
      expect(popout.isMaximized()).toBe(true);
      expect(popout.getSize()).toStrictEqual(MAXIMIZED_SIZE);
      expect(onMaximize).toHaveBeenCalledOnce();

      popout.unmaximize();
      expect(popout.getPosition()).toStrictEqual([OFFSCREEN_X, 0]);
      expect(popout.isMaximized()).toBe(false);
      expect(popout.getSize()).toStrictEqual(NORMAL_SIZE);
      expect(onUnmaximize).toHaveBeenCalledOnce();
    });

    it('should stay Electron\'s own for a window a test put back on screen', () => {
      const ON_SCREEN_POSITION = 100;
      const vaultWindow = new BrowserWindowStub();
      new InstanceStub([vaultWindow]).evaluate(true);
      vaultWindow.setPosition(ON_SCREEN_POSITION, ON_SCREEN_POSITION);
      vaultWindow.maximize();
      expect(vaultWindow.getPosition()).toStrictEqual([0, 0]);
      expect(vaultWindow.isMaximized()).toBe(true);
      vaultWindow.unmaximize();
      expect(vaultWindow.isMaximized()).toBe(false);
      expect(vaultWindow.getSize()).toStrictEqual(NORMAL_SIZE);
    });

    it('should be Electron\'s own again for a window maximized off-screen that a test then put back on screen', () => {
      const vaultWindow = new BrowserWindowStub();
      new InstanceStub([vaultWindow]).evaluate(true);
      vaultWindow.maximize();
      vaultWindow.setPosition(REQUESTED_X, 0);
      vaultWindow.maximize();
      expect(vaultWindow.getPosition()).toStrictEqual([0, 0]);
      expect(vaultWindow.getSize()).toStrictEqual(NORMAL_SIZE);
      vaultWindow.unmaximize();
      expect(vaultWindow.isMaximized()).toBe(false);
    });
  });

  describe('the remote bridge', () => {
    it('should be the built-in module of old versions', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      expect(instance.evaluate(true, { require: () => ({ remote: instance.createRemote() }) })).toBe('moved');
    });

    it('should be the separate package when Electron has no built-in one', () => {
      const instance = new InstanceStub([new BrowserWindowStub()]);
      expect(instance.evaluate(true, { require: (name: string) => name === 'electron' ? {} : instance.createRemote() })).toBe('moved');
    });

    it('should tell a page that is still loading from one with no bridge', () => {
      const instance = new InstanceStub([]);
      expect(instance.evaluate(true, {})).toBe('not-ready');
      expect(instance.evaluate(true, { app: {} })).toBe('no-bridge');
    });
  });
});
