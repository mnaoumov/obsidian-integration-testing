---
title: Transport modes
description: The owned CDP instance, version pinning, window visibility, attaching to a running Obsidian, and running several platforms from one config.
sidebar:
    order: 5
---

The transport determines how the library talks to Obsidian. Configure it through your runner's transport options (see [Getting started](/obsidian-integration-testing/guides/getting-started/)).

| Type                      | Platform | Mechanism                                   |
| ------------------------- | -------- | ------------------------------------------- |
| `obsidian-cdp` (default)  | Desktop  | Obsidian `Chrome DevTools Protocol` (`CDP`) |
| `obsidian-android-appium` | Mobile   | Obsidian Android Appium WebView injection   |

This guide covers the desktop `CDP` transport; the mobile one has its own [Android testing](/obsidian-integration-testing/guides/android/) guide.

## The owned `CDP` instance

By default the library **launches and owns an isolated Obsidian instance** in a temporary `--user-data-dir` on a free `--remote-debugging-port`, and talks to it over `CDP`. The owned instance never touches your real Obsidian — config, vault registry, running window and auto-update are all left alone — and it runs in parallel with your everyday Obsidian.

Nothing needs configuring; the owned `CDP` instance is the default:

```ts
// vitest.config.ts
export default defineConfig({
  test: {
    fileParallelism: false,
    globalSetup: ['obsidian-integration-testing/vitest-global-setup-plugin']
  }
});
```

### The `CLI server error` line at boot is expected

An owned instance prints this once on startup whenever another Obsidian already serves the command line:

```text
[obsidian-instance:stderr] CLI server error: Error: listen EADDRINUSE: address already in use \\.\pipe\obsidian-cli-<username>
```

Obsidian serves its command-line interface on a named pipe (`\\.\pipe\obsidian-cli-<username>` on Windows, `$XDG_RUNTIME_DIR/.obsidian-cli.sock` elsewhere) whose name depends only on the user, not on the user-data dir. The owned instance always wins its own single-instance lock, so it always tries to serve that pipe — and whatever started first, normally your everyday Obsidian, already holds it.

Losing it costs the run nothing: Obsidian logs the failure and carries on, the harness never issues CLI commands, and every test talks `CDP`. Nothing needs configuring and the line is safe to ignore. It is **not** a symptom of two test runs colliding — a single run beside your everyday Obsidian prints it too.

When no other Obsidian is running, the owned instance does get the pipe. The harness closes it again as soon as the instance answers, so your own Obsidian can serve the CLI when you start it. Two limits remain:

- The instance holds the pipe for the first moments of its launch, usually about two seconds. An Obsidian you start in that time has no CLI until you restart it.
- On Linux and macOS, Obsidian replaces an existing CLI socket when it starts. An owned instance therefore takes the CLI from an Obsidian that is already running, and that Obsidian needs a restart to serve the CLI again.

## Pin an Obsidian version

To run against a specific Obsidian version, set `obsidianVersion` and/or `obsidianInstallerVersion`. Each accepts an explicit `'x.y.z'`, `'public-latest'`, or `'catalyst-latest'`. Downloaded asars and installer shells are cached under the system temp directory for reuse.

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    // The Obsidian app version (asar). At or above the installed shell version
    // it is applied as a fast asar swap; an older version transparently
    // downloads the matching installer.
    obsidianVersion: '1.8.10'
  }
}
```

- **`obsidianVersion`** pins the app code (asar). When omitted, the owned instance runs the same version your installed Obsidian currently runs.
- **`obsidianInstallerVersion`** pins the Electron shell (installer build), downloaded and extracted from the matching GitHub release. Windows installers require [7-Zip](https://www.7-zip.org/) on `PATH`. Public releases only — catalyst and beta builds have no public installer, so a catalyst version can only be pinned at the asar level.

A download that fails with HTTP 429 or 5xx, or whose connection breaks, is repeated up to three times, after 2, 6 and 18 seconds. Each repeat is a line in the log. Any other status, such as 404, is not repeated.

To run the whole suite across the supported range instead of one pinned version, see [Version matrix](/obsidian-integration-testing/guides/version-matrix/).

### Cache the downloads on CI

A fresh CI runner has an empty temp directory, so every job downloads Obsidian again. On a Linux GitHub Actions runner, keep the two cache folders between runs with [`actions/cache`](https://github.com/actions/cache). Resolve the channel to a version first, so that a new Obsidian release gets a cache of its own:

```yaml
- name: Resolve the Obsidian version
  id: obsidian
  run: |
    version=$(curl -fsSL --retry 5 https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/desktop-releases.json | jq -er .latestVersion)
    echo "version=$version" >> "$GITHUB_OUTPUT"

