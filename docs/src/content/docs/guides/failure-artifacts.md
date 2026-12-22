---
title: Failure artifacts
description: A failed integration test leaves a screenshot of the Obsidian window it failed against, a dump of its state (DOM, console, errors, notices, active note, editor, tabs, layout, plugin data), and optionally the last frames of a screencast of the test.
sidebar:
    order: 15
---

When a test fails, the harness writes a PNG of the Obsidian window it was driving to `dist/integration-test-failures/`, named after the test file and the test:

```text
dist/integration-test-failures/my-modal.integration.test--my-modal--closes-on-Escape.png
```

Beside it goes a `<name>-state/` folder with what the window held when the test failed (see [The state dump](#the-state-dump)). The log names both: `[failure-artifacts] "closes on Escape" failed: wrote screenshot ... and 11 state file(s) in ...`. A passing test costs one short evaluation, which resets the recorder behind the console, error and notice files.

## Vitest

Nothing to set up: the per-worker `obsidian-integration-testing/vitest-setup`, which an integration project already lists in `setupFiles`, registers the hook for every test.

- The window is the vault the worker registered last and has not disposed, else the shared vault the global setup opened.
- The screenshot uses a transport the worker already has. A test that failed before it ever reached Obsidian gets no screenshot, because making a transport just for the picture would launch Obsidian, or boot an emulator on Android.
- Every step is bounded (20 s) and best-effort. A test that failed because the instance died still reports its own error; the log says what could not be written.

## The state dump

A screenshot shows what the window looked like, not why. The `<name>-state/` folder holds:

| File | What it holds |
| --- | --- |
| `dom.txt` | The whole `<body>`, one tag per line: input and textarea values copied in (never a password field's), scripts and styles dropped, SVG contents emptied. |
| `console-messages.json` | Every `console.debug` / `log` / `info` / `warn` / `error` call made while the test ran: level, time, the arguments joined as text, and each argument copied through JSON. |
| `runtime-errors.json` | Every `error` and `unhandledrejection` event while the test ran: message, stack, time. |
| `notices.json` | `raised`: every notice that appeared while the test ran, hidden ones included; `visible`: the ones on screen at the failure. |
| `active-file.json` | The active file's vault path, or `null`. |
| `active-note.md`, `active-note-frontmatter.json` | The active Markdown note's text and its frontmatter as the metadata cache parsed it. Only when a Markdown note is active. |
| `editor.json` | The active editor's file, text and selections, or `null`. |
| `tabs.json` | Every leaf: id, title, view state, which split it is in, and which one was used last. |
| `workspace.json` | The layout, as `Workspace.getLayout()` returns it. |
| `<plugin-id>-data.json` | The plugin under test's `data.json`, byte for byte. The plugin is read from the `manifest.json` at the project root; a project with none (a library) gets no such file. |

The console, error and notice files come from a recorder the hook installs, or empties, at the start of every test, so they hold only what that test did. At most 100 entries of each kind are kept, the oldest dropped first. A page reload during the test discards the recorder, and those files then say so.

The recorder wraps the page's `console` methods. A plugin's own `console` patch keeps working under it, and the patched function's properties stay readable, but `console.error === yourWrapper` is `false` while the recorder is installed. A suite that checks that identity, or that the plugin removes its patch on unload, sets `shouldCaptureFailureState: false`.

A part that cannot be read is written as `<file>.error.txt` with the reason, and the rest is still written. The whole read is one evaluation, so it works on Android as well as desktop.
## A screencast of the test

For a failure that a still picture does not explain, keep the last frames of a screencast too. Set the number of frames to keep, in the transport options:

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    failureScreencastFrameCount: 60
  }
}
```

or for one run, without editing a tracked file:

```sh
OBSIDIAN_TEST_FAILURE_SCREENCAST_FRAMES=60 npm run test:integration
```

Each test then runs under a CDP `Page.startScreencast`, and the renderer sends a JPEG of the window at every repaint. Only the most recent frames are kept, and they are written only when the test fails, to `<name>-frames/` as `frame-0001.jpg`, `frame-0002.jpg` and so on, with a `frames.json` giving each frame's paint time and how many frames the renderer sent in all. A window that does not repaint sends no frames, so a short test may have none.

It is off by default because the renderer encodes a frame for every repaint of every test, passing or not. Desktop only: on Android it is skipped with a log line.

## Options

| Option | Environment variable | Default |
| --- | --- | --- |
| `shouldCaptureFailureScreenshot` | `OBSIDIAN_TEST_FAILURE_SCREENSHOT=0` turns it off | `true` |
| `shouldCaptureFailureState` | `OBSIDIAN_TEST_FAILURE_STATE=0` turns it off | `true` |
| `failureScreencastFrameCount` (0 to 600) | `OBSIDIAN_TEST_FAILURE_SCREENCAST_FRAMES` | `0` |
| `failureArtifactsDirectory` | | `dist/integration-test-failures` |

The environment variable wins over the option. Add the directory to `.gitignore` if `dist/` is not already ignored.

## Jest and hand-wired suites

Jest has no per-test failure hook a setup file can register, so call the same functions from your own failure handler:

```ts
import {
  buildFailureArtifactBaseName,
  writeFailureArtifacts
} from 'obsidian-integration-testing';

const result = await writeFailureArtifacts({
  baseName: buildFailureArtifactBaseName({ filePath: __filename, fullTestName: 'my test', retryCount: 0 }),
  outputDirectory: 'dist/integration-test-failures',
  screencast: null,
  shouldCaptureScreenshot: true,
  transport,
  vaultPath
});
```

`writeFailureArtifacts` writes the state dump too (`shouldCaptureState`, default `true`; `pluginId` names the plugin whose `data.json` to copy, read from `manifest.json` when left out). Call `startFailureStateRecorder({ transport, vaultPath })` at the start of each test, or its console, error and notice files are `.error.txt` files saying the recorder was not installed. `startFailureScreencast` starts a recording to pass as `screencast`; stop it with `recording.stop()` when the test ends.

The idea of keeping a picture only for a failed test comes from [obsidian-plugin-dev-kit](https://github.com/Dimagious/obsidian-plugin-dev-kit) (MIT), which keeps a Playwright trace and video. The screenshot and screencast are a re-implementation over CDP, not a port. The state dump is ported from the failure artifacts of [obsidian-e2e](https://github.com/chhoumann/obsidian-e2e) (MIT): its file set, its DOM snapshot rules and its recorder, read here through `evalInObsidian` so it works on Android too.
