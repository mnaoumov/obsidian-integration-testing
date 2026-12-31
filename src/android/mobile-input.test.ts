import {
  describe,
  expect,
  it
} from 'vitest';

import {
  buildClaimInputExpression,
  buildResolveInputExpression,
  checkInputClaimGranted,
  codePointOf,
  readEarlyEndedCompositionText,
  toCdpInputCommands,
  toCdpModifiers
} from './mobile-input.ts';

describe('buildClaimInputExpression', () => {
  it('should claim the id in the page', () => {
    expect(buildClaimInputExpression('7'))
      .toBe('window.__obsidianIntegrationTesting?.claimInput?.("7")');
  });

  it('should escape an id that would otherwise break out of the expression', () => {
    expect(buildClaimInputExpression('7"); alert(1); //'))
      .toBe(String.raw`window.__obsidianIntegrationTesting?.claimInput?.("7\"); alert(1); //")`);
  });

  it('should optional-chain the whole call, so claiming against a page that has navigated is a no-op', () => {
    expect(buildClaimInputExpression('7')).toContain('?.claimInput?.(');
  });
});

describe('checkInputClaimGranted', () => {
  it('should grant the claim when the page says true', () => {
    expect(checkInputClaimGranted({ result: { type: 'boolean', value: true } })).toBe(true);
  });

  // The whole point: the SECOND host to service one broadcast `Runtime.bindingCalled` must not inject
  // the gesture again.
  it('should refuse the claim when the page says false', () => {
    expect(checkInputClaimGranted({ result: { type: 'boolean', value: false } })).toBe(false);
  });

  // Fails OPEN, deliberately. A doubled tap is a bad day; a gesture nobody injects is a hang.
  it.each([
    ['an undefined value, as a page without the namespace yields', { result: { type: 'undefined' } }],
    ['an empty result', {}],
    ['a null result', null],
    ['a non-object result', 'unexpected']
  ])('should grant the claim for %s', (_description, result) => {
    expect(checkInputClaimGranted(result)).toBe(true);
  });
});

describe('buildResolveInputExpression', () => {
  it('should resolve with a null error on success', () => {
    expect(buildResolveInputExpression('7'))
      .toBe('window.__obsidianIntegrationTesting?.resolveInput?.("7", null)');
  });

  it('should carry the failure message through to the renderer', () => {
    expect(buildResolveInputExpression('7', 'boom'))
      .toBe('window.__obsidianIntegrationTesting?.resolveInput?.("7", "boom")');
  });

  it('should escape a message that would otherwise break out of the expression', () => {
    const expression = buildResolveInputExpression('7', 'he said "stop"\n); alert(1); //');

    expect(expression).toContain(String.raw`\"stop\"`);
    expect(expression).toContain(String.raw`\n`);
    expect(expression.endsWith('//")')).toBe(true);
  });

  it('should optional-chain the whole call, so answering a page that has navigated is a no-op', () => {
    expect(buildResolveInputExpression('7')).toContain('?.resolveInput?.(');
  });
});

describe('codePointOf', () => {
  it('should return the code point of a single character', () => {
    expect(codePointOf('0')).toBe(48);
    expect(codePointOf('9')).toBe(57);
    expect(codePointOf('A')).toBe(65);
    expect(codePointOf('Z')).toBe(90);
  });

  it('should read the FIRST code point of a longer string', () => {
    expect(codePointOf('AB')).toBe(65);
  });

  it('should treat an astral-plane character as one code point, not a surrogate half', () => {
    expect(codePointOf('😀')).toBe(0x1_F6_00);
  });

  it('should throw on an empty string, the case every call site would otherwise guard against', () => {
    expect(() => codePointOf('')).toThrow('codePointOf received an empty string.');
  });
});

describe('toCdpModifiers', () => {
  it('should be zero for no modifiers', () => {
    expect(toCdpModifiers([])).toBe(0);
  });

  it('should map each resolved modifier name to its CDP bit', () => {
    expect(toCdpModifiers(['alt'])).toBe(1);
    expect(toCdpModifiers(['control'])).toBe(2);
    expect(toCdpModifiers(['meta'])).toBe(4);
    expect(toCdpModifiers(['shift'])).toBe(8);
  });

  it('should combine modifiers into one bitmask', () => {
    expect(toCdpModifiers(['control', 'shift'])).toBe(10);
    expect(toCdpModifiers(['alt', 'control', 'meta', 'shift'])).toBe(15);
  });

  it('should ignore an unknown name rather than throw, so a drifted twin still presses the key', () => {
    expect(toCdpModifiers(['control', 'hyper'])).toBe(2);
  });
});

describe('toCdpInputCommands: composition', () => {
  it('should open or update a composition with its selection', () => {
    expect(toCdpInputCommands({ kind: 'setComposition', selectionEnd: 2, selectionStart: 1, text: 'br' })).toEqual([
      { method: 'Input.imeSetComposition', params: { selectionEnd: 2, selectionStart: 1, text: 'br' } }
    ]);
  });

  it('should commit a composition with insertText', () => {
    expect(toCdpInputCommands({ kind: 'commitComposition', text: 'brb ' })).toEqual([
      { method: 'Input.insertText', params: { text: 'brb ' } }
    ]);
  });
});