- name: Cache the Obsidian downloads
  uses: actions/cache@v6
  with:
    path: |
      /tmp/obsidian-integration-testing/asar-cache
      /tmp/obsidian-integration-testing/shell-cache
    key: obsidian-${{ runner.os }}-${{ runner.arch }}-${{ steps.obsidian.outputs.version }}

- name: Run the integration tests
  run: xvfb-run -a npm run test:integration
  env:
    OBSIDIAN_VERSION: ${{ steps.obsidian.outputs.version }}
```

Pin the installer to that version in your config. The runner has no Obsidian of its own, and without `obsidianInstallerVersion` the harness looks for an installed one and fails:

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    // Unset on your own machine, where the installed Obsidian is used.
    obsidianInstallerVersion: process.env.OBSIDIAN_VERSION,
    // An extracted Obsidian does not start in Chromium's sandbox on a Linux runner.
    shouldDisableSandbox: Boolean(process.env.CI)
  }
}
```

If you also pin `obsidianVersion`, to an older version or a catalyst build, add that version to the `key`. `actions/cache` never updates a cache whose key it found, so a version missing from the key can be downloaded again in every run.

When the cache was used, the log says `Using cached shell for <version>`, or `Using cached asar for <version>` for a pinned `obsidianVersion`.

### Dead-boot fast-fail

If you pin an app version that cannot run on the launched Electron shell — an `obsidianInstallerVersion` too old for the `obsidianVersion` — Obsidian loads a black screen: the renderer finishes loading but the app never bootstraps (empty `<body>`, no `window.app`). Rather than waiting out the full readiness timeout, the harness detects this terminal state and throws a **`RendererFailedToInitializeError`** as soon as it has held for a short grace window:

```ts
import { RendererFailedToInitializeError } from 'obsidian-integration-testing';

try {
  // ... register a vault against an incompatible version pair
} catch (error) {
  if (error instanceof RendererFailedToInitializeError) {
    // The installer/Electron version is too old for this Obsidian app version.
  }
}
```

- **`deadBootGraceInMilliseconds`** (default `10000`) — how long the renderer must sit in the dead state (document `complete`, empty `<body>`, no `window.app`) before fast-failing. The grace clock starts when the renderer first reports `readyState: 'complete'`, so a slow-but-valid boot is never misjudged. Set `0` to disable the fast-fail and restore the plain wait-out-the-readiness-timeout behavior. Owned mode only; ignored when attaching.

## Vaults whose config folder is not `.obsidian`

Obsidian lets a vault keep its settings in a folder other than `.obsidian` — *Settings → About → Override config folder*. Point the harness at such a vault and, by default, it opens against `.obsidian` instead. If the vault has a stale `.obsidian` sitting beside the real folder, that is not an error you will see: the vault opens, the layout is ready, and the run reports success against the wrong settings and none of the plugins you meant to test. Set `configDirectory` to name the real folder:

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    configDirectory: '.obsidian-desktop'
  }
}
```

- **`configDirectory`** (default `undefined`, i.e. Obsidian's own `.obsidian`) — the vault's config folder. It must start with a dot, must not be the bare dot, and must not contain a path separator; anything else throws before Obsidian is launched. Owned mode only; ignored when attaching, where your own Obsidian opens the vault under its own config.

Obsidian stores this override in `localStorage`, not in any file, and reads it once — in the vault's own renderer, while the vault is being set up. So the harness cannot write it into the vault's window: by then the read has already happened. Setting `configDirectory` therefore changes how the owned instance boots. It comes up on Obsidian's starter screen, the override is written in *that* renderer, and only then is the vault opened. That costs roughly one extra second and is why the option is opt-in rather than always on.

Because `localStorage` is scoped to a user-data directory and an owned instance gets a fresh temporary one, nothing is inherited from your own Obsidian — a vault you have configured this way in your day-to-day Obsidian still needs the option here.

:::caution
When Obsidian rejects an override it substitutes `.obsidian` **silently**. The harness guards against that by reading the live `app.vault.configDir` back after the vault opens and throwing `ConfigDirectoryFallbackError` on any mismatch. There is deliberately no option to downgrade that to a warning: a vault opened against the wrong config folder is silently the wrong vault.
:::

## Window visibility

By default the owned Obsidian window is shown. Integration setup explicitly hides its owned window so test runs do not steal focus:

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    isObsidianAppVisible: false // hide the window for this run
  }
}
```

