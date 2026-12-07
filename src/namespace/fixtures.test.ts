import {
  describe,
  expect,
  it
} from 'vitest';

import { CLEAR_FIXTURES_EXPRESSION } from './fixtures.ts';

interface FakeNamespace {
  readonly fixtures?: Record<string, unknown>;
}

interface FakeWindow {
  readonly __obsidianIntegrationTesting?: FakeNamespace;
}

function runClearExpression(fakeWindow: FakeWindow): void {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func -- Evaluates the page expression against a stand-in window.
  const run = new Function('window', CLEAR_FIXTURES_EXPRESSION) as (window: FakeWindow) => void;
  run(fakeWindow);
}

describe('CLEAR_FIXTURES_EXPRESSION', () => {
  it('should empty the record in place, keeping the object a probe holds', () => {
    const fixtures: Record<string, unknown> = { first: 1, second: { nested: true } };
    const fakeWindow: FakeWindow = { __obsidianIntegrationTesting: { fixtures } };

    runClearExpression(fakeWindow);

    expect(fakeWindow.__obsidianIntegrationTesting?.fixtures).toBe(fixtures);
    expect(fixtures).toStrictEqual({});
  });

  it('should create neither the namespace nor the record', () => {
    const emptyWindow: FakeWindow = {};
    runClearExpression(emptyWindow);
    expect(emptyWindow).toStrictEqual({});

    const namespaceOnlyWindow: FakeWindow = { __obsidianIntegrationTesting: {} };
    runClearExpression(namespaceOnlyWindow);
    expect(namespaceOnlyWindow).toStrictEqual({ __obsidianIntegrationTesting: {} });
  });
});
