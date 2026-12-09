# Obsidian Integration Testing

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/mnaoumov) [![npm version](https://img.shields.io/npm/v/obsidian-integration-testing)](https://www.npmjs.com/package/obsidian-integration-testing) [![npm downloads](https://img.shields.io/npm/dm/obsidian-integration-testing)](https://www.npmjs.com/package/obsidian-integration-testing) [![Coverage: 100%](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/mnaoumov/obsidian-integration-testing) [![License](https://img.shields.io/github/license/mnaoumov/obsidian-integration-testing)](https://github.com/mnaoumov/obsidian-integration-testing/blob/main/LICENSE) [![Types](https://img.shields.io/npm/types/obsidian-integration-testing)](https://www.npmjs.com/package/obsidian-integration-testing)

A set of helpers that simplify integration testing of [Obsidian](https://obsidian.md/) plugins against a running Obsidian instance.

Your tests run inside a **real Obsidian** — the real `App`, the real vault, the real workspace, internal APIs included. By default the harness launches and owns an isolated instance in a temporary `--user-data-dir`, so your own Obsidian (its config, vault registry, open window, auto-update) is never touched. The same test code runs on the desktop app over `CDP` and on Obsidian Mobile over Appium.

## What it answers

- **"How do I test my plugin across several Obsidian versions?"** Pin `obsidianVersion` to any public or catalyst build, and the harness downloads that build and runs your suites in it. `runObsidianVersionMatrix` runs them on the latest public and the latest catalyst build in one command, and runs once when the two are the same build. See [Version matrix](https://mnaoumov.dev/obsidian-integration-testing/guides/version-matrix/).
- **"How do I let a coding agent see and drive the vault UI?"** Keep an isolated Obsidian open with the bundled CLI, and let the agent's scripts attach with `connectToCdp` to read state, click and type with trusted input, and save screenshots. See [Driving Obsidian from an agent](https://mnaoumov.dev/obsidian-integration-testing/guides/agents/).
- **"How do I test keyboard input, `:hover` and settings UI for real?"** Trusted input goes through Chromium's own input pipeline, so CodeMirror and handlers that check `isTrusted` see what a user produces. See [Simulating user input](https://mnaoumov.dev/obsidian-integration-testing/guides/user-input/).

## Documentation

Full documentation lives at **[mnaoumov.dev/obsidian-integration-testing](https://mnaoumov.dev/obsidian-integration-testing/)**.

- [Getting started](https://mnaoumov.dev/obsidian-integration-testing/guides/getting-started/) — install, wire up Vitest or Jest, first assertion.
- [Writing tests](https://mnaoumov.dev/obsidian-integration-testing/guides/writing-tests/) — how `evalInObsidian` executes a callback, arguments, results, `ContextId`, internal APIs.
- [Simulating user input](https://mnaoumov.dev/obsidian-integration-testing/guides/user-input/) — trusted keyboard and pointer events, and `waitUntil`.
- [The `lib` bag](https://mnaoumov.dev/obsidian-integration-testing/guides/lib/) — inject your own helpers into callbacks; `createNote`, `openSettingsTab`, and `useInMemoryClipboard`, which gives a test its own clipboard instead of the machine's.
- [Vaults and fixtures](https://mnaoumov.dev/obsidian-integration-testing/guides/vaults/) — temporary vaults, pre-populating files, seeding a plugin's `demo-vault/`, non-plugin consumers.
- [Test fixtures on the page](https://mnaoumov.dev/obsidian-integration-testing/guides/fixtures/) — the fixture record under `window.__obsidianIntegrationTesting`, emptied after every test, for values a test or probe plugin keeps on the page.
- [Transport modes](https://mnaoumov.dev/obsidian-integration-testing/guides/transports/) — version pinning, window visibility, attaching to a running Obsidian, multi-platform runs.
- [Android testing](https://mnaoumov.dev/obsidian-integration-testing/guides/android/) — Appium setup, AVD provisioning, troubleshooting.
- [Version matrix](https://mnaoumov.dev/obsidian-integration-testing/guides/version-matrix/) — run the suites across the supported Obsidian range.
- [Leftover cleanup](https://mnaoumov.dev/obsidian-integration-testing/guides/leftover-cleanup/) — what a dead run leaks, and how the sweeps handle it.
- [Plugin lifecycle patterns](https://mnaoumov.dev/obsidian-integration-testing/guides/plugin-lifecycle/) — enabled late, a fresh install, a corrupt `data.json`, leaks on unload, a large generated vault.
- [Plugin coverage](https://mnaoumov.dev/obsidian-integration-testing/guides/plugin-coverage/) — which lines of your plugin's source an integration run executed, merged with your unit coverage.
- [Vault matchers](https://mnaoumov.dev/obsidian-integration-testing/guides/vault-matchers/) — `expect(vault).toHaveFile`, `toHaveNote`, `toHaveFrontmatter` and more, for Vitest and Jest.
- [Sync and Publish](https://mnaoumov.dev/obsidian-integration-testing/guides/sync-and-publish/) — a persistent, signed-in profile for the owned instance.
- [Ad-hoc debugging](https://mnaoumov.dev/obsidian-integration-testing/guides/debugging/) — `connectToCdp` and the CLI.
- [Driving Obsidian from an agent](https://mnaoumov.dev/obsidian-integration-testing/guides/agents/) — let a coding agent see, click, type into and photograph a real Obsidian.
- [API reference](https://mnaoumov.dev/obsidian-integration-testing/api/) — every exported function, class and type, generated from the TSDoc.

## Installation

```bash
npm install --save-dev obsidian-integration-testing
```

You also need [Obsidian](https://obsidian.md/download) (the desktop app) installed, and [Node.js](https://nodejs.org/) 22+.

## Quick start

The global setup expects your built plugin in `dist/dev` or `dist/build` (whichever has a newer `main.js`), with a `manifest.json` at the root of the chosen folder. The setup creates a temporary vault, copies the build into it, and enables the plugin.

That build has to be current: if `main.js` is older than anything under `src/` (tests aside), `manifest.json` or `styles.css`, the setup throws `StaleBuildError` before it launches anything, because a suite run against yesterday's plugin either fails for a reason that looks like your code or — worse — passes while proving nothing. Rebuild, or, to test a shipped artifact deliberately, set `shouldFailOnStaleBuild: false` in the transport options (or `OBSIDIAN_TEST_ALLOW_STALE_BUILD=1` for a single run), which logs a warning and continues.

### Vitest

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    globalSetup: ['obsidian-integration-testing/vitest-global-setup-plugin']
  }
});
```

### Jest

```ts
// jest.config.ts
export default {
  globalSetup: 'obsidian-integration-testing/jest-global-setup-plugin',
  globalTeardown: 'obsidian-integration-testing/jest-global-teardown-plugin'
};
```

### Write a test

```ts
import { describe, expect, it } from 'vitest';
import { evalInObsidian } from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';

describe('my-plugin', () => {
  const vault = getTemporaryVault();

  it('should be enabled', async () => {
    const isEnabled = await evalInObsidian({
      input: { pluginId: 'my-plugin' },
      callback: ({ app, pluginId }) => app.plugins.enabledPlugins.has(pluginId),
      vaultPath: vault.path
    });
    expect(isEnabled).toBe(true);
  });
});
```

The callback is serialized and executed inside Obsidian, so it must be self-contained, and both its arguments and its return value must be JSON-serializable. See [Writing tests](https://mnaoumov.dev/obsidian-integration-testing/guides/writing-tests/) for the full rules, and [Getting started](https://mnaoumov.dev/obsidian-integration-testing/guides/getting-started/) for the Jest equivalents and the transport options.

## Obsidian version catalog

[`metadata.json`](https://github.com/mnaoumov/obsidian-integration-testing/blob/main/metadata.json) lists every Obsidian desktop version, public and catalyst, and the harness reads it to pick and check the versions it runs. A daily workflow refreshes it from Obsidian's own release endpoints. Each version carries, where they exist:

- `channel`: `public`, `catalyst` or `public+catalyst`.
- `changelogUrl`: the changelog pages, one per platform and channel.
- `releaseUrl`: the GitHub release page.
- `downloads`: the exact asset URLs for the `asar`, the desktop installers and the Android `apk`.
- `minRecommendedElectronVersion`, `minRecommendedInstallerVersion` and `minRunnableInstallerVersion`: the Electron and installer floors.
- `runtimeVersions` and `ecmaScriptVersion`: the `process.versions` the version's own installer ships.

## See also

[My other Obsidian resources](https://mnaoumov.dev/obsidian/)

| Library | Features | How `obsidian-integration-testing` differs |
| --- | --- | --- |
| [`@obsidian-plugin-toolkit/e2e`](https://github.com/jon-dez/obsidian-plugin-toolkit/tree/main/packages/e2e) | Helpers on top of `wdio-obsidian-service`; screencast recording; interactive pause checkpoints; Obsidian URL and clipboard helpers | Same goal as `@obsidian-plugin-toolkit/e2e`, which needs `wdio-obsidian-service`: launches and drives Obsidian itself; keeps screencast frames of a failed test only; omits its session videos and interactive checkpoints |
| [`obsidian-e2e`](https://github.com/chhoumann/obsidian-e2e) | Vitest fixtures over a live vault and the `obsidian` CLI; per-test sandboxes; plugin harness; matchers; failure artifacts with the DOM, console messages, notices and workspace state; worktree-isolated instance runner; Android emulator runner; screenshot and recording CLI | Same goal as `obsidian-e2e`: needs no locally installed Obsidian or `obsidian` CLI; downloads and pins app and installer versions; supports Jest as well as Vitest; omits its worktree runner and screen recordings |
| [`obsidian-e2e-toolkit`](https://github.com/22-2/obsidian-e2e-toolkit) | Playwright `test` / `expect` fixtures for Obsidian; `app` evaluation and note, `data.json` helpers; plugin download from GitHub releases; coverage collection and reports; scaffold generator | Same goal as `obsidian-e2e-toolkit`: runs under Vitest or Jest rather than Playwright Test; adds Android and version pinning; omits its coverage reports and scaffold generator |
| [`obsidian-e2e-visual-test-kit`](https://github.com/mrlnlms/obsidian-e2e-visual-test-kit) | WebdriverIO config preset on `wdio-obsidian-service`; navigation helpers such as `openFile` and `waitForPlugin`; visual baseline comparison | Same goal as `obsidian-e2e-visual-test-kit`: needs no WebdriverIO; captures byte-reproducible screenshots; omits its visual baseline comparison |
| [`obsidian-launcher`](https://github.com/jesse-r-s-hines/wdio-obsidian-service/tree/main/packages/obsidian-launcher) | Downloads Obsidian app and installer versions; launches isolated instances; installs local and community plugins and themes; watch mode with plugin hot reload; CLI and JavaScript API | Covers what `obsidian-launcher` does for desktop launching; adds test-framework setup, in-app evaluation, trusted input and Android; omits theme installation and its watch mode |
| [`obsidian-playwright-template`](https://github.com/gpanakkal/obsidian-playwright-template) | Copy-in template; Playwright tests on temporary vaults in a separate Obsidian installation; CI workflow; hot plugin reload; Playwright code generation | Same goal as `obsidian-playwright-template`: installed as a package rather than copied files; supports Vitest and Jest; adds version pinning and Android; omits hot reload and code generation |
| [`obsidian-plugin-dev-kit`](https://github.com/Dimagious/obsidian-plugin-dev-kit) | Playwright fixtures that run a locally installed Obsidian's `app.asar` under the npm `electron` package, one instance per test; a copy of the seed vault per test, with per-test seed files; trust and Settings window handled before the vault loads; readiness by plugin load state; trace and video on failure; helpers for commands, settings, IME composition, mobile-layout emulation and layout checks; demo films from frozen stills | Same goal as the end-to-end module of `obsidian-plugin-dev-kit`: runs under Vitest or Jest rather than Playwright Test; needs no locally installed Obsidian, and downloads and pins app and installer versions; reuses one instance per project rather than launching one per test; adds Android; keeps a screenshot and screencast frames of a failed test rather than a trace and video; omits its demo films |
| [`wdio-obsidian-service`](https://github.com/jesse-r-s-hines/wdio-obsidian-service) | WebdriverIO service; downloads app and installer versions, beta included; Windows, macOS, Linux and Android; isolated parallel instances; vault switching; helper functions; CI | Same goal as `wdio-obsidian-service`: runs under Vitest or Jest rather than the WebdriverIO runner; drives desktop over CDP; adds trusted input helpers, reproducible screenshots and an installer-compatibility catalog; omits its WebdriverIO browser API and parallel instance pool |

Last searched for similar libraries on 2026-11-27.

## Changelog

All notable changes to this project will be documented in the [CHANGELOG](./CHANGELOG.md).

## Support

<!-- markdownlint-disable MD033 -->

<a href="https://www.buymeacoffee.com/mnaoumov" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="60" width="217"></a>

<!-- markdownlint-enable MD033 -->

### Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-integration-testing/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-integration-testing/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the version you used and your operating system.

## License

© [Michael Naumov](https://github.com/mnaoumov/)