- **`isObsidianAppVisible`** (default `true`) — when `false`, the harness launches the owned instance with keep-alive Chromium flags and moves its window **off-screen** once Electron's remote bridge is up. Off-screen (not minimized) keeps the renderer fully live, so `setTimeout`, `requestAnimationFrame`, `:hover` and trusted keyboard/pointer input behave exactly as they would for a visible window — tests are unaffected. Set it explicitly to `false` in any automated run that should not show a window. Ignored when attaching: the harness never moves your own running Obsidian.

:::note
Windows opened later in the same instance, such as a second vault or a popout, are hidden before they are shown. One that is maximized gets the size of a maximized window but stays off-screen. Popouts that a saved layout reopens while Obsidian starts are hidden too, but may flash like the first window.

There is a brief (~1–2 s) flash while the first window appears and is then moved off-screen. Obsidian's own process shows and focuses the window at launch, which the harness cannot prevent from outside. The persistent focus theft is eliminated, not the initial flash.
:::

### Testing the real window state

On Windows a hidden window gives the OS focus back to you, and the harness makes its page behave as focused and visible instead: `document.hasFocus()` stays `true` and `document.hidden` stays `false`, even after a test calls `BrowserWindow.hide()`. A test about a hidden or unfocused window turns that off for one callback with `withoutFocusEmulation`:

```ts
import { evalInObsidian, withoutFocusEmulation } from 'obsidian-integration-testing';

const isHidden = await withoutFocusEmulation({
  callback: async () =>
    evalInObsidian({
      async callback({ lib }) {
        const browserWindow = window.electron.remote.getCurrentWindow();
        browserWindow.hide();
        try {
          await lib.waitUntil({ message: 'the window reports itself hidden', predicate: () => document.hidden });
          return document.hidden;
        } finally {
          browserWindow.showInactive();
        }
      }
    })
});
```

The page is back to focused when the callback returns or throws. Inside it the window has no OS focus, so do not rely on `document.hasFocus()` being `true`. Where the harness emulates nothing (a visible window, macOS, Linux, Android, an Obsidian you attached to), it only runs the callback. Test files that share one Obsidian must not run in parallel with it, because another worker keeps the page visible.

## Attach to a running Obsidian

To attach to an already-running Obsidian instead of owning one, launch Obsidian with `--remote-debugging-port=<port>` and set `port` to that same port. The version-pinning options do not apply in attach mode.

```powershell
# Windows (PowerShell) — uses Obsidian from PATH (e.g. scoop), falling back to the installer location
$obsidian = (Get-Command Obsidian.exe -ErrorAction SilentlyContinue).Source
if (-not $obsidian) { $obsidian = "$env:LOCALAPPDATA\Programs\Obsidian\Obsidian.exe" }
Start-Process $obsidian -ArgumentList '--remote-debugging-port=8315'
```

```ts
environmentOptions: {
  obsidianTransport: {
    type: 'obsidian-cdp',
    port: 8315, // must match the --remote-debugging-port Obsidian was launched with

    // default values can be omitted
    host: 'localhost',
    commandTimeoutInMilliseconds: 30000
  }
}
```

## Run several platforms from one config

Vitest projects let the same tests run on both transports:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'integration-tests:desktop-cdp',
          fileParallelism: false,
          globalSetup: ['obsidian-integration-testing/vitest-global-setup-plugin'],
          include: ['src/**/*.integration.test.ts'],
          exclude: ['src/**/*.android.integration.test.ts'],
          // default transport, can be omitted
          environmentOptions: {
            obsidianTransport: { type: 'obsidian-cdp' }
          }
        }
      },
      {
        test: {
          name: 'integration-tests:android-appium',
          fileParallelism: false,
          globalSetup: ['obsidian-integration-testing/vitest-global-setup-plugin'],
          include: ['src/**/*.android.integration.test.ts'],
          environmentOptions: {
            obsidianTransport: {
              type: 'obsidian-android-appium',
              appiumUrl: 'http://localhost:4723',
              avdName: 'obsidian_test'
            }
          }
        }
      }
    ]
  }
});
```

```bash
# All tests
npx vitest run

# Desktop CDP only
npx vitest run --project integration-tests:desktop-cdp

# Android only (requires Appium + emulator running)
npx vitest run --project integration-tests:android-appium

# All platforms
npx vitest run --project integration-tests:*
```

## Related

- [`ObsidianCdpTransportOptions` API reference](/obsidian-integration-testing/api/transport/transport-options/ObsidianCdpTransportOptions/)
- [`RendererFailedToInitializeError` API reference](/obsidian-integration-testing/api/desktop/compatibility/renderer-failed-to-initialize-error/RendererFailedToInitializeError/)
- [Ad-hoc debugging](/obsidian-integration-testing/guides/debugging/) — the same knobs outside a test run.
