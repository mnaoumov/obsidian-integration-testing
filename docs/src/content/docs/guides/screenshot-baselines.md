---
title: Screenshot baselines
description: Compare a screenshot of the Obsidian window, or of one element in it, with a committed baseline PNG, with a tolerance, and get the capture and a diff image when they differ.
sidebar:
    order: 20
---

`assertObsidianScreenshotMatchesBaseline` takes a screenshot with `captureObsidianScreenshot` and compares it with a PNG you commit. When the two differ, it writes the capture and a diff image beside the baseline and throws `ScreenshotBaselineMismatchError`.

```ts
import { assertObsidianScreenshotMatchesBaseline, waitForSettledPage } from 'obsidian-integration-testing';

await waitForSettledPage({ root: '.modal.my-plugin-modal' });
await assertObsidianScreenshotMatchesBaseline({
  baselinePath: 'test/baselines/my-plugin-modal.png',
  selector: '.modal.my-plugin-modal'
});
```

## Creating and updating baselines

A missing baseline fails the test, naming the path. Run once with `OBSIDIAN_TEST_UPDATE_BASELINES=1` (or pass `shouldUpdateBaseline: true`): a missing baseline is then written from the capture, and a baseline that differs is replaced. Look at the new PNG before you commit it. The variable is read as a word, so `0`, `false` and an empty value leave updates off.

The result says what happened: `status` is `matched`, `created` or `updated`, and `verdict` carries the counts.

## Tolerance

- `channelTolerance` (default `0`) is how far one channel of a pixel may differ from the baseline before the pixel counts as differing.
- `maxDifferingPixels` (default `0`) is how many pixels may differ before the comparison fails.

The defaults ask for an exact match, because a desktop capture is reproducible to the byte: the vault name, the caret, the window focus and the animations are held still, and the page is rasterized on the CPU (see [Capture quality](/obsidian-integration-testing/guides/capture-quality/)). Raise them for a frame that has a known source of noise. A count of pixels is used rather than a percentage, because one wrong icon is well under half a percent of a 1200 x 800 frame.

## What a mismatch leaves

Beside `name.png`:

- `name.actual.png` is the capture.
- `name.diff.png` shows the differing pixels in red over a faded copy of the baseline.

When the capture and the baseline are different sizes, only the capture is written, and the error names both sizes. The next comparison removes both files first, so they always describe the last run. Add `*.actual.png` and `*.diff.png` to `.gitignore`.

## Comparing one element

`selector` crops the frame to the element's box. The box is read just before and just after the capture, and a box that moved in between fails the test, which usually means the page was still changing: call `waitForSettledPage` first.

An element crop needs an unsized capture, because `widthInPixels`, `heightInPixels` and `preset` lay the page out at another width than the one the box is read at. Every other option of `captureObsidianScreenshot` is passed through.

## Other captures

`compareScreenshotWithBaseline({ actual, baselinePath })` takes PNG bytes you already have, for example from `captureDeviceScreenshot` on Android, and applies the same rules. `diffScreenshots` compares two PNGs in memory and returns the verdict and the diff image, without any files.

All of these need the optional peer dependency `sharp`.

The idea comes from `checkComponent` in [obsidian-e2e-visual-test-kit](https://github.com/mrlnlms/obsidian-e2e-visual-test-kit) (MIT), which delegates the comparison to `@wdio/visual-service`.
