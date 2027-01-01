# Project: obsidian-integration-testing

A library that provides helpers for integration testing Obsidian plugins against an Obsidian instance. On desktop it launches and owns an isolated Obsidian instance by default (it can also attach to a running one); on Android it drives Obsidian Mobile via Appium.

## Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-integration-testing/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-integration-testing/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the version you used and your operating system.

## How to use this file

Every session loads this file whole, so it holds only what every edit needs, and the title of each rule. The text of rule `L<n>` is `docs/agents/L<n>.md`.

1. **Before you change, run or diagnose something a title or the line under it names, read that rule's file.** For a module, an option or an error message, find its rules with `grep -rl '<name>' docs/agents`.
2. **A bare `L<n>` in a rule, a code comment or a commit means that rule.** Numbers are never reused.
3. **New text goes into the rule's file, never here.** A new rule takes the next free number: a file that opens with `# L<n>. <title>`, and here the line `## L<n>. <title>` with one line that names the work it is for. Keep this file under 40000 characters.

## What every edit needs

1. **Checks before a commit:** `npm run format:check`, `spellcheck`, `lint:md`, `build`, `lint` and `test:coverage`, the steps CI runs. `test:coverage` needs 100% in every file, on Linux too. `npm run test:integration` launches its own hidden Obsidian; the Android project is separate (L3).
2. **Decisions are pure and unit-tested; only the glue that drives a live Obsidian, a device or a process is `v8 ignore`d.** Keep the two in separate modules, because `lint:fix` reorders declarations and can move a pure function into an ignored block (L54).
3. **`src/index.ts` is edited by hand.** A new public name goes there in the same change (L2). A setup option goes into the core and both the Vitest and the Jest adapter (L6).
4. **A closure passed to `evalInObsidian` is serialized.** It imports nothing, reaches no module scope and must end within the 30 s cap (L29). Code of the page bootstrap stays ES2020 (L26).
5. **A helper in `namespace-bootstrap.ts` may have a hand-kept mirror in another package:** check the table in L17 before you change it.
6. **"No value" is `null` in a return** (L89). Page state goes under `window.__obsidianIntegrationTesting`, never in a new global (L104, L105).
7. **Scripts and what they import run under plain Node type stripping:** no enum, parameter property or namespace (L109, and L56 for the emulator reaper).
8. **The guides in `docs/src/content/docs/guides/` are for consumers.** Update the one that covers a public behavior you change.

## Where the code lives

**`src/` is grouped by subject, each file's tests beside it.** The root holds only the barrel (`index.ts`), the generic helpers every folder uses (`log`, `noop`, `fetch-with-retry` (**L113**), `error-to-string`, `type-guards`, `strict-proxy`, `normalize-optional-properties`, `library`) and the barrel's guard test. `jest/` and `vitest/` stay at the root because their built paths are the package's `exports`; moving them is a breaking change.

| Folder | What lives there |
| --- | --- |
| `android/` | The device side of the Appium transport: readiness gates, device settings, the write-loss guard, the WebView CDP input channel. Inner folders: `adb/`, `appium/` (the Appium transport and its server), `avd/` (which device is which AVD), `emulator/` (launch, liveness, marker, reaper, teardown) and `soft-keyboard/` |
| `capture/` | Screenshots, page and device, and everything that makes a frame reproducible (caret, vault name, focus, theme, status bar, caption band) |
| `desktop/` | The CDP transport, `connectToCdp`, the CLI, the config-folder override, the mobile-layout mode (**L96**). Inner folders: `owned-instance/` (launch, exit marker, liveness socket, vault seed), `compatibility/` (installer↔app verdicts, dead boot, silent asar fallback) and `versions/` (the `metadata.json` reader, version resolution and switching, installers, the version matrix) |
| `eval/` | `evalInObsidian`, its cap, `pollInObsidian`, and the closure serialization |
| `matchers/` | The vault matchers (**L98**): the framework-neutral `obsidianVaultMatchers` and the state reads behind them |
| `layout/` | `assertLayout` / `findLayoutProblems`: overflow, touch-target and focus-ring checks of a part of the window (**L93**) |
| `namespace/` | The in-Obsidian namespace bootstrap that seeds the `lib` bag, the `lib` registry, `openObsidianSettingsTab` |
| `plugin/` | Installing and enabling the plugin under test, the stale-build guard |
| `plugin-coverage/` | V8 coverage of the plugin under test mapped through its source map (**L99**): settings, the raw take format, the location-keyed Istanbul merge, the report |
| `process/` | Host processes: `exec`, kill, capture, liveness, port owners, host query verdicts |
| `setup/` | The framework-agnostic core setup, the cross-process setup lock, the leftover sweep |
| `transport/` | The transport interface, factory, options, and the context resolvers |
| `vault/` | `TemporaryVault`, vault config defaults and registry, `app.json` config helpers. Inner folder: `demo-vault/` |

