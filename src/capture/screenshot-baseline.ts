/**
 * @file
 *
 * Compares a screenshot with a committed baseline PNG, and the capture-side
 * entry point that photographs the window (or one element of it) first.
 *
 * The idea of a baseline check per element comes from `checkComponent` of
 * [`obsidian-e2e-visual-test-kit`](https://github.com/mrlnlms/obsidian-e2e-visual-test-kit)
 * (MIT); the notice and what was taken are in `screenshot-baseline-options.ts`,
 * which also holds the pure diff this module calls.
 *
 * The file system and the capture are here, so this module is integration
 * glue; the decisions are unit-tested in the options module.
 */

/* v8 ignore start -- Integration-time code (file system and a live Obsidian) covered by integration tests, not unit tests. */

import {
  mkdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises';
import { dirname } from 'node:path';
import process from 'node:process';

import type { EvalInObsidianParams } from '../eval/eval-in-obsidian.ts';
import type { CaptureObsidianScreenshotOptions } from './capture-obsidian-screenshot.ts';
import type {
  BaselineComparisonOptions,
  ElementBox,
  ScreenshotDiffVerdict
} from './screenshot-baseline-options.ts';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { normalizeOptionalProperties } from '../normalize-optional-properties.ts';
import { getVaultPath } from '../transport/context-provider.ts';
import { captureObsidianScreenshot } from './capture-obsidian-screenshot.ts';
import { readPngDimensions } from './capture-screenshot.ts';
import {
  buildMissingBaselineMessage,
  checkIsBaselineUpdateEnabled,
  diffScreenshots,
  resolveBaselineArtifactPaths,
  resolveBaselineComparisonOptions,
  resolveElementCropRegion,
  ScreenshotBaselineMismatchError,
  UPDATE_BASELINES_ENVIRONMENT_VARIABLE
} from './screenshot-baseline-options.ts';
import { importSharp } from './sharp-loader.ts';

/**
 * Options for {@link assertObsidianScreenshotMatchesBaseline}: the capture's
 * own options, the baseline, the tolerance, and an optional element to crop.
 */
export interface AssertObsidianScreenshotMatchesBaselineParams extends CaptureObsidianScreenshotOptions, CompareScreenshotWithBaselineSharedOptions {
  /**
   * A CSS selector of the element to compare. The frame is cropped to the
   * element's box. Only an unsized capture can be cropped, since a size lays the
   * page out at another width than the one the box is read at.
   */
  readonly selector?: string;
}

/**
 * Options for {@link compareScreenshotWithBaseline}.
 */
export interface CompareScreenshotWithBaselineParams extends CompareScreenshotWithBaselineSharedOptions {
  /**
   * The captured PNG: from `captureObsidianScreenshot`, `captureDeviceScreenshot`
   * or anything else.
   */
  readonly actual: Uint8Array;
}

/**
 * Options both comparison entry points take.
 */
export interface CompareScreenshotWithBaselineSharedOptions extends Partial<BaselineComparisonOptions> {
  /**
   * The baseline PNG's path. On a mismatch, `<name>.actual.png` and
   * `<name>.diff.png` are written beside it.
   */
  readonly baselinePath: string;

  /**
   * Whether a missing or different baseline is (re)written from the capture
   * instead of failing.
   *
   * @default whether the `OBSIDIAN_TEST_UPDATE_BASELINES` environment variable is `1`, `true` or `yes`.
   */
  readonly shouldUpdateBaseline?: boolean;
}

/**
 * What a comparison did.
 */
export interface ScreenshotBaselineResult {
  /**
   * The baseline's path.
   */
  readonly baselinePath: string;

  /**
   * `matched` when the capture matched, `created` when a missing baseline was
   * written, `updated` when a different one was replaced.
   */
  readonly status: 'created' | 'matched' | 'updated';

  /**
   * What the comparison found, or `null` when there was no baseline to compare with.
   */
  readonly verdict: null | ScreenshotDiffVerdict;
}

type ElementProbe = Readonly<Record<'box', ElementBox | null> & Record<'viewportWidth', number>>;

interface ProbeElementParams {
  readonly selector: string;
  readonly transport: CaptureObsidianScreenshotOptions['transport'];
  readonly vaultPath: string;
}

/**
 * Captures the window, crops it to {@link AssertObsidianScreenshotMatchesBaselineParams.selector}
 * when given, and compares it with the baseline.
 *
 * The capture is `captureObsidianScreenshot` with the same options, so the vault
 * name, the caret, the window focus and the animations are held still as they
 * are for any committed frame.
 *
 * @param params - The capture, the baseline and the tolerance.
 * @returns A {@link Promise} that resolves to what was done.
 * @throws {@link ScreenshotBaselineMismatchError} when the capture does not match; Error when the baseline is missing
 *   and updates are off, or the element is missing, has no area or moved during the capture.
 */
export async function assertObsidianScreenshotMatchesBaseline(
  params: AssertObsidianScreenshotMatchesBaselineParams
): Promise<ScreenshotBaselineResult> {
  const {
    baselinePath,
    channelTolerance,
    maxDifferingPixels,
    selector,
    shouldUpdateBaseline,
    ...captureOptions
  } = params;
  // Checked before anything is captured, so a bad tolerance costs no capture.
  resolveBaselineComparisonOptions(normalizeOptionalProperties<Partial<BaselineComparisonOptions>>({ channelTolerance, maxDifferingPixels }));

  const actual = selector === undefined
    ? await captureObsidianScreenshot(captureOptions)
    : await captureElement(selector, captureOptions);

  return compareScreenshotWithBaseline(normalizeOptionalProperties<CompareScreenshotWithBaselineParams>({
    actual,
    baselinePath,
    channelTolerance,
    maxDifferingPixels,
    shouldUpdateBaseline
  }));
}

/**
 * Compares a PNG with the baseline at {@link CompareScreenshotWithBaselineParams.baselinePath}.
 *
 * On a mismatch the capture and a diff image are written beside the baseline
 * and {@link ScreenshotBaselineMismatchError} is thrown. With updates on, a
 * missing baseline is created and a different one replaced instead. The files
 * a previous mismatch left are removed first, so they always describe the last
 * comparison.
 *
 * @param params - The PNG, the baseline and the tolerance.
 * @returns A {@link Promise} that resolves to what was done.
 * @throws {@link ScreenshotBaselineMismatchError} when the capture does not match; Error when the baseline is missing
 *   and updates are off.
 */
export async function compareScreenshotWithBaseline(params: CompareScreenshotWithBaselineParams): Promise<ScreenshotBaselineResult> {
  const { actual, baselinePath } = params;
  const comparisonOptions = resolveBaselineComparisonOptions(params);
  const shouldUpdate = checkIsBaselineUpdateEnabled({
    environmentValue: process.env[UPDATE_BASELINES_ENVIRONMENT_VARIABLE],
    shouldUpdateBaseline: params.shouldUpdateBaseline
  });

  const { actualPath, diffPath } = resolveBaselineArtifactPaths(baselinePath);
  // What an earlier mismatch left is about a capture that is no longer current.
  await rm(actualPath, { force: true });
  await rm(diffPath, { force: true });

  const baseline = await readBaseline(baselinePath);
  if (baseline === null) {
    if (!shouldUpdate) {
      throw new Error(buildMissingBaselineMessage(baselinePath));
    }
    await writePng(baselinePath, actual);
    return { baselinePath, status: 'created', verdict: null };
  }

  const verdict = await diffScreenshots({ actual, baseline, ...comparisonOptions });
  if (verdict.isMatch) {
    return { baselinePath, status: 'matched', verdict };
  }

  if (shouldUpdate) {
    await writePng(baselinePath, actual);
    return { baselinePath, status: 'updated', verdict };
  }

  await writePng(actualPath, actual);
  if (verdict.kind === 'compared') {
    await writePng(diffPath, verdict.diffPng);
  }
  throw new ScreenshotBaselineMismatchError({
    actualPath,
    baselinePath,
    diffPath: verdict.kind === 'compared' ? diffPath : null,
    verdict
  });
}

function assertBox(selector: string, probe: ElementProbe): ElementBox {
  if (probe.box === null) {
    throw new Error(`Screenshot baseline: nothing matches "${selector}".`);
  }
  return probe.box;
}

async function captureElement(selector: string, captureOptions: CaptureObsidianScreenshotOptions): Promise<Uint8Array> {
  if (captureOptions.preset !== undefined || captureOptions.widthInPixels !== undefined || captureOptions.heightInPixels !== undefined) {
    throw new Error(
      `Screenshot baseline: cannot crop "${selector}" out of a sized capture, because a size lays the page out at another width than the one the element's box is read at. Leave widthInPixels, heightInPixels and preset out, or compare the whole frame.`
    );
  }

  const vaultPath = captureOptions.vaultPath ?? getVaultPath() ?? process.cwd();
  const before = await probeElement({ selector, transport: captureOptions.transport, vaultPath });
  const frame = await captureObsidianScreenshot(captureOptions);
  const after = await probeElement({ selector, transport: captureOptions.transport, vaultPath });
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(
      `Screenshot baseline: "${selector}" moved or resized while the frame was taken (${JSON.stringify(before)} before, ${JSON.stringify(after)} after). Wait for the page to settle first, for example with waitForSettledPage.`
    );
  }
  const dimensions = readPngDimensions(frame);
  const region = resolveElementCropRegion({
    box: assertBox(selector, before),
    imageHeightInPixels: dimensions.heightInPixels,
    imageWidthInPixels: dimensions.widthInPixels,
    selector,
    viewportWidthInCssPixels: before.viewportWidth
  });
  const sharp = await importSharp('assertObsidianScreenshotMatchesBaseline');
  return new Uint8Array(await sharp(frame).extract(region).png().toBuffer());
}

async function probeElement(params: ProbeElementParams): Promise<ElementProbe> {
  type ProbeInput = Record<'selector', string>;
  return evalInObsidian(normalizeOptionalProperties<EvalInObsidianParams<ProbeInput, ElementProbe>>({
    callback({ selector }): ElementProbe {
      const element = document.querySelector(selector);
      if (element === null) {
        return { box: null, viewportWidth: window.innerWidth };
      }
      const rect = element.getBoundingClientRect();
      return {
        box: { height: rect.height, left: rect.left, top: rect.top, width: rect.width },
        viewportWidth: window.innerWidth
      };
    },
    input: { selector: params.selector },
    transport: params.transport,
    vaultPath: params.vaultPath
  }));
}

async function readBaseline(baselinePath: string): Promise<null | Uint8Array> {
  try {
    return new Uint8Array(await readFile(baselinePath));
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function writePng(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

/* v8 ignore stop */
