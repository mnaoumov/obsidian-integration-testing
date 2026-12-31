import { setTimeout as sleep } from 'node:timers/promises';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { pollInObsidian } from '../eval/poll-in-obsidian.ts';
import { getTestSignal } from '../transport/context-provider.ts';
import { registerTestSignalHooks } from './test-signal.ts';

vi.mock('../eval/eval-in-obsidian.ts', () => ({ evalInObsidian: vi.fn() }));

const SHORT_TEST_TIMEOUT_IN_MILLISECONDS = 300;
const POLL_INTERVAL_IN_MILLISECONDS = 20;
const SETTLE_DELAY_IN_MILLISECONDS = 100;

registerTestSignalHooks();

describe('registerTestSignalHooks', () => {
  describe('in a test and its hooks', () => {
    const signals: Record<string, AbortSignal | null> = {};

    beforeAll(() => {
      signals['beforeAll'] = getTestSignal();
    });

    beforeEach(() => {
      signals['beforeEach'] = getTestSignal();
    });

    afterEach(() => {
      signals['afterEach'] = getTestSignal();
    });

    afterAll(() => {
      const { test: testSignal } = signals;
      expect(testSignal).toBeInstanceOf(AbortSignal);
      expect(signals).toEqual({ afterEach: testSignal, beforeAll: null, beforeEach: testSignal, test: testSignal });
      expect(getTestSignal()).toBeNull();
    });

    it('should give the signal of the test', ({ signal }) => {
      signals['test'] = getTestSignal();

      expect(getTestSignal()).toBe(signal);
    });
  });

  describe('after a test whose cleanup failed', () => {
    describe('with a failing hook', () => {
      afterEach(() => {
        throw new Error('The cleanup fails on purpose.');
      });

      it.fails('fails in its afterEach hook', () => {
        expect(getTestSignal()).not.toBeNull();
      });
    });

    it('should still give the signal of the test', ({ signal }) => {
      expect(getTestSignal()).toBe(signal);
    });
  });

  describe('in concurrent tests', () => {
    for (const name of ['first', 'second']) {
      it.concurrent(`should give the ${name} no signal, because it could be the other one's`, async ({ expect: expectInTest }) => {
        await sleep(SETTLE_DELAY_IN_MILLISECONDS);
        expectInTest(getTestSignal()).toBeNull();
        await sleep(SETTLE_DELAY_IN_MILLISECONDS);
      });
    }
  });

  describe('for a poll that outlives its test', () => {
    let testSignal: AbortSignal | null = null;

    // The test has to time out for real, so it is expected to fail, and the tests after it read what it left.
    it.fails('times out on a poll that is never satisfied', { timeout: SHORT_TEST_TIMEOUT_IN_MILLISECONDS }, async ({ signal }) => {
      testSignal = signal;
      vi.mocked(evalInObsidian).mockResolvedValue(false);
      await pollInObsidian({
        intervalInMilliseconds: POLL_INTERVAL_IN_MILLISECONDS,
        poll: () => false,
        timeoutMessage: 'the note opens',
        until: (isReady) => isReady
      });
    });

    it('should name the poll as the cause of the error Vitest reports, with a stack that leads to it', () => {
      expect(testSignal?.reason).toMatchObject({
        cause: {
          message: 'pollInObsidian was still polling when the test timed out: the note opens',
          stack: expect.stringContaining('test-signal.test.ts') as string
        },
        message: expect.stringContaining('Test timed out') as string
      });
    });

    it('should not poll on into the tests after it', async () => {
      await sleep(SETTLE_DELAY_IN_MILLISECONDS);
      vi.mocked(evalInObsidian).mockClear();
      await sleep(SETTLE_DELAY_IN_MILLISECONDS);

      expect(evalInObsidian).not.toHaveBeenCalled();
    });
  });
});
