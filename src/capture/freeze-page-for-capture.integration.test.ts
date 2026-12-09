import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { freezePageForCapture } from './freeze-page-for-capture.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;

const PROBE_INPUT_ID = 'oit-freeze-page-probe-input';
const PROBE_SPINNER_ID = 'oit-freeze-page-probe-spinner';

interface ProbeState {
  readonly caretColor: string;
  readonly inputTransitionProperty: string;
  readonly isInputFocused: boolean;
  readonly spinnerPlayState: string;
}

const temporaryVault = new TemporaryVault();

beforeAll(async () => {
  await temporaryVault.register();
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
});

afterEach(async () => {
  await evalInObsidian({
    callback({ inputId, spinnerId }): void {
      activeDocument.querySelector(`#${inputId}`)?.remove();
      activeDocument.querySelector(`#${spinnerId}`)?.remove();
    },
    input: { inputId: PROBE_INPUT_ID, spinnerId: PROBE_SPINNER_ID },
    vaultPath: temporaryVault.path
  });
});

describe('freezePageForCapture integration', () => {
  it('hides the focused caret and freezes transitions and endless animations, then puts all of them back', async () => {
    await evalInObsidian({
      callback({ inputId, spinnerId }): void {
        const inputEl = activeDocument.body.createEl('input', { attr: { id: inputId } });
        inputEl.setCssStyles({ caretColor: 'rgb(255, 0, 0)', transition: 'opacity 5s linear' });
        inputEl.focus();
        const spinnerEl = activeDocument.body.createDiv({ attr: { id: spinnerId } });
        spinnerEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1000, iterations: Infinity });
      },
      input: { inputId: PROBE_INPUT_ID, spinnerId: PROBE_SPINNER_ID },
      vaultPath: temporaryVault.path
    });

    const before = await readProbeState();
    expect(before).toEqual({
      caretColor: 'rgb(255, 0, 0)',
      inputTransitionProperty: 'opacity',
      isInputFocused: true,
      spinnerPlayState: 'running'
    });

    const frozenPage = await freezePageForCapture({ vaultPath: temporaryVault.path });
    expect(frozenPage.isCaretHidden).toBe(true);
    expect(frozenPage.pausedAnimationCount).toBeGreaterThanOrEqual(1);
    expect(await readProbeState()).toEqual({
      caretColor: 'rgba(0, 0, 0, 0)',
      inputTransitionProperty: 'none',
      isInputFocused: true,
      spinnerPlayState: 'paused'
    });

    await frozenPage.restore();
    expect(await readProbeState()).toEqual(before);
  });
});

async function readProbeState(): Promise<ProbeState> {
  return await evalInObsidian({
    callback({ inputId, spinnerId }): ProbeState {
      const inputEl = activeDocument.querySelector(`#${inputId}`);
      const spinnerEl = activeDocument.querySelector(`#${spinnerId}`);
      if (!inputEl || !spinnerEl) {
        throw new Error('The freeze probe elements are missing.');
      }

      const inputStyle = getComputedStyle(inputEl);
      return {
        caretColor: inputStyle.caretColor,
        inputTransitionProperty: inputStyle.transitionProperty,
        isInputFocused: activeDocument.activeElement === inputEl,
        spinnerPlayState: spinnerEl.getAnimations()[0]?.playState ?? 'none'
      };
    },
    input: { inputId: PROBE_INPUT_ID, spinnerId: PROBE_SPINNER_ID },
    vaultPath: temporaryVault.path
  });
}
