/**
 * @file
 *
 * The pure half of the screenshot baseline comparison: option checks, the
 * update switch, the pixel diff and its image, the crop of an element out of a
 * frame, and the messages. Reading and writing the baseline files, and the
 * capture, live in `screenshot-baseline.ts`.
 *
 * The idea comes from `checkComponent(selector, baselineTag)` in `src/assertions.ts`
 * of [`obsidian-e2e-visual-test-kit`](https://github.com/mrlnlms/obsidian-e2e-visual-test-kit)
 * at 73b8cf7 (v0.1.1), by mrlnlms, used under the MIT License (the `license`
 * field of its `package.json`; the repository has no LICENSE file):
 *
 * > Permission is hereby granted, free of charge, to any person obtaining a
 * > copy of this software and associated documentation files (the
 * > "Software"), to deal in the Software without restriction, including
 * > without limitation the rights to use, copy, modify, merge, publish,
 * > distribute, sublicense, and/or sell copies of the Software, and to permit
 * > persons to whom the Software is furnished to do so, subject to the
 * > following conditions: The above copyright notice and this permission
 * > notice shall be included in all copies or substantial portions of the
 * > Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 *
 * That function delegates the whole comparison to `@wdio/visual-service`'s
 * `checkElement` with a mismatch percentage, so no code was copied. Here the
 * comparison is this package's own: a per-channel tolerance and a count of
 * differing pixels rather than a percentage, because a percentage of a large
 * frame hides a small but real change (one wrong icon is far under 0.5% of
 * 1200x800), while the captures it compares are byte-reproducible on desktop
 * (`captureObsidianScreenshot`), so an exact match is the normal outcome.
 */

import { importSharp } from './sharp-loader.ts';

/**
 * How far one channel of a pixel may differ from the baseline before the pixel
 * counts as differing. `0` asks for an exact match, which is what a desktop
 * capture gives.
 */
export const DEFAULT_BASELINE_CHANNEL_TOLERANCE = 0;

/**
 * How many pixels may differ before the comparison fails.
 */
export const DEFAULT_BASELINE_MAX_DIFFERING_PIXELS = 0;

/**
 * The environment variable that turns on baseline updates for one run, without
 * editing a test: `1`, `true` or `yes`.
 */
export const UPDATE_BASELINES_ENVIRONMENT_VARIABLE = 'OBSIDIAN_TEST_UPDATE_BASELINES';

const CHANNEL_MAX = 255;
const RGBA_CHANNEL_COUNT = 4;
const COLOR_CHANNEL_COUNT = 3;
const DIFF_BACKGROUND_FADE = 0.2;
const DIFF_MARK_COLOR: readonly number[] = [CHANNEL_MAX, 0, 0, CHANNEL_MAX];
const UPDATE_ON_WORDS: ReadonlySet<string> = new Set(['1', 'true', 'yes']);

/**
 * Where the comparison writes what it saw on a mismatch.
 */
export interface BaselineArtifactPaths {
  /**
   * The captured image, beside the baseline.
   */
  readonly actualPath: string;

  /**
   * The diff image: differing pixels in red over a faded baseline.
   */
  readonly diffPath: string;
}

/**
 * The tolerance a comparison runs with, after {@link resolveBaselineComparisonOptions}.
 */
export interface BaselineComparisonOptions {
  /**
   * How far one channel may differ before the pixel differs.
   */
  readonly channelTolerance: number;

  /**
   * How many pixels may differ before the comparison fails.
   */
  readonly maxDifferingPixels: number;
}

/**
 * Parameters for {@link buildBaselineMismatchMessage}.
 */
export interface BuildBaselineMismatchMessageParams {
  /**
   * Where the captured image was written.
   */
  readonly actualPath: string;

  /**
   * The baseline the capture was compared with.
   */
  readonly baselinePath: string;

  /**
   * Where the diff image was written, or `null` when the sizes differ and no
   * diff could be drawn.
   */
  readonly diffPath: null | string;

  /**
   * The verdict being reported.
   */
  readonly verdict: ScreenshotDiffVerdict;
}

/**
 * Parameters for {@link checkIsBaselineUpdateEnabled}.
 */
export interface CheckIsBaselineUpdateEnabledParams {
  /**
   * The value of {@link UPDATE_BASELINES_ENVIRONMENT_VARIABLE}, if set.
   */
  readonly environmentValue?: string | undefined;

