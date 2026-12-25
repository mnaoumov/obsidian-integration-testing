import {
  afterEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { WebViewWindowBrowser } from './webview-main-window.ts';

import {
  checkHasLocalStorage,
  checkIsSidebarTargetUrl,
  selectMainWebViewWindow
} from './webview-main-window.ts';

interface FakeBrowser {
  readonly browser: WebViewWindowBrowser;
  readonly getCurrentHandle: () => null | string;
  readonly probedHandles: string[];
}

type WindowAnswer = readonly [handle: string, answer: boolean | Error];

/**
 * Creates a session whose windows answer the probe with the given values, in handle order.
 *
 * @param windows - What each window answers; an `Error` is thrown instead.
 * @returns The fake session.
 */
function createBrowser(windows: readonly WindowAnswer[]): FakeBrowser {
  let currentHandle: null | string = null;
  const probedHandles: string[] = [];

  return {
    browser: {
      execute: (script): Promise<unknown> => {
        expect(script).toBe(checkHasLocalStorage);
        probedHandles.push(currentHandle ?? '');
        const answer = windows.find(([handle]) => handle === currentHandle)?.[1];
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      getWindowHandles: () => Promise.resolve(windows.map(([handle]) => handle)),
      switchToWindow: (handle): Promise<unknown> => {
        currentHandle = handle;
        return Promise.resolve(null);
      }
    },
    getCurrentHandle: (): null | string => currentHandle,
    probedHandles
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('selectMainWebViewWindow', () => {
  it.each<[string, readonly WindowAnswer[]]>([
    ['first', [['main', true], ['sidebar-left', false], ['sidebar-right', false]]],
    ['in the middle', [['sidebar-right', false], ['main', true], ['sidebar-left', false]]],
    ['last', [['sidebar-right', false], ['sidebar-left', false], ['main', true]]]
  ])('should leave ChromeDriver on the main page when it is listed %s', async (_position, windows) => {
    const { browser, getCurrentHandle } = createBrowser(windows);

    await expect(selectMainWebViewWindow(browser)).resolves.toEqual({ handle: 'main', windowCount: 3 });
    expect(getCurrentHandle()).toBe('main');
  });

  it('should prefer the newest window with a localStorage', async () => {
    const { browser } = createBrowser([['older', true], ['newest', true]]);

    await expect(selectMainWebViewWindow(browser)).resolves.toMatchObject({ handle: 'newest' });
  });

  it('should take a lone window without probing it', async () => {
    const { browser, getCurrentHandle, probedHandles } = createBrowser([['only', false]]);

    await expect(selectMainWebViewWindow(browser)).resolves.toEqual({ handle: 'only', windowCount: 1 });
    expect(getCurrentHandle()).toBe('only');
    expect(probedHandles).toEqual([]);
  });

  it('should pass over a window that closed', async () => {
    const { browser } = createBrowser([['sidebar', false], ['main', true], ['closed', new Error('no such window')]]);

    await expect(selectMainWebViewWindow(browser)).resolves.toMatchObject({ handle: 'main' });
  });

  it('should name every window it refused when none is the main page', async () => {
    const { browser } = createBrowser([['closed', new Error('no such window')], ['sidebar', false]]);

    await expect(selectMainWebViewWindow(browser)).rejects.toThrow(
      /none of the 2 WebView windows is Obsidian's main page \(sidebar: no localStorage; closed: [\s\S]*no such window/
    );
  });

  it('should fail when ChromeDriver lists no window', async () => {
    const { browser } = createBrowser([]);

    await expect(selectMainWebViewWindow(browser)).rejects.toThrow('ChromeDriver lists no WebView window');
  });
});

describe('checkHasLocalStorage', () => {
  it('should answer true in a page with a localStorage', () => {
    vi.stubGlobal('localStorage', {});
    expect(checkHasLocalStorage()).toBe(true);
  });

  it('should answer false in a sidebar page, where it is null', () => {
    vi.stubGlobal('localStorage', null);
    expect(checkHasLocalStorage()).toBe(false);
  });

  it('should answer false where reading it throws', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      }
    });
    try {
      expect(checkHasLocalStorage()).toBe(false);
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
      if (descriptor) {
        Object.defineProperty(globalThis, 'localStorage', descriptor);
      }
    }
  });
});

describe('checkIsSidebarTargetUrl', () => {
  it.each([
    ['about:blank#sidebar-right:1a2b', true],
    ['about:blank#sidebar-left:1a2b', true],
    ['about:blank', false],
    ['http://localhost/', false],
    [undefined, false]
  ])('should classify %s as %s', (url, isSidebar) => {
    expect(checkIsSidebarTargetUrl(url)).toBe(isSidebar);
  });
});
