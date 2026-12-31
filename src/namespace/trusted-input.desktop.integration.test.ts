/**
 * @file
 *
 * The desktop counterpart of `mobile-trusted-input.android.integration.test.ts`: proves the **Electron**
 * trusted-input path still injects real, `isTrusted` events.
 *
 * It exists because **L39** touched every helper on both platforms — they became `Promise<void>` and each
 * gained a `Platform.isMobile` branch — and until this file there was no test in this repo that drove them
 * on desktop at all (the only desktop coverage lived in the hand-synced twin's own suite, a different repo).
 * A change to a shared code path deserves proof in the repo that makes it.
 *
 * Runs in its own serial project for the reason **L11** gives consumers: trusted input targets the single
 * shared window's GLOBAL focus and pointer, so pointer-dependent files cannot run against each other.
 */

import type { Modifier } from 'obsidian';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 120_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 60_000;

/**
 * How many clicks a covered target and its cover each received.
 */
interface ClickCounts {
  readonly coverClickCount: number;
  readonly targetClickCount: number;
}

/**
 * What a covered-target probe reports back: the click counts, and the message `clickElement` threw.
 */
interface CoverProbeResult extends ClickCounts {
  readonly errorMessage: string;
}

/**
 * What a drag probe reports back: every pointer event, and the `buttons` field of each move.
 */
interface DragProbeResult {
  readonly buttons: number[];
  readonly events: ObservedEvent[];
  readonly heldMoveCount: number;
}

/**
 * One observed DOM event: its type, and whether the browser vouched for it.
 */
interface ObservedEvent {
  readonly isTrusted: boolean;
  readonly type: string;
}

/**
 * What a probe run reports back from the renderer.
 */
interface ProbeResult {
  readonly events: ObservedEvent[];
  readonly hasOnlyTrustedEvents: boolean;
}

/**
 * What a rendered-anew probe reports back: which rendering of the target took each click, and how many there were.
 */
interface RenderedAnewProbeResult {
  readonly clickedGenerations: number[];
  readonly generation: number;
}

/**
 * What a scrolled-target probe reports back: the target's events, and how far its container scrolled.
 */
interface ScrollProbeResult {
  readonly events: ObservedEvent[];
  readonly scrollTop: number;
}