  /**
   * The caller's explicit choice, which wins over the environment.
   */
  readonly shouldUpdateBaseline?: boolean | undefined;
}

/**
 * A crop of a frame, in image pixels.
 */
export interface CropRegion {
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/**
 * Options for {@link diffScreenshots}.
 */
export interface DiffScreenshotsParams extends Partial<BaselineComparisonOptions> {
  /**
   * The captured PNG.
   */
  readonly actual: Uint8Array;

  /**
   * The baseline PNG.
   */
  readonly baseline: Uint8Array;
}

/**
 * An element's box, in CSS pixels, as `getBoundingClientRect` reports it.
 */
export interface ElementBox {
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/**
 * Parameters for {@link resolveElementCropRegion}.
 */
export interface ResolveElementCropRegionParams {
  /**
   * The element's box in CSS pixels.
   */
  readonly box: ElementBox;

  /**
   * The captured frame's height in image pixels.
   */
  readonly imageHeightInPixels: number;

  /**
   * The captured frame's width in image pixels.
   */
  readonly imageWidthInPixels: number;

  /**
   * The selector, for the error message.
   */
  readonly selector: string;

  /**
   * The window's width in CSS pixels when the frame was taken.
   */
  readonly viewportWidthInCssPixels: number;
}

/**
 * Parameters of the {@link ScreenshotBaselineMismatchError} constructor.
 */
export type ScreenshotBaselineMismatchErrorConstructorParams = BuildBaselineMismatchMessageParams;

/**
 * Two images of the same size, compared.
 */
export interface ScreenshotDiffMatch {
  /**
   * How many pixels differ by more than the tolerance.
   */
  readonly differingPixelCount: number;

  /**
   * The diff image as a PNG: differing pixels red, the rest the baseline faded.
   */
  readonly diffPng: Uint8Array;

  /**
   * The image's height.
   */
  readonly heightInPixels: number;

  /**
   * Whether the comparison passes: at most the allowed number of pixels differ.
   */
  readonly isMatch: boolean;

  readonly kind: 'compared';

  /**
   * The largest difference of any one channel, over every pixel.
   */
  readonly maxChannelDelta: number;

  /**
   * The tolerance the comparison ran with.
   */
  readonly options: BaselineComparisonOptions;

  /**
   * The image's width.
   */
  readonly widthInPixels: number;
}

/**
 * Two images of different sizes, which cannot be compared pixel by pixel.
 */
export interface ScreenshotDiffSizeMismatch {
  readonly actualHeightInPixels: number;
  readonly actualWidthInPixels: number;
  readonly baselineHeightInPixels: number;
  readonly baselineWidthInPixels: number;
  readonly isMatch: false;
  readonly kind: 'size-mismatch';
}

/**
 * What {@link diffScreenshots} found.
 */
export type ScreenshotDiffVerdict = ScreenshotDiffMatch | ScreenshotDiffSizeMismatch;

/**
 * Thrown when a capture does not match its baseline.
 */
export class ScreenshotBaselineMismatchError extends Error {
  /**
   * Where the captured image was written.
   */
  public readonly actualPath: string;

  /**
   * The baseline the capture was compared with.
   */
  public readonly baselinePath: string;

  /**
   * Where the diff image was written, or `null` when the sizes differ.
   */
  public readonly diffPath: null | string;

  /**
   * What the comparison found.
   */
  public readonly verdict: ScreenshotDiffVerdict;

