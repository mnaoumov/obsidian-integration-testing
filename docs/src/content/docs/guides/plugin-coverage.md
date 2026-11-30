---
title: Plugin coverage
description: Measure which lines of your plugin's source an integration run executed, from V8 coverage of the plugin's main.js mapped through its source map, and merge it with your unit coverage.
sidebar:
    order: 19
---

An integration run can report which parts of your plugin's source it executed. The harness collects V8's coverage of your plugin's `main.js` inside Obsidian, maps it through the plugin's source map back to your `.ts` files, and writes an Istanbul report: `coverage-final.json`, `lcov.info`, an HTML report and a text summary.

It is off by default. Turn it on in the transport options:

```ts
// vitest.config.ts, in the integration project
environmentOptions: {
  obsidianTransport: {
    shouldCollectPluginCoverage: true
  }
}
```

or for one run with `OBSIDIAN_TEST_PLUGIN_COVERAGE=1` (`0` turns it off and takes precedence over the option).

## What it needs

- **A source map.** Build `main.js` with an inline source map, or an external `main.js.map` beside it (esbuild's `sourcemap: 'inline'` or `'external'`). Without one the report fails and names the missing file.
- **The coverage libraries.** The report loads `acorn`, `ast-v8-to-istanbul`, `istanbul-lib-coverage`, `istanbul-lib-report` and `istanbul-reports` as optional peer dependencies. A project that measures its unit tests with `@vitest/coverage-v8` already has them all.
- **Desktop.** Collection runs on the desktop transport. An Android run logs that it collects nothing.

## Where it goes

Everything goes under `coverage/integration` in the project root, or under `pluginCoverageDirectory` when you set it. During the run each take is written to its `raw/` folder. The setup clears `raw/` when a run starts, and leaves everything else in the folder alone. At teardown the global setup writes the report from the build it installed (`dist/dev` or `dist/build`) and logs the totals.

Only your own sources are reported: files inside the project, and not under `node_modules`, a `test`, `tests`, `__tests__` or `__mocks__` folder, a `*.test.*` / `*.spec.*` file or a declaration file. A source no test reached is reported at zero, not left out.

## When the counts are taken

V8 keeps counting until a take reads the counts and resets them, so takes add up. A page reload discards every count not yet taken, so the harness takes:

- before the startup reload the owned instance makes so the enabled plugins load during startup (the counting starts before that reload, so your `onload` is counted);
- before every switch of the [mobile layout](/obsidian-integration-testing/guides/mobile-layout/), which reloads the window;
- at the end of every Vitest test file, in the per-worker `vitest-setup`;
- when a vault the worker registered is disposed, and at teardown.

A test that reloads the window itself has to take first:

```ts
import { takePluginCoverage } from 'obsidian-integration-testing';

await takePluginCoverage();
await evalInObsidian({ callback: ({ app }) => app.commands.executeCommandById('app:reload') });
```

`connectToCdp` connections have `connection.takePluginCoverage()` for the same purpose, and take on `dispose()`.

The counting runs over a CDP session of its own that stays open across reloads and reconnects. Closing a session that started precise coverage switches the renderer back to coarse counting, so the harness never closes it while the window lives, and every take reads the counts before it starts the counting again.

## Merging with your unit coverage

`mergeCoverageReports` merges Istanbul `coverage-final.json` files by source location, so a statement counted by your unit tests and the same statement counted by the integration run become one counter, even though the two runs numbered them differently:

```ts
import { mergeCoverageReports } from 'obsidian-integration-testing';

await mergeCoverageReports({
  inputFiles: ['coverage/unit/coverage-final.json', 'coverage/integration/coverage-final.json'],
  outputDirectory: 'coverage/combined'
});
```

Istanbul's own merge matches counters by index once the first location of a file matches, which loses counts, or adds them to the wrong counter, between two coverage tools.

## Jest and manual setups

Jest has no per-worker hook the harness can use, so take at the end of each test file yourself (`afterAll(() => takePluginCoverage())`), and write the report after the run:

```ts
import { generatePluginCoverageReport } from 'obsidian-integration-testing';

await generatePluginCoverageReport({ pluginDirectories: ['dist/build'] });
```

Without the plugin installed by the setup (`installPlugin: false`), the teardown leaves the takes in `raw/` and says so; call `generatePluginCoverageReport` with the folders of the plugins you want reported.

## Limits

- **A relaunch loses the counts since the last take.** When Obsidian relaunches itself (its Restart button, an installed update), the new process starts counting from zero when the harness reconnects to it.
- **A worker killed before its `afterAll`** loses the counts of its file since its last take.
- **A persistent profile** whose plugins load in the very first page load, before the harness can attach, does not count that first `onload`.

The collection and the report are a port of the E2E coverage of [obsidian-e2e-toolkit](https://github.com/22-2/obsidian-e2e-toolkit) (MIT).
