---
title: Writing tests
description: How `evalInObsidian` executes your callback, what may cross the process boundary, and how to keep state between calls.
sidebar:
    order: 1
---

`evalInObsidian` is the whole API surface of a test. Everything else — vaults, transports, version pinning — exists to put a real Obsidian on the other end of it.

## How a callback actually runs

Your callback does not run in your test process. It is serialized with `toString()`, shipped to Obsidian, and invoked there as an IIFE. Three consequences follow, and every one of them shows up as a confusing failure the first time it bites:

- **The callback must be self-contained.** A closure over a local variable in your test file is not serialized, so referencing one throws inside Obsidian. Pass values through `input` instead.
- **`import` / `require` are not available inside it.** Reach the Obsidian API through the injected `obsidianModule` and `app`; reach your own helpers through the [`lib` bag](/obsidian-integration-testing/guides/lib/).
- **Keep a value on the page in `fixtures`, never on a new `window` property.** It is the harness fixture record, emptied after every test; see [Test fixtures on the page](/obsidian-integration-testing/guides/fixtures/).
- **Arguments and the return value cross a JSON boundary.** Strings, numbers, booleans, arrays and plain objects survive; `TFile`, `Editor`, `Map`, `Set`, DOM nodes and class instances do not. Return something serializable — a path, a length, a `textContent` — and keep the live object in a [context](#keep-state-between-calls).

## Pass arguments

`input` is merged into the object the callback receives:

```ts
const result = await evalInObsidian({
  input: { pluginId: 'my-plugin' },
  callback: ({ app, pluginId }) => app.plugins.enabledPlugins.has(pluginId)
});
```

Functions in `input` are supported — they are serialized with `toString()` too, under the same self-contained constraint:

```ts
const result = await evalInObsidian({
  input: {
    transform(x: number): number {
      return x * 2;
    },
    value: 5
  },
  callback: ({ transform, value }) => transform(value)
});
// result === 10
```

## Keep state between calls

Obsidian objects live in the Obsidian process and cannot be returned. `ContextId` gives you a typed store that persists across calls, so one call can create a `TFile` and the next can use it:

```ts
import type { TFile } from 'obsidian';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ContextId, evalInObsidian } from 'obsidian-integration-testing';

interface Context {
  file: TFile;
}

const contextId = new ContextId<Context>();

beforeEach(async () => {
  await evalInObsidian({
    contextId,
    callback: async ({ app, context }) => {
      context.file = await app.vault.create('test.md', '# Hello');
    }
  });
});

afterEach(async () => {
  await evalInObsidian({
    contextId,
    callback: async ({ app, context: { file } }) => {
      await app.vault.delete(file);
    }
  });
  await contextId.dispose();
});

it('should read the file path', async () => {
  const path = await evalInObsidian({
    contextId,
    callback: ({ context: { file } }) => file.path
  });
  expect(path).toBe('test.md');
});
```

`ContextId` implements `AsyncDisposable`, so `await using` disposes it for you.

## Wait for something to happen

Anything asynchronous inside Obsidian — a view opening, a DOM node appearing, a setting taking effect — needs polling rather than a fixed sleep. The injected `waitUntil` is that poll; see [Simulating user input](/obsidian-integration-testing/guides/user-input/#wait-for-an-async-condition).

## Reach internal APIs

Because the callback runs inside a real Obsidian, undocumented internals like `app.plugins`, `app.commands` and `app.title` are all there. They are simply not declared in `obsidian.d.ts`, so TypeScript refuses to compile a reference. From best to worst:

1. **Install [`obsidian-typings`](https://www.npmjs.com/package/obsidian-typings)** (recommended). It declares the full internal API, and everything compiles with no extra work:

   ```ts
   const title = await evalInObsidian({
     callback: ({ app }) => app.title
   });
   ```

2. **Augment the module yourself**, declaring only what you use:

   ```ts
   declare module 'obsidian' {
     interface App {
       title: string;
     }
   }
   ```

3. **`as any` / `@ts-expect-error`** — works, but switches off the type checking that would have caught a genuine mistake in the same expression:

   ```ts
   const title = await evalInObsidian({
     // @ts-expect-error -- accessing internal API
     callback: ({ app }) => app.title
   });
   ```

## Wait longer than one eval may take

A single closure cannot run longer than the transport's per-eval cap, so an operation that takes minutes — a whole plugin or vault bootstrap — cannot simply be awaited inside one callback.

The cap is the same 30 s on both transports, and it is exported as `DEFAULT_EVAL_CAP_IN_MILLISECONDS` — **import it rather than writing `30000` into your test**, so a closure you sized against the cap follows it if it ever moves. Everything awaited inside one closure shares that one budget, including every `waitUntil` timeout and every settle `sleep`, so the declared waits have to *sum* to less than the cap rather than merely be individually shorter. An overrun comes back as `EvalCapExceededError`, which names the cap, the transport that enforced it, and the way out.

```ts
import { DEFAULT_EVAL_CAP_IN_MILLISECONDS } from 'obsidian-integration-testing';

// A budget that stays inside the cap without restating it.
const attemptTimeoutInMilliseconds = DEFAULT_EVAL_CAP_IN_MILLISECONDS / 4;
```

`pollInObsidian` moves the waiting to the Node side: an optional `start` closure kicks the work off once, then a short `poll` closure runs repeatedly — each its own well-under-30 s eval — until the Node-side `until` predicate accepts a poll result or the timeout (default `120000` ms, polled every `500` ms) elapses. It replaces the hand-rolled `evalInObsidian` + `sleep` loop, and `contextId` lets `start` stash non-serializable state for `poll` to read.

### A poll that outlives its test

The default timeout is longer than most test timeouts, so a poll that never succeeds usually meets the test's timeout first. The poll then ends with the test instead of running into the next one, and the failure names it:

```text
TestTimeoutError: Test timed out in 45000ms.
Caused by: Error: pollInObsidian was still polling when the test timed out: poll({ app }) { return app.workspace.layoutReady; }
 ❯ src/my-plugin.integration.test.ts:42:11
```

The name is the source of the `poll` closure. Pass `timeoutMessage` to say in words what the poll waits for.

- **Vitest:** needs `obsidian-integration-testing/vitest-setup` in the project's `setupFiles`. It covers a test and its `beforeEach` and `afterEach` hooks. Vitest gives `beforeAll` and `afterAll` hooks no signal of their timeout, nor can the harness tell concurrent tests apart, so pass `timeoutInMilliseconds` to a poll there if the timeout is shorter than two minutes. The same goes for a cleanup poll in `afterEach`: after a test that timed out, its signal is used up, so a poll in the hook runs until its own timeout.
- **Jest:** needs Jest 30, `obsidian-integration-testing/jest-setup` in `setupFilesAfterEnv`, and Jest's default runner. It covers tests and every hook, but not `test.concurrent`. The poll ends a little before the timeout (a tenth of it, one second at most), so the test fails with the poll's own error.
- **Another framework:** register a function that returns the `AbortSignal` of the running test with `setTestSignalResolver`.

## Related

- [The `lib` bag](/obsidian-integration-testing/guides/lib/) — inject your own helpers into callbacks.
- [`evalInObsidian` API reference](/obsidian-integration-testing/api/eval/eval-in-obsidian/evalInObsidian/)
- [`ContextId` API reference](/obsidian-integration-testing/api/transport/context-id/ContextId/)
