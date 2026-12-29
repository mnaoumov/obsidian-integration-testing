import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { buildReleaseCliPipeExpression } from './cli-pipe.ts';

const WINDOWS_PIPE = String.raw`\\.\pipe\obsidian-cli-some.user`;

/**
 * A stand-in for a `net.Server` of the main process.
 */
interface ServerStub {
  readonly address: () => unknown;
  readonly close: ReturnType<typeof vi.fn>;
  readonly listening: boolean;
}

function createServer(address: unknown, isListening = true): ServerStub {
  return { address: () => address, close: vi.fn(), listening: isListening };
}

function createWindow(handles: unknown[]): object {
  return { electron: { remote: { process: { _getActiveHandles: () => handles } } } };
}

function evaluate(windowStub: object): unknown {
  // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- The expression is source text the page evaluates; evaluating it is the test.
  return new Function('window', `return ${buildReleaseCliPipeExpression()};`)(windowStub);
}

describe('buildReleaseCliPipeExpression', () => {
  it.each([
    WINDOWS_PIPE,
    '/run/user/1000/.obsidian-cli.sock',
    '/Users/someone/.obsidian-cli.sock'
  ])('should close the server listening on %s', (address) => {
    const server = createServer(address);
    expect(evaluate(createWindow([server]))).toBe('released');
    expect(server.close).toHaveBeenCalledOnce();
  });

  it('should leave a server that lost the pipe to another process alone', () => {
    const server = createServer(WINDOWS_PIPE, false);
    expect(evaluate(createWindow([server]))).toBe('not-held');
    expect(server.close).not.toHaveBeenCalled();
  });

  it.each([
    [{ address: '127.0.0.1', port: 1 }],
    [null],
    [String.raw`\\.\pipe\some-other-pipe`],
    [String.raw`\\.\pipe\my-obsidian-cli-tool`]
  ])('should leave a server listening on %j alone', (address) => {
    const server = createServer(address);
    expect(evaluate(createWindow([server]))).toBe('not-held');
    expect(server.close).not.toHaveBeenCalled();
  });

  it('should pass over handles that are not servers', () => {
    const server = createServer(WINDOWS_PIPE);
    expect(evaluate(createWindow([null, {}, { listening: true }, server]))).toBe('released');
  });

  it('should ask to be tried again while the page is still loading', () => {
    expect(evaluate({})).toBe('not-ready');
  });

  it('should say that a loaded page has no bridge to the main process', () => {
    expect(evaluate({ app: {}, electron: { remote: {} } })).toBe('no-bridge');
  });
});
