/**
 * @jest-environment node
 */

import { runUntilTestTimeout } from '../eval/run-until-test-timeout.ts';
import { noop } from '../noop.ts';
import { getTestSignal } from '../transport/context-provider.ts';
// eslint-disable-next-line import-x/no-unassigned-import -- Registers the signal under test, as a consumer's `setupFilesAfterEnv` entry would.
import './setup.ts';

const SHORT_TIMEOUT_IN_MILLISECONDS = 1000;

function hang(): Promise<never> {
  return new Promise<never>(noop);
}

describe('jest test signal', () => {
  let hookSignal: AbortSignal | null = null;

  beforeEach(() => {
    hookSignal = getTestSignal();
  });

  it('should give a hook and a test a signal of their own', () => {
    expect(hookSignal).not.toBeNull();
    expect(getTestSignal()).not.toBeNull();
    expect(getTestSignal()).not.toBe(hookSignal);
  });

  it('should end a hung poll before Jest times the test out', async () => {
    await expect(runUntilTestTimeout({ description: 'the note opens', run: hang, testSignal: getTestSignal() }))
      .rejects.toThrow('pollInObsidian was still polling when the test timed out: the note opens');
  }, SHORT_TIMEOUT_IN_MILLISECONDS);
});
