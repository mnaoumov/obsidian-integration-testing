import {
  describe,
  expect,
  it
} from 'vitest';

import type { FrameworkFailure } from './framework-failure.ts';

import {
  ACTIVITY_MANAGER_PROBE_SCRIPT,
  AndroidFrameworkFailureError,
  checkIsActivityManagerBlocked,
  parseSystemServerDeathLine,
  SYSTEM_SERVER_DEATH_QUERY
} from './framework-failure.ts';

const DEATH_LINE = '12-28 22:36:31.683   624   655 W Watchdog: *** WATCHDOG KILLING SYSTEM PROCESS: Blocked in monitor com.android.server.am.ActivityManagerService on monitor thread (watchdog.monitor) for 68s';

function createRestartedFailure(logLine: null | string): FrameworkFailure {
  return {
    kind: 'restarted',
    logLine,
    restart: { from: { count: 1, kind: 'start-count', uptime: '9000' }, to: { count: 2, kind: 'start-count', uptime: '193000' } }
  };
}

describe('device scripts', () => {
  it('should ask ActivityManager with a timeout of its own', () => {
    expect(ACTIVITY_MANAGER_PROBE_SCRIPT).toBe('dumpsys -t 5 activity lru 2>&1; true');
  });

  it('should filter the death line on the device', () => {
    expect(SYSTEM_SERVER_DEATH_QUERY).toContain('WATCHDOG KILLING SYSTEM PROCESS|FATAL EXCEPTION IN SYSTEM PROCESS');
  });
});

describe('checkIsActivityManagerBlocked', () => {
  it('should recognize the timeout dumpsys reports', () => {
    expect(checkIsActivityManagerBlocked('\r\n*** SERVICE \'activity\' DUMP TIMEOUT (5000ms) EXPIRED ***\r\n')).toBe(true);
  });

  it.each([
    ['an answer', 'ACTIVITY MANAGER LRU PROCESSES (dumpsys activity lru)\n  Activities:'],
    ['no output', '']
  ])('should not read %s as a block', (_name, output) => {
    expect(checkIsActivityManagerBlocked(output)).toBe(false);
  });
});

describe('parseSystemServerDeathLine', () => {
  it('should take the newest line, trimmed', () => {
    expect(parseSystemServerDeathLine(`older SYSTEM PROCESS line\r\n${DEATH_LINE}\r\n`)).toBe(DEATH_LINE);
  });

  it.each(['', 'error: closed'])('should answer null for %j', (output) => {
    expect(parseSystemServerDeathLine(output)).toBeNull();
  });
});

describe('AndroidFrameworkFailureError', () => {
  it('should name the restart, quote the log and keep the cause', () => {
    const cause = new Error('connect ECONNREFUSED');
    const error = new AndroidFrameworkFailureError({ cause, failure: createRestartedFailure(DEATH_LINE) });
    expect(error.name).toBe('AndroidFrameworkFailureError');
    expect(error.cause).toBe(cause);
    expect(error.message).toContain('(`system_server` start count 1 -> 2)');
    expect(error.message).toContain(`The device log says: ${DEATH_LINE}`);
  });

  it('should say when the log does not explain the restart', () => {
    expect(new AndroidFrameworkFailureError({ cause: null, failure: createRestartedFailure(null) }).message).toContain('The device log does not say why.');
  });

  it('should name a block without claiming a restart', () => {
    const { message } = new AndroidFrameworkFailureError({ cause: null, failure: { kind: 'blocked' } });
    expect(message).toContain('ActivityManager, inside `system_server`, did not answer the harness within 5s');
    expect(message).not.toContain('restarted while');
  });
});
