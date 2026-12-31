import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { noop } from '../noop.ts';
import {
  describePoll,
  runUntilTestTimeout
} from './run-until-test-timeout.ts';

class TestRunAbortError extends Error {
  public override readonly name = 'TestRunAbortError';
}

function hang(): Promise<never> {
  return new Promise<never>(noop);
}

describe('describePoll', () => {
  it('should prefer the message of the caller', () => {
    expect(describePoll({ poll: () => true, timeoutMessage: 'the note opens' })).toBe('the note opens');
  });

  it('should name the poll by its source on one line', () => {
    const checkPoll = Object.assign(() => true, { toString: () => 'poll({ app }) {\n    return app.isReady;\n  }' });

    expect(describePoll({ poll: checkPoll, timeoutMessage: undefined })).toBe('poll({ app }) { return app.isReady; }');
  });

  it('should cut a long source', () => {
    const checkPoll = Object.assign(() => true, { toString: () => 'x'.repeat(201) });

    expect(describePoll({ poll: checkPoll, timeoutMessage: undefined })).toBe(`${'x'.repeat(200)}…`);
  });
});

describe('runUntilTestTimeout', () => {
  it('should run without a signal when the test has none', async () => {
    const run = vi.fn(() => Promise.resolve('ready'));

    await expect(runUntilTestTimeout({ description: 'the note opens', run, testSignal: null })).resolves.toBe('ready');

    expect(run).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('should run in full in the cleanup of a test that already timed out', async () => {
    const run = vi.fn(() => Promise.resolve('ready'));

    await expect(runUntilTestTimeout({ description: 'the note closes', run, testSignal: AbortSignal.abort() })).resolves.toBe('ready');

    expect(run).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('should resolve with the result, and leave the later error of the test alone', async () => {
    const abortController = new AbortController();
    const testError = new Error('Test timed out in 45000ms.');

    await expect(runUntilTestTimeout({
      description: 'the note opens',
      run: () => Promise.resolve('ready'),
      testSignal: abortController.signal
    })).resolves.toBe('ready');
    abortController.abort(testError);

    expect(testError.cause).toBeUndefined();
  });

  it('should reject with the poll\'s own error when that comes first', async () => {
    await expect(runUntilTestTimeout({
      description: 'the note opens',
      run: () => Promise.reject(new Error('eval failed')),
      testSignal: new AbortController().signal
    })).rejects.toThrow('eval failed');
  });

  it('should end a hung poll with the test, and name it as the cause of the test\'s error', async () => {
    const abortController = new AbortController();
    const testError = new Error('Test timed out in 45000ms.');
    const poll = runUntilTestTimeout({ description: 'the note opens', run: hang, testSignal: abortController.signal });
    abortController.abort(testError);

    await expect(poll).rejects.toThrow('pollInObsidian was still polling when the test timed out: the note opens');
    await expect(poll).rejects.toBe(testError.cause);
  });

  it('should keep a cause the test\'s error already has', async () => {
    const abortController = new AbortController();
    const cause = new Error('the first poll');
    const testError = new Error('Test timed out in 45000ms.', { cause });
    const poll = runUntilTestTimeout({ description: 'the second poll', run: hang, testSignal: abortController.signal });
    abortController.abort(testError);

    await expect(poll).rejects.toThrow('the second poll');
    expect(testError.cause).toBe(cause);
  });

  it('should end a hung poll with the reason of a cancelled run, which is no timeout', async () => {
    const abortController = new AbortController();
    const cancelError = new TestRunAbortError('The test run was aborted.');
    const poll = runUntilTestTimeout({ description: 'the note opens', run: hang, testSignal: abortController.signal });
    abortController.abort(cancelError);

    await expect(poll).rejects.toBe(cancelError);
    expect(cancelError.cause).toBeUndefined();
  });

  it('should end a hung poll on a reason that is not an error', async () => {
    const abortController = new AbortController();
    const poll = runUntilTestTimeout({ description: 'the note opens', run: hang, testSignal: abortController.signal });
    abortController.abort('cancelled');

    await expect(poll).rejects.toThrow('the note opens');
  });
});