describe('toCdpInputCommands: a composition the page ended early', () => {
  const backspace = toCdpInputCommands({ key: 'Backspace', kind: 'key', modifiers: [] });

  it('should commit only the text that is still missing', () => {
    expect(toCdpInputCommands({ kind: 'commitComposition', text: 'brb ' }, 'brb')).toEqual([
      { method: 'Input.insertText', params: { text: ' ' } }
    ]);
  });

  it('should send nothing when the early end already committed the whole text', () => {
    expect(toCdpInputCommands({ kind: 'commitComposition', text: 'brb' }, 'brb')).toEqual([]);
  });

  it('should delete a committed text the commit does not extend, then insert the commit', () => {
    expect(toCdpInputCommands({ kind: 'commitComposition', text: 'the' }, 'teh')).toEqual([
      ...backspace,
      ...backspace,
      ...backspace,
      { method: 'Input.insertText', params: { text: 'the' } }
    ]);
  });

  it('should delete the committed text before opening the next composition, one press per grapheme', () => {
    expect(toCdpInputCommands({ kind: 'setComposition', selectionEnd: 3, selectionStart: 3, text: 'b👍🏽b' }, 'b👍🏽')).toEqual([
      ...backspace,
      ...backspace,
      { method: 'Input.imeSetComposition', params: { selectionEnd: 3, selectionStart: 3, text: 'b👍🏽b' } }
    ]);
  });
});

describe('readEarlyEndedCompositionText', () => {
  it('should read the text a claim answered with', () => {
    expect(readEarlyEndedCompositionText({ result: { type: 'string', value: 'brb' } })).toBe('brb');
  });

  it.each([
    ['a plain claim', { result: { type: 'boolean', value: true } }],
    ['an empty result', {}],
    ['a null result', null],
    ['a non-object result', 'unexpected']
  ])('should read nothing from %s', (_description, result) => {
    expect(readEarlyEndedCompositionText(result)).toBeNull();
  });

  it('should still grant the claim that carries the text', () => {
    expect(checkInputClaimGranted({ result: { type: 'string', value: 'brb' } })).toBe(true);
  });
});

describe('toCdpInputCommands: pointer', () => {
  it('should expand a tap into a touch pair, releasing with an empty touchPoints list', () => {
    expect(toCdpInputCommands({ kind: 'tap', modifiers: [], x: 10.5, y: 20.5 })).toEqual([
      {
        method: 'Input.dispatchTouchEvent',
        params: { modifiers: 0, touchPoints: [{ x: 10.5, y: 20.5 }], type: 'touchStart' }
      },
      {
        method: 'Input.dispatchTouchEvent',
        params: { modifiers: 0, touchPoints: [], type: 'touchEnd' }
      }
    ]);
  });

  // A touch pair held apart by a dwell is injected past Android's gesture recognizer, so no long press is
  // ever recognized and the pair reads as a tap however long the wait. The single gesture command is the
  // whole fix, so the shape is asserted exactly rather than by a property.
  it('should synthesize a long press as ONE gesture command, not a touch pair', () => {
    expect(toCdpInputCommands({ kind: 'longPress', modifiers: [], x: 10.5, y: 20.5 })).toEqual([
      {
        method: 'Input.synthesizeTapGesture',
        params: { duration: 1500, gestureSourceType: 'touch', x: 10.5, y: 20.5 }
      }
    ]);
  });

  it('should hold the long press past Android\'s 500ms recognition threshold', () => {
    const [gesture] = toCdpInputCommands({ kind: 'longPress', modifiers: [], x: 1, y: 2 });

    expect(gesture?.params['duration']).toBeGreaterThan(500);
  });

  it('should hold a long press for the hold the request asks for', () => {
    const [gesture] = toCdpInputCommands({ holdInMilliseconds: 4000.4, kind: 'longPress', modifiers: [], x: 1, y: 2 });

    expect(gesture?.params['duration']).toBe(4000);
  });

  it.each([NaN, Infinity, 300])('should fall back to the default hold for %s', (holdInMilliseconds) => {
    const [gesture] = toCdpInputCommands({ holdInMilliseconds, kind: 'longPress', modifiers: [], x: 1, y: 2 });

    expect(gesture?.params['duration']).toBe(1500);
  });

  // The gesture API takes no modifier bitmask, and a touch screen has no modifier keys to hold during a
  // press — so a modifier a caller passes is dropped rather than mistranslated into the tap's spelling.
  it('should not carry modifiers on a long press, which has nowhere to put them', () => {
    const [gesture] = toCdpInputCommands({ kind: 'longPress', modifiers: ['shift'], x: 1, y: 2 });

    expect(gesture?.params).not.toHaveProperty('modifiers');
  });

  it('should carry modifiers on both halves of the gesture', () => {
    const commands = toCdpInputCommands({ kind: 'tap', modifiers: ['shift'], x: 1, y: 2 });

    expect(commands.map((command) => command.params['modifiers'])).toEqual([8, 8]);
  });
});

