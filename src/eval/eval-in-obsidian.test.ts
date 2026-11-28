import {
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi
} from 'vitest';

import type { ObsidianTransport } from '../transport/transport.ts';

import { ContextId } from '../transport/context-id.ts';
import { evalInObsidian } from './eval-in-obsidian.ts';
import { EvalResultLostError } from './eval-result-lost-error.ts';

const mockTransportEvaluate = vi.hoisted(() => vi.fn<ObsidianTransport['evaluate']>());
const mockTransportPreflightCheck = vi.hoisted(() => vi.fn<ObsidianTransport['preflightCheck']>().mockResolvedValue(undefined));
const mockTransportRegisterVault = vi.hoisted(() => vi.fn<ObsidianTransport['registerVault']>().mockResolvedValue(undefined));
const mockTransportUnregisterVault = vi.hoisted(() => vi.fn<ObsidianTransport['unregisterVault']>().mockResolvedValue(undefined));

const mockTransport: ObsidianTransport = {
  evaluate: mockTransportEvaluate,
  isMobile: false,
  preflightCheck: mockTransportPreflightCheck,
  registerVault: mockTransportRegisterVault,
  unregisterVault: mockTransportUnregisterVault
};

vi.mock('../namespace/namespace-bootstrap.ts', () => ({
  ensureNamespaceBootstrapped: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('../transport/transport-factory.ts', () => ({
  getOrCreateTransport: (): Promise<ObsidianTransport> => Promise.resolve(mockTransport)
}));

// eslint-disable-next-line unicorn/consistent-boolean-name -- A mock of `existsSync`, named after what it mocks.
const mockExistsSync = vi.hoisted(() => vi.fn<(path: string) => boolean>().mockReturnValue(true));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: mockExistsSync
  };
});

beforeEach(() => {
  mockTransportEvaluate.mockReset();
  mockTransportPreflightCheck.mockReset().mockResolvedValue(undefined);
  mockExistsSync.mockReset().mockReturnValue(true);
});

function getLastExpression(): string {
  const lastCall = mockTransportEvaluate.mock.lastCall;
  return (lastCall as unknown[])[0] as string;
}

describe('evalInObsidian', () => {
  it('should parse JSON result from transport output', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: { key: 'value' } }));
    const result = await evalInObsidian({
      callback(): Record<string, string> {
        return { key: 'value' };
      }
    });
    expect(result).toEqual({ key: 'value' });
  });

  it('should return void when transport outputs undefined envelope', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ type: 'undefined' }));

    expectTypeOf(
      // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Testing void function.
      await evalInObsidian({
        async callback({ pluginId }): Promise<void> {
          await Promise.resolve(pluginId);
        },
        input: { pluginId: 'test-plugin' }
      })
    ).toBeVoid();
  });

  it('should pass input and call transport.evaluate', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 5 }));
    const result = await evalInObsidian({
      callback({ a, b }): number {
        return a + b;
      },
      input: { a: 2, b: 3 }
    });
    expect(result).toBe(5);
    expect(mockTransportEvaluate).toHaveBeenCalled();
  });

  it('should generate syntactically valid JavaScript in the expression', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 5 }));
    await evalInObsidian({
      callback({ a, b }): number {
        return a + b;
      },
      input: { a: 2, b: 3 }
    });
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- We don't eval, we just check the syntax.
    expect(() => new Function(getLastExpression())).not.toThrow();
  });

  it('should generate valid JavaScript when input contain functions', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 10 }));
    await evalInObsidian({
      callback({ transform, value }): number {
        return transform(value);
      },
      input: {
        transform(this: void, x: number): number {
          return x * 2;
        },
        value: 5
      }
    });
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- We don't eval, we just check the syntax.
    expect(() => new Function(getLastExpression())).not.toThrow();
  });

  it('should inject context setup when contextId is provided', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 'ok' }));
    interface Context {
      // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The callback writes this context value during evaluation.
      value: number;
    }
    const contextId = new ContextId<Context>();
    await evalInObsidian({
      callback({ context }): string {
        context.value = 42;
        return 'ok';
      },
      contextId
    });
    const expression = getLastExpression();
    expect(expression).toContain(`"contextId": "${String(contextId)}"`);
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- We don't eval, we just check the syntax.
    expect(() => new Function(expression)).not.toThrow();
  });

  it('should not pass contextId when contextId is absent', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 1 }));
    await evalInObsidian({
      callback(): number {
        return 1;
      }
    });
    const expression = getLastExpression();
    expect(expression).not.toContain('"contextId"');
  });

  it('should throw with error details when Obsidian returns an error envelope', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ type: 'error', value: 'Error: something broke\n    at callback (eval:1:1)' }));
    await expect(evalInObsidian({
      callback(): string {
        return 'ok';
      }
    })).rejects.toThrow('evalInObsidian: Error inside Obsidian:\nError: something broke\n    at callback (eval:1:1)');
  });

  it('should throw with descriptive message when Obsidian returns non-JSON output', async () => {
    mockTransportEvaluate.mockResolvedValue('Error: something went wrong');
    await expect(evalInObsidian({
      callback(): string {
        return 'ok';
      }
    })).rejects.toThrow('evalInObsidian: Obsidian returned non-JSON output');
  });

  it.each(['', '(no output)'])('should throw EvalResultLostError rather than return undefined when the transport answers %j', async (answer) => {
    mockTransportEvaluate.mockResolvedValue(answer);
    const error = await evalInObsidian({
      callback(): number {
        return 1;
      }
    }).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(EvalResultLostError);
    expect((error as EvalResultLostError).diagnosis).toBeNull();
    expect((error as Error).message).toContain('cannot inspect the page');
  });

  it('should put the transport diagnosis of a lost result in the error', async () => {
    mockTransportEvaluate.mockResolvedValue('(no output)');
    const describeLostEvalResult = vi.fn<NonNullable<ObsidianTransport['describeLostEvalResult']>>().mockResolvedValue('The page was REPLACED.');
    const error = await evalInObsidian({
      callback(): number {
        return 1;
      },
      transport: { ...mockTransport, describeLostEvalResult }
    }).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(EvalResultLostError);
    expect((error as EvalResultLostError).diagnosis).toBe('The page was REPLACED.');
    expect((error as Error).message).toContain('The page was REPLACED.');
    expect(describeLostEvalResult).toHaveBeenCalledWith(expect.any(Number));
  });

  it('should rethrow transport errors', async () => {
    mockTransportEvaluate.mockRejectedValue(new Error('Something unexpected'));
    await expect(evalInObsidian({
      callback(): number {
        return 1;
      },
      shouldSkipPreflightChecks: true
    })).rejects.toThrow('Something unexpected');
  });
});