`scripts/` keeps the scripts every plugin repo shares (`build*`, `test*`, `lint*`, `docs*`, the config files) flat, in the same shape as its siblings; this repo's own test global setups live in `scripts/test-setups/` and the `metadata.json` refreshers in `scripts/metadata/`.

Framework-agnostic core logic lives in `src/setup/global-setup-core.ts`. Framework adapters (`src/vitest/`, `src/jest/`) are thin wrappers that delegate to the core and bridge context to test workers using framework-native mechanisms (vitest `inject`/`provide`, jest `globalThis`).

## L1. Architecture

Adding or renaming an entry point or an adapter, or looking for the module that owns something. The folder map is above.

## L2. Build

Changing the build, the barrel `src/index.ts` or the public API.

## L3. Testing

Adding a test project, changing a Vitest config, a timeout or coverage, or a CI workflow; running integration tests.

## L4. Peer dependencies

Changing `peerDependencies`, the supported Vitest and Jest versions, or a report of `import-x/no-extraneous-dependencies`.

## L5. Transport configuration

Adding or changing a transport option: attach or own, version pins, the config folder override.

## L6. Framework parity (Vitest / Jest / Manual)

Adding any setup capability or adapter option.

## L7. Cross-process run serialization

Changing the setup lock, or a run that waits for another run.

## L8. Trusted keyboard input (`typeIntoEditor`)

Changing `typeIntoEditor`, or a test that types into an editor.

## L9. Test workers must register the context resolvers (`vitest-setup` / `jest-setup`)

Context resolvers, options that must reach a worker, `Failed to parse URL from /json`, a failed global setup.

## L10. `connectToCdp` — standalone CDP debugging helper

Changing `connectToCdp` or the CLI, startup timeouts, `vaultReadyTimeoutInMilliseconds`.

## L11. Trusted pointer input (`moveMouse` / `clickMouse` / `hoverElement` / `unhoverElement` / `clickElement`)

Changing a pointer helper, or a test that hovers, clicks, drags or opens a menu.

## L12. Reusable async wait (`waitUntil`)

Changing `waitUntil`.

## L13. Android boot: suppress crash/ANR dialogs (`hide_error_dialogs`)

Android crash or ANR dialogs over the app.

## L14. Trusted key press (`pressKey`)

Changing `pressKey`, or an Enter that inserts two line breaks on Android.

## L15. Process visibility — integration tests hidden; off-screen, never minimize

Window visibility, launch flags, a window that steals focus, popouts of a hidden instance.

## L16. Extensible, type-safe `lib` injection (register a whole library into every closure)

Adding a `lib` helper, or registering a provider library.

## L17. Helpers Duplicated in `@mnaoumov/obsidian-lib` and `@mnaoumov/typescript-lib` — Keep In Sync By Hand

Changing a helper in `namespace-bootstrap.ts` or `errorToString`: some have a mirror to change too.

## L18. Dead-boot fast-fail (`RendererFailedToInitializeError`)

A black screen at boot, `deadBootGraceInMilliseconds`.

## L19. Android integration performance — cold-cost breakdown & optimization levers (reference)

Android boot budgets, emulator cores, what a cold run costs.

## L20. `metadata.json` — per-version installer-floor table (`minRunnableInstallerVersion`)

Anything about `metadata.json`: its fields, sources, refresh scripts and workflows.

## L21. Proactive installer↔app compatibility (`IncompatibleInstallerVersionError` + verdict-as-data)

The installer and app compatibility check before launch.

## L22. Auto-install Appium dependencies before auto-starting the server

Installing Appium or its driver automatically.

## L23. Tier-2 runtime Electron nag (`resolveElectronCompatibility` + verdict-as-data)

The Electron version warning after boot.

## L24. Compatibility-warning knobs (`shouldWarnOnCompatibilityIssues` / `shouldThrowOnIncompatibleInstaller`)

The options that silence or tune compatibility checks.

## L25. Post-boot silent-asar-fallback verify (`SilentAsarFallbackError` + verdict-as-data)

A boot that runs another app version than the pinned one.

