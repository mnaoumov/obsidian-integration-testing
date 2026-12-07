---
title: Test fixtures on the page
description: Keep a value on the Obsidian page for a later callback or for Node to read, in the harness fixture record the harness empties after every test, instead of a top-level window global.
sidebar:
    order: 22
---

A test often needs to leave a value on the page and read it back later: a probe plugin records what it saw in `onload`, a callback stores an interval id that a later callback stops, a sentinel tells one page load from the next. Keep such values in the **fixture record**, `window.__obsidianIntegrationTesting.fixtures`, never in a top-level property such as `window.__myProbe`.

- **No cleanup.** The harness empties the record after every test, so one test's fixture never reaches the next.
- **One name on `window`.** Every value lives under the harness's own namespace, so nothing a test adds can collide with Obsidian, a plugin, or another test.
- **Per page.** The record lives in the page, so a reload drops it.

## In a callback

Every `evalInObsidian` callback receives the record as `fixtures`:

```ts
import { evalInObsidian, getFixture } from 'obsidian-integration-testing';

await evalInObsidian({
  callback({ fixtures }): void {
    fixtures['intervalId'] = window.setInterval(() => { /* ... */ }, 20);
  }
});

// A later callback in the same test reads it back.
await evalInObsidian({
  callback({ fixtures }): void {
    window.clearInterval(fixtures['intervalId'] as number);
  }
});
```

## From Node

`getFixture` reads one key back. The value travels as JSON, so keep it serializable. A key the record does not have reads as `null`.

```ts
const probe = await getFixture({ key: 'myProbe' });
```

## From plugin code

Code that is not an `evalInObsidian` callback, such as a probe plugin a test installs, writes through the namespace. A plugin that loads at startup can run before the harness has bootstrapped its namespace, so create both levels when they are missing. The harness keeps a record it finds when it bootstraps.

```js
onload() {
  const namespace = window.__obsidianIntegrationTesting ?? (window.__obsidianIntegrationTesting = {});
  const fixtures = namespace.fixtures ?? (namespace.fixtures = {});
  fixtures.myProbe = { isLayoutReady: this.app.workspace.layoutReady };
}
```

## Typed keys

Every key is `unknown` until you type it. Augment `IntegrationTestingFixtures` and `fixtures` and `getFixture` pick the type up:

```ts
declare module 'obsidian-integration-testing' {
  interface IntegrationTestingFixtures {
    readonly myProbe?: { readonly isLayoutReady: boolean };
  }
}
```

## Who empties it

- **Vitest:** `obsidian-integration-testing/vitest-setup` in the project's `setupFiles` registers an `afterEach` that empties the record in every window the worker drives: the vaults it registered and the shared vault. The hook runs after your own `afterEach` hooks, so they can still read the record.
- **Jest:** Jest defines `afterEach` only after its framework is installed, so the emptying works when `obsidian-integration-testing/jest-setup` is listed in `setupFilesAfterEnv`. From `setupFiles` alone, call `clearFixtures()` in your own `afterEach`.
- **By hand:** `clearFixtures()` empties the record of one vault's window at any time.

A value set in `beforeAll` is gone after the first test. Keep state that several tests share in a `ContextId` instead (see [Writing tests](/obsidian-integration-testing/guides/writing-tests/)).