describe('desktop trusted input', () => {
  const vault = new TemporaryVault();

  beforeAll(async () => {
    vault.populate({ 'note.md': '# note\n' });
    await vault.register();
  }, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

  afterAll(async () => {
    await vault.dispose();
  });

  // The mirror of the Android guard: if this suite ever ran on a mobile transport, every assertion below
  // would be testing the other branch while claiming to cover Electron.
  it('should actually be running on desktop', async () => {
    const isDesktopApp = await evalInObsidian({
      callback({ obsidianModule }): boolean {
        return obsidianModule.Platform.isDesktopApp;
      },
      vaultPath: vault.path
    });

    expect(isDesktopApp).toBe(true);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should deliver a TRUSTED click through clickElement', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<ProbeResult> {
        const target = document.body.createDiv();
        target.setCssStyles({
          background: 'red',
          height: '80px',
          left: '24px',
          position: 'fixed',
          top: '220px',
          width: '160px',
          zIndex: '2147483647'
        });

        const events: ObservedEvent[] = [];
        for (const type of ['mousedown', 'mouseup', 'click']) {
          target.addEventListener(type, ($event: Event) => {
            events.push({ isTrusted: $event.isTrusted, type: $event.type });
          });
        }

        try {
          await lib.clickElement({ element: target });
          await lib.waitUntil({ predicate: () => events.some(($event) => $event.type === 'click') });

          return { events, hasOnlyTrustedEvents: events.every(($event) => $event.isTrusted) };
        } finally {
          target.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(result.hasOnlyTrustedEvents).toBe(true);

    // COUNTS, not `toContain` — the mobile twin's presence-only form let a DOUBLED gesture ship
    // unnoticed. Desktop injects straight through `webContents.sendInputEvent` with no broadcast
    // channel to duplicate it, so this is a guard against the class of bug rather than a fix for a
    // live one.
    expect(countByType(result.events)).toStrictEqual({
      click: 1,
      mousedown: 1,
      mouseup: 1
    });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  // Desktop used to click the center blindly, so a covered target had its cover clicked while
  // `clickElement` resolved as though it had clicked.
  it('should refuse a target whose center stays covered, naming the cover, and click nothing', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<CoverProbeResult> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483646' });
        const cover = document.body.createDiv({ cls: 'oit-click-cover' });
        cover.setCssStyles({ height: '200px', left: '0px', position: 'fixed', top: '160px', width: '400px', zIndex: '2147483647' });
        let targetClickCount = 0;
        let coverClickCount = 0;
        target.addEventListener('click', () => {
          targetClickCount++;
        });
        cover.addEventListener('click', () => {
          coverClickCount++;
        });

        try {
          let errorMessage = '';
          try {
            await lib.clickElement({ element: target });
          } catch (error) {
            errorMessage = error instanceof Error ? error.message : String(error);
          }

          const SETTLE_IN_MILLISECONDS = 200;
          await new Promise((resolve) => {
            globalThis.setTimeout(resolve, SETTLE_IN_MILLISECONDS);
          });
          return { coverClickCount, errorMessage, targetClickCount };
        } finally {
          target.remove();
          cover.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(result.errorMessage).toContain('belongs to <div .oit-click-cover>');
    expect(result.coverClickCount).toBe(0);
    expect(result.targetClickCount).toBe(0);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should wait for a cover to go away, then click the target', async () => {
    const counts = await evalInObsidian({
      async callback({ lib }): Promise<ClickCounts> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483646' });
        const cover = document.body.createDiv();
        cover.setCssStyles({ height: '200px', left: '0px', position: 'fixed', top: '160px', width: '400px', zIndex: '2147483647' });
        let targetClickCount = 0;
        let coverClickCount = 0;
        target.addEventListener('click', () => {
          targetClickCount++;
        });
        cover.addEventListener('click', () => {
          coverClickCount++;
        });
        const COVER_LIFETIME_IN_MILLISECONDS = 500;
        globalThis.setTimeout(() => {
          cover.remove();
        }, COVER_LIFETIME_IN_MILLISECONDS);

        try {
          await lib.clickElement({ element: target });
          await lib.waitUntil({ message: 'the click on the target', predicate: () => targetClickCount > 0 });
          return { coverClickCount, targetClickCount };
        } finally {
          target.remove();
          cover.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(counts).toStrictEqual({ coverClickCount: 0, targetClickCount: 1 });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should scroll a target below the visible part of its container into view, then click it', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<ScrollProbeResult> {
        const container = document.body.createDiv();
        container.setCssStyles({
          height: '120px',
          left: '24px',
          overflowY: 'auto',
          position: 'fixed',
          top: '200px',
          width: '200px',
          zIndex: '2147483647'
        });
        const spacer = container.createDiv();
        spacer.setCssStyles({ height: '4000px' });
        const target = container.createDiv();
        target.setCssStyles({ height: '40px' });
        const events: ObservedEvent[] = [];
        target.addEventListener('click', ($event: Event) => {
          events.push({ isTrusted: $event.isTrusted, type: $event.type });
        });

        try {
          await lib.clickElement({ element: target });
          await lib.waitUntil({ message: 'the click on the scrolled target', predicate: () => events.length > 0 });
          return { events, scrollTop: container.scrollTop };
        } finally {
          container.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(result.scrollTop).toBeGreaterThan(0);
    expect(result.events).toStrictEqual([{ isTrusted: true, type: 'click' }]);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  // A file-explorer row that Obsidian rendered anew between the lookup and the click was polled, detached,
  // for the whole wait. A getter is asked again on every poll, so the new row is the one clicked.
  it('should look an element up again through a getter when it is rendered anew before the click', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<RenderedAnewProbeResult> {
        const container = document.body.createDiv();
        container.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483647' });
        const clickedGenerations: number[] = [];
        let lookupCount = 0;
        let generation = 0;

        function render(): void {
          generation++;
          const renderedGeneration = generation;
          container.empty();
          const target = container.createDiv({ cls: 'oit-rendered-anew' });
          target.setCssStyles({ height: '80px', width: '160px' });
          target.addEventListener('click', () => {
            clickedGenerations.push(renderedGeneration);
          });
        }

        // The first lookup finds nothing, the second finds a target that is replaced right after it.
        function getTarget(): HTMLElement | null {
          lookupCount++;
          if (lookupCount === 1) {
            render();
            return null;
          }

          const target = container.querySelector<HTMLElement>('.oit-rendered-anew');
          if (lookupCount === 2) {
            queueMicrotask(render);
          }
          return target;
        }

        try {
          await lib.clickElement({ element: getTarget });
          await lib.waitUntil({ message: 'the click on the target', predicate: () => clickedGenerations.length > 0 });
          return { clickedGenerations, generation };
        } finally {
          container.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(result).toStrictEqual({ clickedGenerations: [2], generation: 2 });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should name the getter when the element stays out of the document, and say when a getter finds nothing', async () => {
    const messages = await evalInObsidian({
      async callback({ lib }): Promise<string[]> {
        const detached = document.body.createDiv({ cls: 'oit-detached' });
        detached.remove();

        async function getErrorMessage(element: (() => HTMLElement | null) | HTMLElement): Promise<string> {
          try {
            await lib.clickElement({ element });
            return '';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        }

        return Promise.all([getErrorMessage(detached), getErrorMessage(() => detached), getErrorMessage(() => null)]);
      },
      vaultPath: vault.path
    });

    expect(messages).toStrictEqual([
      '`clickElement` did not click <div .oit-detached>: it is not in the document, still after 5000ms. '
      + 'It was removed, or rendered anew after it was looked up. Pass a getter, `element: () => HTMLElement | null`, to look it up again on every poll.',
      '`clickElement` did not click <div .oit-detached>: the element its getter returned is not in the document, still after 5000ms. '
      + 'The getter has to look the element up on every call, not return one that was found before.',
      '`clickElement` did not click its target: its getter found no element, still after 5000ms.'
    ]);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should deliver a TRUSTED key press through pressKey', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<ProbeResult> {
        const events: ObservedEvent[] = [];

        function listener($event: Event): void {
          events.push({ isTrusted: $event.isTrusted, type: $event.type });
        }

        document.addEventListener('keydown', listener, { capture: true });
        try {
          await lib.pressKey({ key: 'Escape' });
          await lib.waitUntil({ predicate: () => events.length > 0 });

          return { events, hasOnlyTrustedEvents: events.every(($event) => $event.isTrusted) };
        } finally {
          document.removeEventListener('keydown', listener, { capture: true });
        }
      },
      vaultPath: vault.path
    });

    expect(result.hasOnlyTrustedEvents).toBe(true);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  // A `char` sent with Ctrl+A used to type the letter: nothing handles the `keydown` in an empty
  // input, and Chromium inserts the text of a key whatever modifiers it carries.
  it('should type no letter for a shortcut, in an empty input and in one that has text', async () => {
    const values = await evalInObsidian({
      async callback({ lib }): Promise<Record<string, string>> {
        async function press(initialValue: string, modifiers: Modifier[]): Promise<string> {
          const input = document.body.createEl('input');
          input.value = initialValue;
          let isReleased = false;
          input.addEventListener('keyup', () => {
            isReleased = true;
          });
          // Keeps the key from Obsidian's own hotkeys, so nothing but the input answers it.
          input.addEventListener('keydown', ($event) => {
            $event.stopPropagation();
          });

          try {
            input.focus();
            await lib.pressKey({ key: 'a', modifiers });
            await lib.waitUntil({ message: 'the key to be released', predicate: () => isReleased });
            return input.value;
          } finally {
            input.remove();
          }
        }

        return {
          altGrInEmpty: await press('', ['Ctrl', 'Alt']),
          altInEmpty: await press('', ['Alt']),
          metaInEmpty: await press('', ['Meta']),
          shiftInEmpty: await press('', ['Shift']),
          shortcutInEmpty: await press('', ['Mod']),
          shortcutInText: await press('text', ['Mod']),
          unmodifiedInEmpty: await press('', [])
        };
      },
      vaultPath: vault.path
    });

    expect(values).toStrictEqual({
      altGrInEmpty: 'a',
      altInEmpty: '',
      metaInEmpty: '',
      shiftInEmpty: 'a',
      shortcutInEmpty: '',
      shortcutInText: 'text',
      unmodifiedInEmpty: 'a'
    });
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should still fire keypress for Enter held with a modifier, which activates a button', async () => {
    const clickCount = await evalInObsidian({
      async callback({ lib }): Promise<number> {
        const button = document.body.createEl('button');
        let count = 0;
        button.addEventListener('click', () => {
          count++;
        });
        button.addEventListener('keydown', ($event) => {
          $event.stopPropagation();
        });

        try {
          button.focus();
          await lib.pressKey({ key: 'Enter', modifiers: ['Meta'] });
          await lib.waitUntil({ message: 'the button to be clicked', predicate: () => count > 0 });
          return count;
        } finally {
          button.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(clickCount).toBe(1);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should still set a real :hover through hoverElement, which mobile refuses', async () => {
    const wasHovered = await evalInObsidian({
      async callback({ lib }): Promise<boolean> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483647' });

        try {
          await lib.hoverElement({ element: target });
          return target.matches(':hover');
        } finally {
          await lib.unhoverElement({ element: target });
          target.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(wasHovered).toBe(true);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  /*
   * The regression this pair of assertions exists for. A layout box rarely lands on a whole pixel, and
   * `moveMouse` rounds — so an offset taken from the RAW fractional edge rounds back into the element's own
   * pixel column and the pointer never leaves. `left` is `24.796875` here for that reason: the old
   * `left - 1` sends `round(23.796875)` = 24, whose pixel column [24, 25) still overlaps the box, while the
   * snapped `Math.floor(left) - 1` sends 23 and genuinely clears. Before the snap this burned the whole
   * 5 000 ms poll and resolved anyway, with the element still `:hover`.
   */
  it('should clear a real :hover through unhoverElement even when the box edge is fractional', async () => {
    const isStillHovered = await evalInObsidian({
      async callback({ lib }): Promise<boolean> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '80px', left: '24.796875px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483647' });

        try {
          await lib.hoverElement({ element: target });
          await lib.unhoverElement({ element: target });
          return target.matches(':hover');
        } finally {
          target.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(isStillHovered).toBe(false);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  // A hover that never landed reads to an assertion exactly like one that did — the element still has its
  // base style — so an unmet post-condition throws instead of resolving quietly. The overlay is what makes
  // the failure deterministic: it takes the hit at the target's center, so the target never matches `:hover`.
  it('should throw from hoverElement when the element never takes the hover', async () => {
    const message = await evalInObsidian({
      async callback({ lib }): Promise<string> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483646' });
        const overlay = document.body.createDiv();
        overlay.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '220px', width: '160px', zIndex: '2147483647' });

        try {
          await lib.hoverElement({ element: target });
          return '';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        } finally {
          overlay.remove();
          target.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(message).toContain('never matched `:hover`');
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  it('should deliver a TRUSTED drag through dragMouse, with the button held on every move', async () => {
    const result = await evalInObsidian({
      async callback({ lib }): Promise<DragProbeResult> {
        const target = document.body.createDiv();
        target.setCssStyles({ height: '120px', left: '24px', position: 'fixed', top: '220px', width: '320px', zIndex: '2147483647' });

        const events: ObservedEvent[] = [];
        const buttons: number[] = [];
        const heldMoveCoalescedCounts: number[] = [];
        for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
          target.addEventListener(type, ($event: Event) => {
            const isAfterPointerDown = events.some(($observed) => $observed.type === 'pointerdown');
            events.push({ isTrusted: $event.isTrusted, type: $event.type });
            // Only the moves after the press are held moves; the leading hover move reports no button.
            if ($event.type !== 'pointermove' || !($event instanceof PointerEvent) || !isAfterPointerDown) {
              return;
            }
            buttons.push($event.buttons);
            // Chromium aligns pointermove to frames and coalesces moves that reach the renderer in one frame,
            // which a loaded host does, so the injected moves are counted through the coalesced list.
            heldMoveCoalescedCounts.push(Math.max(1, $event.getCoalescedEvents().length));
          });
        }

        try {
          await lib.dragMouse({ from: { x: 44, y: 280 }, steps: 5, to: { x: 304, y: 280 } });
          await lib.waitUntil({ message: 'the pointerup ending the drag', predicate: () => events.some(($event) => $event.type === 'pointerup') });
          const heldMoveCount = heldMoveCoalescedCounts.reduce((sum, count) => sum + count, 0);
          return { buttons, events, heldMoveCount };
        } finally {
          target.remove();
        }
      },
      vaultPath: vault.path
    });

    expect(result.events.every(($event) => $event.isTrusted)).toBe(true);
    const counts = countByType(result.events);
    expect(counts['pointerdown']).toBe(1);
    expect(counts['pointerup']).toBe(1);
    // All five held moves reach the page, though a loaded renderer may deliver two of them as one event.
    expect(result.heldMoveCount).toBe(5);
    // Every move after the press must report the left button down, or a drag handler ends the drag.
    expect(result.buttons.length).toBeGreaterThanOrEqual(1);
    expect(result.buttons.every((pressed) => pressed === 1)).toBe(true);
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  /*
   * The case `dragMouse` exists for. Obsidian's canvas shows its connection-drop menu only after a node's
   * connection handle is dragged onto empty canvas: the handle's `pointerdown` starts a pointer-capture drag
   * that begins only once the pointer has moved 5px, and the menu opens from the matching `pointerup`. A
   * click never moves, and a dispatched event is not trusted, so neither reaches the menu.
   */
  it('should open the canvas connection-drop menu by dragging a node connection handle onto empty canvas', async () => {
    const menuItems = await evalInObsidian({
      async callback({ app, lib }): Promise<string[]> {
        const NODE_HEIGHT = 60;
        const NODE_WIDTH = 120;
        const DROP_DISTANCE_IN_PIXELS = 150;
        // Canvas pans when a drag nears its edge (30px), so the drop stays well clear of it.
        const EDGE_CLEARANCE_IN_PIXELS = 60;
        const CENTER_DIVISOR = 2;

        const file = await lib.createNote({
          content: JSON.stringify({
            edges: [],
            nodes: [{ height: NODE_HEIGHT, id: 'source', text: 'Source', type: 'text', width: NODE_WIDTH, x: 0, y: 0 }]
          }),
          path: 'drag.canvas'
        });

        const leaf = app.workspace.getLeaf(true);
        try {
          await leaf.openFile(file);
          if (leaf.view.getViewType() !== 'canvas') {
            throw new Error(`drag.canvas opened a ${leaf.view.getViewType()} view, not a canvas one.`);
          }

          const containerEl = leaf.view.containerEl;
          // The canvas renders its nodes after the view opens, so each element is looked up as it is waited on.
          function findLaidOut(selector: string): HTMLElement | null {
            const element = containerEl.querySelector<HTMLElement>(selector);
            return element && element.getBoundingClientRect().width > 0 ? element : null;
          }

          await lib.waitUntil({ message: 'the canvas node to be laid out', predicate: () => findLaidOut('.canvas-node') !== null });
          const nodeEl = findLaidOut('.canvas-node');
          const wrapperEl = findLaidOut('.canvas-wrapper');
          if (!nodeEl || !wrapperEl) {
            throw new Error('The canvas rendered no node or no wrapper.');
          }

          // The connection handles belong to the node under the pointer, so the pointer goes there first.
          const nodeRect = nodeEl.getBoundingClientRect();
          const wrapperRect = wrapperEl.getBoundingClientRect();
          await lib.moveMouse({ x: nodeRect.left + nodeRect.width / CENTER_DIVISOR, y: nodeRect.top + nodeRect.height / CENTER_DIVISOR });

          // Drag out of whichever side has more empty canvas beside it.
          const roomOnRight = wrapperRect.right - nodeRect.right;
          const roomOnLeft = nodeRect.left - wrapperRect.left;
          const side = roomOnRight >= roomOnLeft ? 'right' : 'left';
          const room = Math.max(roomOnRight, roomOnLeft) - EDGE_CLEARANCE_IN_PIXELS;
          if (room < DROP_DISTANCE_IN_PIXELS / CENTER_DIVISOR) {
            throw new Error(`The canvas has only ${String(room)}px of empty space beside the node to drop on.`);
          }

          const handleSelector = `.canvas-node-connection-point[data-side="${side}"]`;
          await lib.waitUntil({ message: `the ${side} connection handle to be laid out`, predicate: () => findLaidOut(handleSelector) !== null });
          const handleEl = findLaidOut(handleSelector);
          if (!handleEl) {
            throw new Error(`The canvas rendered no ${side} connection handle.`);
          }

          const handleRect = handleEl.getBoundingClientRect();
          const from = { x: handleRect.left + handleRect.width / CENTER_DIVISOR, y: handleRect.top + handleRect.height / CENTER_DIVISOR };
          const distance = Math.min(DROP_DISTANCE_IN_PIXELS, room);
          const to = { x: side === 'right' ? from.x + distance : from.x - distance, y: from.y };

          await lib.dragMouse({ from, to });

          await lib.waitUntil({ message: 'the connection-drop menu to open', predicate: () => document.querySelector('.menu') !== null });

          const titles = [...document.querySelectorAll('.menu .menu-item-title')].map((titleEl) => titleEl.textContent);
          /*
           * `Menu.showAtPosition` attaches the menu's DOM at once but registers its Escape handler in `onload`,
           * which it defers with `setTimeout(..., 0)`. Chromium runs input ahead of timers, so on a loaded
           * renderer a trusted Escape sent as soon as the menu appears can arrive before that handler exists,
           * and the menu stays open. A zero-delay timer queued now runs after the menu's, so it has loaded.
           */
          await new Promise<void>((resolve) => {
            globalThis.setTimeout(resolve, 0);
          });
          await lib.pressKey({ key: 'Escape' });
          await lib.waitUntil({ message: 'the menu to close', predicate: () => document.querySelector('.menu') === null });
          return titles;
        } finally {
          leaf.detach();
          await app.vault.delete(file);
        }
      },
      vaultPath: vault.path
    });

    expect(menuItems).toContain('Add card');
  }, TEST_TIMEOUT_IN_MILLISECONDS);

  /*
   * A popout is its own Electron web contents, so input sent to the main window's never reaches it. Before
   * the helpers took a target window, every one of them injected into the main window, so a test driving a
   * popout (a settings page opened in a new window, an editor in a popout leaf) could not reach it at all.
   * Each case opens its own popout and detaches it afterwards, which closes the window.
   */
  describe('popout windows', () => {
    it('should press a key in the window it is given, and the main window by default', async () => {
      const result = await evalInObsidian({
        async callback({ app, lib }): Promise<Record<string, string[]>> {
          const leaf = app.workspace.openPopoutLeaf();
          try {
            const popoutWindow = leaf.getContainer().win;
            await lib.waitUntil({ message: 'the popout to load', predicate: () => popoutWindow.document.readyState === 'complete' });

            const keys: Record<string, string[]> = { main: [], popout: [] };
            function recordMain($event: KeyboardEvent): void {
              keys['main']?.push(`${$event.key}:${String($event.isTrusted)}`);
            }
            function recordPopout($event: KeyboardEvent): void {
              keys['popout']?.push(`${$event.key}:${String($event.isTrusted)}`);
            }

            document.addEventListener('keydown', recordMain, { capture: true });
            popoutWindow.document.addEventListener('keydown', recordPopout, { capture: true });
            try {
              await lib.pressKey({ key: 'Escape', window: popoutWindow });
              await lib.waitUntil({ message: 'the key in the popout', predicate: () => keys['popout']?.length === 1 });
              await lib.pressKey({ key: 'Escape' });
              await lib.waitUntil({ message: 'the key in the main window', predicate: () => keys['main']?.length === 1 });
              return keys;
            } finally {
              document.removeEventListener('keydown', recordMain, { capture: true });
              popoutWindow.document.removeEventListener('keydown', recordPopout, { capture: true });
            }
          } finally {
            leaf.detach();
          }
        },
        vaultPath: vault.path
      });

      expect(result).toStrictEqual({ main: ['Escape:true'], popout: ['Escape:true'] });
    }, TEST_TIMEOUT_IN_MILLISECONDS);

    it('should type into an editor in a popout', async () => {
      const content = await evalInObsidian({
        async callback({ app, lib, obsidianModule }): Promise<string> {
          const file = app.vault.getFileByPath('note.md');
          if (!file) {
            throw new Error('note.md is missing from the vault.');
          }

          const leaf = app.workspace.openPopoutLeaf();
          try {
            await leaf.openFile(file);
            const view = leaf.view;
            if (!(view instanceof obsidianModule.MarkdownView)) {
              throw new TypeError(`The popout opened a ${view.getViewType()} view, not a markdown one.`);
            }

            await lib.waitUntil({ message: 'the popout to load', predicate: () => leaf.getContainer().doc.readyState === 'complete' });
            await lib.typeIntoEditor({ editor: view.editor, text: 'typed' });
            return view.editor.getValue();
          } finally {
            leaf.detach();
          }
        },
        vaultPath: vault.path
      });

      expect(content).toBe('# note\ntyped');
    }, TEST_TIMEOUT_IN_MILLISECONDS);

    it('should click an element in a popout in that popout', async () => {
      const events = await evalInObsidian({
        async callback({ app, lib }): Promise<ObservedEvent[]> {
          const leaf = app.workspace.openPopoutLeaf();
          try {
            const popoutDocument = leaf.getContainer().doc;
            await lib.waitUntil({ message: 'the popout to load', predicate: () => popoutDocument.readyState === 'complete' });

            const target = popoutDocument.body.createDiv();
            target.setCssStyles({ height: '80px', left: '24px', position: 'fixed', top: '120px', width: '160px', zIndex: '2147483647' });
            const observed: ObservedEvent[] = [];
            target.addEventListener('click', ($event: Event) => {
              observed.push({ isTrusted: $event.isTrusted, type: $event.type });
            });

            await lib.clickElement({ element: target });
            await lib.waitUntil({ message: 'the click in the popout', predicate: () => observed.length > 0 });
            return observed;
          } finally {
            leaf.detach();
          }
        },
        vaultPath: vault.path
      });

      expect(events).toStrictEqual([{ isTrusted: true, type: 'click' }]);
    }, TEST_TIMEOUT_IN_MILLISECONDS);

    // An iframe's window has no Electron bridge, so there is no web contents to inject into. Saying so beats
    // delivering the key to the main window, which is what the helper would otherwise have done.
    it('should refuse a window that has no Electron bridge', async () => {
      const message = await evalInObsidian({
        async callback({ lib }): Promise<string> {
          const frame = document.body.createEl('iframe');
          try {
            const frameWindow = frame.contentWindow;
            if (!frameWindow) {
              throw new Error('The iframe has no window.');
            }

            await lib.pressKey({ key: 'Escape', window: frameWindow });
            return '';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          } finally {
            frame.remove();
          }
        },
        vaultPath: vault.path
      });

      expect(message).toContain('no Electron bridge');
    }, TEST_TIMEOUT_IN_MILLISECONDS);
  });
});

/**
 * Counts observed events by type, so a suite can assert HOW MANY of each a gesture produced.
 *
 * @param events - The events one gesture delivered.
 * @returns A count per event type, with absent types simply missing rather than zero — so
 *   `toStrictEqual` states the whole expected shape in one assertion.
 */
function countByType(events: readonly ObservedEvent[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const $event of events) {
    counts[$event.type] = (counts[$event.type] ?? 0) + 1;
  }

  return counts;
}