describe('toCdpInputCommands: key', () => {
  it('should send a printable character as ONE text-carrying keyDown, then keyUp', () => {
    expect(toCdpInputCommands({ key: 'a', kind: 'key', modifiers: [] })).toEqual([
      { method: 'Input.dispatchKeyEvent', params: { code: 'KeyA', key: 'a', modifiers: 0, text: 'a', type: 'keyDown', windowsVirtualKeyCode: 65 } },
      { method: 'Input.dispatchKeyEvent', params: { code: 'KeyA', key: 'a', modifiers: 0, type: 'keyUp', windowsVirtualKeyCode: 65 } }
    ]);
  });

  it('should never split a key press into rawKeyDown and char, which CodeMirror on Android reads as two keys', () => {
    for (const key of ['Enter', 'Tab', 'a']) {
      const types = toCdpInputCommands({ key, kind: 'key', modifiers: [] }).map((command) => command.params['type']);

      expect(types).toEqual(['keyDown', 'keyUp']);
    }
  });

  it('should send a key that produces no text as a rawKeyDown, exactly as a real key does', () => {
    const commands = toCdpInputCommands({ key: 'Escape', kind: 'key', modifiers: [] });

    expect(commands.map((command) => command.params['type'])).toEqual(['rawKeyDown', 'keyUp']);
    expect(commands.every((command) => command.params['text'] === undefined)).toBe(true);
  });

  it('should give Enter and Tab their real text, so a trusted Enter inserts a newline', () => {
    const [enterChar] = toCdpInputCommands({ key: 'Enter', kind: 'key', modifiers: [] });
    const [tabChar] = toCdpInputCommands({ key: 'Tab', kind: 'key', modifiers: [] });

    expect(enterChar?.params['text']).toBe('\r');
    expect(enterChar?.params['windowsVirtualKeyCode']).toBe(13);
    expect(tabChar?.params['text']).toBe('\t');
    expect(tabChar?.params['windowsVirtualKeyCode']).toBe(9);
  });

  it('should resolve a digit to its Digit code', () => {
    const [rawKeyDown] = toCdpInputCommands({ key: '2', kind: 'key', modifiers: [] });

    expect(rawKeyDown?.params['code']).toBe('Digit2');
    expect(rawKeyDown?.params['windowsVirtualKeyCode']).toBe(50);
  });

  it('should upper-case the virtual key code while keeping the typed character verbatim', () => {
    const commands = toCdpInputCommands({ key: 'z', kind: 'key', modifiers: [] });

    expect(commands[0]?.params['windowsVirtualKeyCode']).toBe(90);
    expect(commands[0]?.params['text']).toBe('z');
  });

  it('should carry a character with no stable physical key as text with an empty code', () => {
    const commands = toCdpInputCommands({ key: '€', kind: 'key', modifiers: [] });

    expect(commands[0]?.params['code']).toBe('');
    expect(commands[0]?.params['text']).toBe('€');
  });

  it('should treat a single astral-plane code point as one character rather than a name', () => {
    const commands = toCdpInputCommands({ key: '😀', kind: 'key', modifiers: [] });

    expect(commands[0]?.params['text']).toBe('😀');
  });

  it('should send no text for a letter held with a shortcut modifier', () => {
    for (const modifiers of [['control'], ['meta'], ['alt'], ['control', 'shift'], ['control', 'alt', 'meta']]) {
      const commands = toCdpInputCommands({ key: 'a', kind: 'key', modifiers });

      expect(commands.map((command) => command.params['type'])).toEqual(['rawKeyDown', 'keyUp']);
      expect(commands.every((command) => command.params['text'] === undefined)).toBe(true);
    }
  });

  it('should keep the text of a letter held with Shift, or with Ctrl+Alt, which is AltGr', () => {
    for (const modifiers of [['shift'], ['control', 'alt']]) {
      const [keyDown] = toCdpInputCommands({ key: 'a', kind: 'key', modifiers });

      expect(keyDown?.params['type']).toBe('keyDown');
      expect(keyDown?.params['text']).toBe('a');
    }
  });

  it('should keep the text of Enter under every modifier, which is what fires its keypress', () => {
    for (const modifier of ['alt', 'control', 'meta', 'shift']) {
      const [keyDown] = toCdpInputCommands({ key: 'Enter', kind: 'key', modifiers: [modifier] });

      expect(keyDown?.params['type']).toBe('keyDown');
      expect(keyDown?.params['text']).toBe('\r');
    }
  });

  it('should apply modifiers to every event of the press', () => {
    const commands = toCdpInputCommands({ key: 'a', kind: 'key', modifiers: ['control'] });

    expect(commands.map((command) => command.params['modifiers'])).toEqual([2, 2]);
  });

  it('should throw on an unknown multi-character key name rather than press nothing', () => {
    expect(() => toCdpInputCommands({ key: 'Ctrl+K', kind: 'key', modifiers: [] }))
      .toThrow('pressKey received an unknown key name on mobile: "Ctrl+K"');
  });
});