  /**
   * Creates the error.
   *
   * @param params - The baseline, the written files and the verdict.
   */
  public constructor(params: ScreenshotBaselineMismatchErrorConstructorParams) {
    super(buildBaselineMismatchMessage(params));
    this.name = 'ScreenshotBaselineMismatchError';
    this.actualPath = params.actualPath;
    this.baselinePath = params.baselinePath;
    this.diffPath = params.diffPath;
    this.verdict = params.verdict;
  }
}

/**
 * Builds the message of a capture that does not match its baseline.
 *
 * @param params - The baseline, the written files and the verdict.
 * @returns The message.
 */
export function buildBaselineMismatchMessage(params: BuildBaselineMismatchMessageParams): string {
  const { actualPath, baselinePath, diffPath, verdict } = params;
  const update = `If the change is intended, re-run with ${UPDATE_BASELINES_ENVIRONMENT_VARIABLE}=1 (or shouldUpdateBaseline: true) to replace the baseline.`;
  if (verdict.kind === 'size-mismatch') {
    return `Screenshot does not match baseline ${baselinePath}: the capture is ${String(verdict.actualWidthInPixels)} x ${String(verdict.actualHeightInPixels)} pixels, the baseline ${String(verdict.baselineWidthInPixels)} x ${String(verdict.baselineHeightInPixels)}. The capture was written to ${actualPath}. ${update}`;
  }
  const diffText = diffPath === null ? '' : `, the diff to ${diffPath}`;
  return `Screenshot does not match baseline ${baselinePath}: ${String(verdict.differingPixelCount)} of ${String(verdict.widthInPixels * verdict.heightInPixels)} pixels differ by more than ${String(verdict.options.channelTolerance)} in a channel (at most ${String(verdict.options.maxDifferingPixels)} may), the largest channel difference is ${String(verdict.maxChannelDelta)}. The capture was written to ${actualPath}${diffText}. ${update}`;
}

/**
 * Builds the message of a baseline that does not exist yet.
 *
 * @param baselinePath - The baseline that was looked for.
 * @returns The message.
 */
export function buildMissingBaselineMessage(baselinePath: string): string {
  return `Screenshot baseline ${baselinePath} does not exist. Run once with ${UPDATE_BASELINES_ENVIRONMENT_VARIABLE}=1 (or shouldUpdateBaseline: true) to create it, look at it, and commit it.`;
}

/**
 * Decides whether a comparison may write the baseline: the explicit option
 * when given, otherwise {@link UPDATE_BASELINES_ENVIRONMENT_VARIABLE} read as a
 * word, so `0`, `false` and an empty value leave updates off.
 *
 * @param params - The explicit choice and the environment value.
 * @returns Whether to update.
 */
export function checkIsBaselineUpdateEnabled(params: CheckIsBaselineUpdateEnabledParams): boolean {
  if (params.shouldUpdateBaseline !== undefined) {
    return params.shouldUpdateBaseline;
  }
  const value = params.environmentValue?.trim().toLowerCase() ?? '';
  return UPDATE_ON_WORDS.has(value);
}

/**
 * Compares two PNGs pixel by pixel.
 *
 * Both are read as RGBA, so a PNG with and one without an alpha channel compare
 * by what they show. A pixel differs when any channel differs by more than the
 * tolerance.
 *
 * @param params - The two PNGs and the tolerance.
 * @returns A {@link Promise} that resolves to the verdict, with a diff image when the sizes agree.
 */
export async function diffScreenshots(params: DiffScreenshotsParams): Promise<ScreenshotDiffVerdict> {
  const comparisonOptions = resolveBaselineComparisonOptions(params);
  const sharp = await importSharp('diffScreenshots');
  const actual = await sharp(params.actual).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const baseline = await sharp(params.baseline).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  if (actual.info.width !== baseline.info.width || actual.info.height !== baseline.info.height) {
    return {
      actualHeightInPixels: actual.info.height,
      actualWidthInPixels: actual.info.width,
      baselineHeightInPixels: baseline.info.height,
      baselineWidthInPixels: baseline.info.width,
      isMatch: false,
      kind: 'size-mismatch'
    };
  }

  const { height, width } = actual.info;
  const diffPixels = new Uint8Array(width * height * RGBA_CHANNEL_COUNT);
  // A DataView reads a byte as a number, where an index into the array reads it as possibly undefined.
  const actualView = new DataView(actual.data.buffer, actual.data.byteOffset, actual.data.byteLength);
  const baselineView = new DataView(baseline.data.buffer, baseline.data.byteOffset, baseline.data.byteLength);
  let differingPixelCount = 0;
  let maxChannelDelta = 0;

  for (let offset = 0; offset < diffPixels.length; offset += RGBA_CHANNEL_COUNT) {
    let pixelDelta = 0;
    for (let channel = 0; channel < RGBA_CHANNEL_COUNT; channel++) {
      const delta = Math.abs(actualView.getUint8(offset + channel) - baselineView.getUint8(offset + channel));
      pixelDelta = Math.max(pixelDelta, delta);
    }
    maxChannelDelta = Math.max(maxChannelDelta, pixelDelta);

    if (pixelDelta > comparisonOptions.channelTolerance) {
      differingPixelCount++;
      diffPixels.set(DIFF_MARK_COLOR, offset);
    } else {
      let colorSum = 0;
      for (let channel = 0; channel < COLOR_CHANNEL_COUNT; channel++) {
        colorSum += baselineView.getUint8(offset + channel);
      }
      const faded = Math.round(CHANNEL_MAX - (CHANNEL_MAX - colorSum / COLOR_CHANNEL_COUNT) * DIFF_BACKGROUND_FADE);
      diffPixels.set([faded, faded, faded, CHANNEL_MAX], offset);
    }
  }

  const diffPng = await sharp(diffPixels, { raw: { channels: RGBA_CHANNEL_COUNT, height, width } }).png().toBuffer();

  return {
    differingPixelCount,
    diffPng: new Uint8Array(diffPng),
    heightInPixels: height,
    isMatch: differingPixelCount <= comparisonOptions.maxDifferingPixels,
    kind: 'compared',
    maxChannelDelta,
    options: comparisonOptions,
    widthInPixels: width
  };
}

/**
 * Names the files a mismatch writes beside the baseline: `<name>.actual.png`
 * and `<name>.diff.png`.
 *
 * @param baselinePath - The baseline's path.
 * @returns The two paths.
 */
export function resolveBaselineArtifactPaths(baselinePath: string): BaselineArtifactPaths {
  const stem = /\.png$/i.test(baselinePath) ? baselinePath.slice(0, -'.png'.length) : baselinePath;
  return {
    actualPath: `${stem}.actual.png`,
    diffPath: `${stem}.diff.png`
  };
}

/**
 * Checks the tolerance options and fills in the defaults.
 *
 * @param options - The caller's tolerance.
 * @returns The tolerance with defaults.
 * @throws Error naming an option that is not a whole number in range.
 */
export function resolveBaselineComparisonOptions(options: Partial<BaselineComparisonOptions>): BaselineComparisonOptions {
  const channelTolerance = options.channelTolerance ?? DEFAULT_BASELINE_CHANNEL_TOLERANCE;
  const maxDifferingPixels = options.maxDifferingPixels ?? DEFAULT_BASELINE_MAX_DIFFERING_PIXELS;
  if (!Number.isSafeInteger(channelTolerance) || channelTolerance < 0 || channelTolerance > CHANNEL_MAX) {
    throw new Error(`Screenshot baseline: channelTolerance must be a whole number from 0 to 255, got ${String(channelTolerance)}.`);
  }
  if (!Number.isSafeInteger(maxDifferingPixels) || maxDifferingPixels < 0) {
    throw new Error(`Screenshot baseline: maxDifferingPixels must be a whole number of 0 or more, got ${String(maxDifferingPixels)}.`);
  }
  return { channelTolerance, maxDifferingPixels };
}

/**
 * Turns an element's box into the part of a captured frame that shows it.
 *
 * The frame's scale is read from the image against the window's width, so a
 * sized capture, a preset and the mobile layout's density all crop right. The
 * crop is rounded outwards to whole pixels and clipped to the frame.
 *
 * @param params - The element's box, the frame's size and the window's width.
 * @returns The crop.
 * @throws Error when the element has no area inside the frame.
 */
export function resolveElementCropRegion(params: ResolveElementCropRegionParams): CropRegion {
  const { box, imageHeightInPixels, imageWidthInPixels, selector, viewportWidthInCssPixels } = params;
  const scale = imageWidthInPixels / viewportWidthInCssPixels;
  const left = Math.max(0, Math.floor(box.left * scale));
  const top = Math.max(0, Math.floor(box.top * scale));
  const right = Math.min(imageWidthInPixels, Math.ceil((box.left + box.width) * scale));
  const bottom = Math.min(imageHeightInPixels, Math.ceil((box.top + box.height) * scale));
  if (right <= left || bottom <= top) {
    throw new Error(
      `Screenshot baseline: "${selector}" has no visible area in the frame (box ${String(box.left)},${String(box.top)} ${String(box.width)} x ${String(box.height)} CSS pixels).`
    );
  }
  return { height: bottom - top, left, top, width: right - left };
}