describe('pre-flight checks', () => {
  it('should throw when vaultPath does not exist on disk', async () => {
    mockExistsSync.mockReturnValue(false);
    await expect(evalInObsidian({
      callback(): number {
        return 1;
      },
      vaultPath: '/nonexistent/vault/path'
    })).rejects.toThrow('Vault path does not exist');
    mockExistsSync.mockReturnValue(true);
  });

  it('should call transport.preflightCheck when shouldSkipPreflightChecks is false', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 1 }));
    await evalInObsidian({
      callback(): number {
        return 1;
      }
    });
    expect(mockTransportPreflightCheck).toHaveBeenCalled();
  });

  it('should propagate transport preflightCheck errors', async () => {
    mockTransportPreflightCheck.mockRejectedValueOnce(new Error('Vault is not registered in Obsidian'));
    await expect(evalInObsidian({
      callback(): number {
        return 1;
      }
    })).rejects.toThrow('Vault is not registered in Obsidian');
  });

  it('should skip pre-flight checks when shouldSkipPreflightChecks is true', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ value: 42 }));
    const result = await evalInObsidian({
      callback(): number {
        return 42;
      },
      shouldSkipPreflightChecks: true
    });
    expect(result).toBe(42);
    expect(mockTransportPreflightCheck).not.toHaveBeenCalled();
  });
});

describe('ContextId', () => {
  it('should produce unique string representations', () => {
    const a = new ContextId();
    const b = new ContextId();
    expect(String(a)).not.toBe(String(b));
  });

  it('should serialize via toString and toJSON', () => {
    const context = new ContextId();
    expect(context.toString()).toBe(context.toJSON());
    expect(String(context)).toBe(context.toString());
  });

  it('should dispose context without vaultPath', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ type: 'undefined' }));
    const context = new ContextId();
    await context.dispose();
    expect(mockTransportEvaluate).toHaveBeenCalled();
    const expression = getLastExpression();
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- We don't eval, we just check the syntax.
    expect(() => new Function(expression)).not.toThrow();
  });

  it('should dispose context with vaultPath', async () => {
    // eslint-disable-next-line no-restricted-syntax -- Dynamic imports needed to bypass the node:fs mock.
    const { mkdtempSync, rmdirSync } = await import('node:fs');
    // eslint-disable-next-line no-restricted-syntax -- Dynamic imports needed to bypass the node:fs mock.
    const { tmpdir } = await import('node:os');
    // eslint-disable-next-line no-restricted-syntax -- Dynamic imports needed to bypass the node:fs mock.
    const { join } = await import('node:path');
    const directory = mkdtempSync(join(tmpdir(), 'test-ctx-dispose-'));
    try {
      mockTransportEvaluate.mockResolvedValue(JSON.stringify({ type: 'undefined' }));
      const context = new ContextId();
      await context.dispose(directory);
      expect(mockTransportEvaluate).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ cwd: directory })
      );
    } finally {
      rmdirSync(directory);
    }
  });

  it('should support await using', async () => {
    mockTransportEvaluate.mockResolvedValue(JSON.stringify({ type: 'undefined' }));
    {
      await using _context = new ContextId();
    }
    expect(mockTransportEvaluate).toHaveBeenCalled();
  });
});