## L26. Full usability of old Obsidian versions down to 0.6.4 (auto-open + readiness + closures)

Code that runs at boot or in the page on old Obsidian versions; `getObsidianModule`; vault auto-open.

## L27. Fail-fast + observable Android auto-provisioning (Appium server / emulator / AVD)

Appium server or emulator startup that hangs or dies, a missing AVD.

## L28. Multi-window CDP routing — match a target by its base path, never by count

Which window an eval goes to when several vaults or popouts are open.

## L29. Node-side kick-off + poll (`pollInObsidian`)

The per-eval cap, `EvalCapExceededError`, `CollectedPromiseError`, `pollInObsidian`, the signal of the running test (`setTestSignalResolver`).

## L30. Security overrides (`brace-expansion` GHSA-mh99-v99m-4gvg) — RETIRED 2026-09-15

History only: why the `brace-expansion` overrides are gone.

## L31. Leftover cleanup — sweep at both ends; device unconditional, host age-gated

Leftover vaults and profiles, and the sweeps that remove them.

## L32. Version matrix — both supported ends by default, de-duped on the **resolved** version

`runObsidianVersionMatrix`, running a suite on public and catalyst.

## L33. Owned instances die with the harness — a socket, not a parent/child link

The parent-liveness watchdog; an instance that outlives its run, or closes by itself.

## L34. Lint — `eslint-plugin-unicorn`, ported from the shared `@mnaoumov/typescript-dev-toolkit` config

Changing `scripts/eslint-config.ts`, a major of `eslint-plugin-unicorn`, a lint disable, a script helper copied from a package.

## L35. Documentation site (`docs/`) — Astro + Starlight, built by `@mnaoumov/typescript-dev-toolkit/docs-site`

Changing the documentation site, its generator config or its link check.

## L36. Security overrides (`extract-zip` GHSA-jmr9-qjv8-65gv)

The `@puppeteer/browsers` override.

## L37. Release — npm publishes from CI through a Trusted Publisher, not from a token

Cutting a release, changing `scripts/version.ts` or `publish-npm.yml`, a release that failed half way.

## L38. Settings modal — the popout is the cause; the pre-attach is only a floor (`openSettingsTab`)

The settings modal in a test or a screenshot, `openSettingsTab`.

## L39. Trusted input on mobile — a CDP channel to the WebView, not Appium actions

Trusted input on Android: taps, long presses, keys, the WebView CDP channel.

## L40. Adopting an Appium server is not the same as trusting it (marker + wedged-server recovery)

An Appium server left by an earlier run, `Could not find a connected Android device`.

## L41. Headless demo-vault bootstrap — the injected plugins install themselves

Demo vault plugins that are missing or outdated, `bootstrap-demo-vault`.

## L42. `webdriverio` is Appium-only — it must stay behind a deferred import

Importing `webdriverio`, or a Jest suite that dies at import.

## L43. Android startup is two budgets, and a reused device gets the same settle gate as a started one

Android app-start and layout budgets, a startup timeout message.

## L44. Security overrides (`fflate` GHSA-px8p-9vwx-vf98) — RETIRED 2026-12-04

History only: why the `fflate` override is gone.

## L45. An idle device is not a connected one — gate the session on a validated network too

Waiting for the guest network, a suite that sees empty results on Android.

## L46. A teardown is verified, not announced — and the emulator's real process is not the one we spawned

Stopping Appium or the emulator, host process and port queries.

## L47. A probe that did not answer is not an answer — and the snapshot is owned or not loaded

Adopting a running emulator, snapshot flags.

## L48. Headless vault defaults — four `app.json` keys the harness writes, and where the write has to land

A default in the vault `app.json`, any write before a vault opens, `withAppConfig`.

## L49. A wedged emulator is not an absent device — the console is what tells them apart

An emulator that stops answering after boot, `probe:emulator-wedge`, a socket filter on the host.

## L50. A death nobody watched for — the owned instance's exit, its stdio, and the marker that carries them

An owned instance that exits, `OwnedInstanceExitedError`, the quit trail.

## L51. Two flags mean "the harness owns this", and only one guard read both — teardown is by registration, not by mode

Unregistering a vault or closing its window, attaching to a running Obsidian.

## L52. A `TemporaryVault` deletes only a directory it created — ownership is per-instance, not per-path

`TemporaryVault.dispose()` and who deletes the folder.

## L53. `populate` writes to the HOST — `register` is what carries the vault to the device

`populate`, `register` and `syncToDevice` order.

