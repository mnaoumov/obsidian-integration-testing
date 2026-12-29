import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { noopAsync } from '../../noop.ts';
import { CdpSocketClosedError } from '../cdp-socket-closed-error.ts';
import {
  CLOSED_SOCKET_CAUSE_TIMEOUT_IN_MILLISECONDS,
  resolveClosedSocketError
} from './closed-socket-cause.ts';
import { OwnedInstanceExitedError } from './owned-instance-exited-error.ts';

const CDP_URL = 'http://localhost:1';
const closedSocketError = new CdpSocketClosedError('CDP socket closed (code 1006) before the command was answered');
const recordedDeath = new OwnedInstanceExitedError({ cdpUrl: CDP_URL, code: 0 });
const unrecordedDeath = new OwnedInstanceExitedError({ cdpUrl: CDP_URL });

interface Outcome {
  readonly elapsedInMilliseconds: number;
  readonly error: Error;
}

async function resolveWithProbe(probe: () => Promise<void>): Promise<Outcome> {
  let now = 0;
  const error = await resolveClosedSocketError({
    closedSocketError,
    nowInMilliseconds: () => now,
    probe,
    sleep: async (milliseconds) => {
      now += milliseconds;
      await noopAsync();
    }
  });
  return { elapsedInMilliseconds: now, error };
}

describe('resolveClosedSocketError', () => {
  it('should report a death whose exit is already recorded at once', async () => {
    const outcome = await resolveWithProbe(vi.fn<() => Promise<void>>().mockRejectedValue(recordedDeath));

    expect(outcome.error).toBe(recordedDeath);
    expect(outcome.elapsedInMilliseconds).toBe(0);
  });

  it('should wait for the port to go and for the exit to be recorded', async () => {
    const probe = vi.fn<() => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new TypeError('terminated'))
      .mockRejectedValueOnce(unrecordedDeath)
      .mockRejectedValue(recordedDeath);

    const outcome = await resolveWithProbe(probe);

    expect(outcome.error).toBe(recordedDeath);
    expect(probe).toHaveBeenCalledTimes(4);
  });

  it('should report the death without its exit when nothing recorded it in time', async () => {
    const outcome = await resolveWithProbe(vi.fn<() => Promise<void>>().mockRejectedValue(unrecordedDeath));

    expect(outcome.error).toBe(unrecordedDeath);
    expect(outcome.elapsedInMilliseconds).toBe(CLOSED_SOCKET_CAUSE_TIMEOUT_IN_MILLISECONDS);
  });

  it('should keep the closed-socket error while the instance goes on answering', async () => {
    const outcome = await resolveWithProbe(vi.fn<() => Promise<void>>().mockResolvedValue());

    expect(outcome.error).toBe(closedSocketError);
    expect(outcome.error.name).toBe('CdpSocketClosedError');
  });
});