## L54. Photographing the keyboard means photographing the DEVICE, and asking for the IME with a real touch

Device screenshots, `raiseSoftKeyboard`, the keyboard in a frame.

## L55. Security overrides (`js-yaml` GHSA-2883-xcg3-v3hh, `smol-toml` GHSA-7w5x-hrqm-74c2)

The `js-yaml` override, or writing a `check` in `pinned-versions.json`.

## L56. An emulator the harness started stays the harness's until a stop is verified — and `netsimd`'s log is capped

The emulator marker and reaper, an emulator left running, `netsimd` logs. The import graph of the reaper has limits.

## L57. Obsidian re-collapses the mobile drawer right after `expand()`, and `expand()` is not idempotent mid-slide

A test that opens the mobile drawer.

## L58. One `message` listener per CDP socket, not one per command — concurrency is not a leak

CDP command dispatch and socket listeners.

## L59. The isolation covers the user-data dir and the CDP port, not Obsidian's CLI pipe — and that `EADDRINUSE` is a constant, not a contention signal

`EADDRINUSE` on the `obsidian-cli` pipe, an owned instance that takes the CLI from the developer's Obsidian, `cli-pipe.ts`.

## L60. The ESLint config is a hand copy of `@mnaoumov/typescript-dev-toolkit`'s shared config, and every deliberate difference is recorded in `eslint-config-divergences.json`

The ESLint config against the shared one, `eslint-config-divergences.json`.

## L61. A stale `dist/` fails the run before the transport exists — and the escape hatch warns rather than silences

A run refused for a stale `dist/`.

## L62. A documented limitation is not a detectable one — the caption band measures the text it is about to clip

`labelScreenshot`, a caption that does not fit.

## L63. A capture that is not reproducible rewrites its own screenshots — the vault's own NAME was the channel

The vault name in a desktop screenshot.

## L64. A restore puts back only what it installed — the plugin under test loads INSIDE the `try`

Patching an Obsidian or console method and restoring it, `enable-plugin.ts`.

## L65. A device frame is reproducible only once the status bar is PAINTED OUT, and pinning it is not enough

The status bar in a device frame, a selection handle in a frame.

## L66. Ask the guest, not the console — an identity probe must travel the channel the run already depends on

Reading which AVD a device serves.

## L67. The device a launch produced is the one that says it is the launched AVD, not the first new one

Choosing the device a launch produced, a phone on the cable.

## L68. A focused field's caret is hidden for each capture, not blurred — and put back afterwards

The caret in a screenshot, `hideCaret`.

## L69. Sized desktop captures re-rasterize every time, so the owned instance rasterizes on the CPU

Desktop screenshots that differ by one color level, raster flags.

## L70. A capture's theme is applied with a save, not with `changeTheme` — and a frame in the wrong theme is refused

The theme of a screenshot, `applyObsidianTheme`.

## L71. A capture draws the window focused, whether or not the OS gave it focus

The title bar focus state in a screenshot.

## L72. Trusted input goes to a window's OWN web contents — a popout is not the main window

Trusted input into a popout window.

## L73. The adb server is started before the first quick listing, because a listing that starts it outlasts its budget

`adb devices` that fails or times out.

## L74. A write the emulator lands empty is written again, by the transport

Files that arrive empty on Android.

## L75. Security sweep of 2026-10-18 — 31 advisories down to the one with no patched release

Security sweep: which overrides it added and why.

## L76. Security sweep of 2026-10-21 — `markdown-it` and `vite`, cleared without a new override

Security sweep: `markdown-it`, `vite`, `smol-toml`.

## L77. Under a loaded host the Android leg's cost was a teardown that provisioned, and npx — not the boot budget

Slow Appium probes, an `afterAll` that provisions, a loaded host.

## L78. The mobile vault picker has no app — recovery precedes the app-start milestone

Obsidian Mobile left on its vault picker.

## L79. Emulator DNS follows the host network

`emulatorDnsServers`.

## L80. Security sweep of 2026-10-28 — `zod`, `fast-uri` and `vitest`, cleared without a new override

Security sweep: `zod`, `fast-uri`, `vitest`, `deepmerge`.

## L81. A dead session fails the startup poll at once; a closed ChromeDriver window is re-attached, not re-selected

`no such window`, a terminated session, WebView window recovery.

## L82. The vault push rewrites tar checksums for toybox, and pings the session while it runs

Pushing a vault to the device, `tar: bad header`.

## L83. An auto-started Appium server gets two budgets: launch, then driver load

An Appium server that is not ready in time.

## L84. An owned desktop instance is killed by its CDP port as well as its PID, and dispose checks the port was released

Killing an owned desktop instance, a relaunched Obsidian, port owners on POSIX.

## L85. Plugin lifecycle patterns: enabled late, `data.json` states, unload leaks, a large vault

`pluginEnableTiming`, `reloadPlugin`, `detectPluginUnloadLeak`, `generateLargeVault`, a plugin not loaded at startup.

## L86. A framework that was serving is not one that still is — gate the session on `system_server` too

`system_server` restarts, `Can't find service`.

## L87. A persistent user-data profile is merged into, locked, and kept — for Sync and Publish

`persistentUserDataDirectory`, Sync and Publish suites.

## L88. IME composition goes through the window's own debugger on desktop, and through the WebView channel on Android

IME composition helpers.

## L89. "No value" is `null` in a return, `undefined` only for an optional member

A function that can return no value.

## L90. A lost eval result is an error, not `undefined` — and Android says what happened to the page

`EvalResultLostError`.

## L91. SystemUI applying its theme relaunches Obsidian's activity, so a vault opens only once the theme is applied

An activity relaunch after SystemUI applies its theme, the theme gate.

## L92. The in-memory clipboard shadows the clipboard methods, and keeps whatever own methods were there

`useInMemoryClipboard`, copy and paste in a test.

## L93. Layout checks: overflow, touch targets and focus rings under one root (`assertLayout`)

`assertLayout`.

## L94. Waiting for a settled page (`waitForSettledPage`)

`waitForSettledPage`.

## L95. Failure artifacts: a screenshot of a failed test, and an opt-in screencast buffer

Failure screenshots, the state dump, the screencast buffer, the console recorder.

## L96. Mobile layout on desktop: a phone viewport plus `app.emulateMobile`, and input keeps the Electron route

`enableMobileLayout`.

## L97. Capture quality: a density, presets, frozen animations and clock, a clean UI, forbidden selectors

Screenshot size and density, presets, `freezeAnimations`, `freezeObsidianTime`, `cleanObsidianUi`.

## L98. Vault matchers: one framework-neutral object, two opt-in registrations, and a missing file throws

The vault matchers.

## L99. Plugin coverage: V8 precise coverage on a session of its own, taken before every reload, reported from the build

Plugin coverage.

## L100. Screenshot baselines: an exact match by default, a pixel count rather than a percentage, element crops from unsized captures only

Screenshot baselines.

## L101. Vault config for the length of a test: hold `reloadConfig` off, save at once, restore before letting it through

`useVaultConfig`, a vault setting that is undone during a test.

## L102. The page capture can draw a Bases table squashed on Android; such a view is shot from the framebuffer

A mobile frame of a table or a Bases view.

## L103. The dependency check runs first in the release preflight, and the later steps throw on a deprecation

`check:dependencies`, `allowScripts`, the release preflight.

## L104. The fixture record: one per page, kept across a re-bootstrap, emptied after every test without creating anything

The `fixtures` record, a value a test keeps on the page.

## L105. Page state: the harness's own page globals live under `window.__obsidianIntegrationTesting.state`

Adding harness state to the page.

## L106. A device capture freezes the page it photographs, through a transport it never creates

`captureDeviceScreenshot` and the page freeze.

## L107. An owned launch is ready only once its window has drawn a frame

An instance that draws no frame after launch.

## L108. Dependency sweep of 2026-12-22 — `parse5` overridden, `domutils` 3 excepted, `satteri` held

The newest dependency sweep: `parse5`, `domutils`, `satteri`.

## L109. The scripts run under plain Node, which strips types and nothing more

Writing a script in `scripts/`, or a `src/` file a script imports.

## L110. The WebView context is not one page: since Obsidian 1.16.2 each phone sidebar is a page of its own

Obsidian Mobile 1.16 windows, testing another Obsidian version on the AVD.

## L111. A WebView update force-stops Obsidian mid-run: the harness turns the Play Store off, and names the update when it happens

A WebView or Play Store update mid-run.

## L112. A framework that restarts after the session starts: the setup replaces the session once, a test names it and never retries

`AndroidFrameworkFailureError`, a watchdog kill of `system_server` mid-run, an Android run that goes silent, `am hang`.

## L113. A download is repeated on a passing failure, through `fetchWithRetry`

Adding or changing an HTTP download, `HTTP 504`, `fetch failed`, a CI run that fails in setup, caching the downloads on CI.
