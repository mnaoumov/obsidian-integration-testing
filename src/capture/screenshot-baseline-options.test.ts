import {
  describe,
  expect,
  it
} from 'vitest';

import { readPngDimensions } from './capture-screenshot.ts';
import {
  buildBaselineMismatchMessage,
  buildMissingBaselineMessage,
  checkIsBaselineUpdateEnabled,
  DEFAULT_BASELINE_CHANNEL_TOLERANCE,
  DEFAULT_BASELINE_MAX_DIFFERING_PIXELS,
  diffScreenshots,
  resolveBaselineArtifactPaths,
  resolveBaselineComparisonOptions,
  resolveElementCropRegion,
  ScreenshotBaselineMismatchError,
  UPDATE_BASELINES_ENVIRONMENT_VARIABLE
} from './screenshot-baseline-options.ts';

const WIDTH = 4;
const HEIGHT = 3;
const RGB = 3 as const;
const RGBA = 4 as const;

interface ImageSpec {
  readonly channels?: 3 | 4;
  readonly height?: number;
  readonly overrides?: ReadonlyMap<number, Pixel>;
  readonly width?: number;
}

type Pixel = readonly [number, number, number];

describe('resolveBaselineComparisonOptions', () => {
  it('fills in the exact-match defaults', () => {
    expect(resolveBaselineComparisonOptions({})).toStrictEqual({
      channelTolerance: DEFAULT_BASELINE_CHANNEL_TOLERANCE,
      maxDifferingPixels: DEFAULT_BASELINE_MAX_DIFFERING_PIXELS
    });
  });

  it('keeps a valid tolerance', () => {
    expect(resolveBaselineComparisonOptions({ channelTolerance: 255, maxDifferingPixels: 12 })).toStrictEqual({
      channelTolerance: 255,
      maxDifferingPixels: 12
    });
  });

  it.each([-1, 256, 1.5, NaN])('refuses channelTolerance %s', (channelTolerance) => {
    expect(() => resolveBaselineComparisonOptions({ channelTolerance })).toThrow('channelTolerance must be a whole number from 0 to 255');
  });

  it.each([-1, 2.5, Infinity])('refuses maxDifferingPixels %s', (maxDifferingPixels) => {
    expect(() => resolveBaselineComparisonOptions({ maxDifferingPixels })).toThrow('maxDifferingPixels must be a whole number of 0 or more');
  });
});

describe('checkIsBaselineUpdateEnabled', () => {
  it('lets the explicit option win over the environment', () => {
    expect(checkIsBaselineUpdateEnabled({ environmentValue: '1', shouldUpdateBaseline: false })).toBe(false);
    expect(checkIsBaselineUpdateEnabled({ environmentValue: '0', shouldUpdateBaseline: true })).toBe(true);
  });

  it.each(['1', 'true', ' YES ', 'True'])('reads %j as on', (environmentValue) => {
    expect(checkIsBaselineUpdateEnabled({ environmentValue })).toBe(true);
  });

  it.each(['', '0', 'false', 'no', undefined])('reads %j as off', (environmentValue) => {
    expect(checkIsBaselineUpdateEnabled({ environmentValue })).toBe(false);
  });
});

describe('resolveBaselineArtifactPaths', () => {
  it('puts the capture and the diff beside a PNG baseline', () => {
    expect(resolveBaselineArtifactPaths('shots/modal.png')).toStrictEqual({
      actualPath: 'shots/modal.actual.png',
      diffPath: 'shots/modal.diff.png'
    });
  });

  it('matches the extension case-insensitively and appends to any other name', () => {
    expect(resolveBaselineArtifactPaths('a/B.PNG').actualPath).toBe('a/B.actual.png');
    expect(resolveBaselineArtifactPaths('a/baseline').diffPath).toBe('a/baseline.diff.png');
  });
});

describe('resolveElementCropRegion', () => {
  const base = {
    imageHeightInPixels: 1600,
    imageWidthInPixels: 2400,
    selector: '.probe',
    viewportWidthInCssPixels: 1200
  };

  it('scales the box by the frame over the window, rounding outwards', () => {
    expect(resolveElementCropRegion({ ...base, box: { height: 20.25, left: 10.4, top: 5.6, width: 30.1 } })).toStrictEqual({
      height: 41,
      left: 20,
      top: 11,
      width: 61
    });
  });

  it('clips the box to the frame', () => {
    expect(resolveElementCropRegion({ ...base, box: { height: 100, left: -10, top: 750, width: 50 } })).toStrictEqual({
      height: 100,
      left: 0,
      top: 1500,
      width: 80
    });
  });

  it('refuses a box with no area in the frame', () => {
    expect(() => resolveElementCropRegion({ ...base, box: { height: 10, left: 1300, top: 0, width: 10 } }))
      .toThrow('".probe" has no visible area');
    expect(() => resolveElementCropRegion({ ...base, box: { height: 0, left: 0, top: 0, width: 10 } }))
      .toThrow('no visible area');
  });
});

describe('diffScreenshots', () => {
  it('matches identical images, whatever their alpha channel', async () => {
    const verdict = await diffScreenshots({
      actual: await buildPng({ channels: RGB }),
      baseline: await buildPng({ channels: RGBA })
    });
    expect(verdict).toMatchObject({ differingPixelCount: 0, isMatch: true, kind: 'compared', maxChannelDelta: 0 });
  });

  it('counts pixels past the tolerance and draws them red over a faded baseline', async () => {
    const actual = await buildPng({ overrides: new Map<number, Pixel>([[0, [0, 0, 0]], [5, [205, 200, 200]]]) });
    const verdict = await diffScreenshots({ actual, baseline: await buildPng({}), channelTolerance: 4 });
    expect(verdict.kind).toBe('compared');
    if (verdict.kind !== 'compared') {
      return;
    }
    expect(verdict.differingPixelCount).toBe(2);
    expect(verdict.maxChannelDelta).toBe(200);
    expect(verdict.isMatch).toBe(false);
    expect(readPngDimensions(verdict.diffPng)).toStrictEqual({ heightInPixels: HEIGHT, widthInPixels: WIDTH });

    const diff = await readRgba(verdict.diffPng);
    expect([...diff.subarray(0, RGBA)]).toStrictEqual([255, 0, 0, 255]);
    // An unchanged pixel of gray 200 fades to 255 - (255 - 200) * 0.2 = 244.
    expect([...diff.subarray(RGBA, 2 * RGBA)]).toStrictEqual([244, 244, 244, 255]);
  });

  it('passes a change within the tolerance and within the pixel budget', async () => {
    const actual = await buildPng({ overrides: new Map<number, Pixel>([[1, [203, 200, 200]], [2, [0, 0, 0]]]) });
    const verdict = await diffScreenshots({ actual, baseline: await buildPng({}), channelTolerance: 3, maxDifferingPixels: 1 });
    expect(verdict).toMatchObject({ differingPixelCount: 1, isMatch: true });
  });

  it('reports images of different sizes without comparing them', async () => {
    const verdict = await diffScreenshots({ actual: await buildPng({ width: 5 }), baseline: await buildPng({}) });
    expect(verdict).toStrictEqual({
      actualHeightInPixels: HEIGHT,
      actualWidthInPixels: 5,
      baselineHeightInPixels: HEIGHT,
      baselineWidthInPixels: WIDTH,
      isMatch: false,
      kind: 'size-mismatch'
    });
  });

  it('refuses a bad tolerance before decoding anything', async () => {
    await expect(diffScreenshots({ actual: new Uint8Array(), baseline: new Uint8Array(), channelTolerance: -1 }))
      .rejects.toThrow('channelTolerance');
  });
});

describe('messages', () => {
  it('names the counts, the files and the way to update', async () => {
    const verdict = await diffScreenshots({
      actual: await buildPng({ overrides: new Map<number, Pixel>([[0, [0, 0, 0]]]) }),
      baseline: await buildPng({})
    });
    const error = new ScreenshotBaselineMismatchError({
      actualPath: 'b.actual.png',
      baselinePath: 'b.png',
      diffPath: 'b.diff.png',
      verdict
    });
    expect(error.name).toBe('ScreenshotBaselineMismatchError');
    expect(error.message).toBe(
      'Screenshot does not match baseline b.png: 1 of 12 pixels differ by more than 0 in a channel (at most 0 may), '
        + 'the largest channel difference is 200. The capture was written to b.actual.png, the diff to b.diff.png. '
        + `If the change is intended, re-run with ${UPDATE_BASELINES_ENVIRONMENT_VARIABLE}=1 (or shouldUpdateBaseline: true) to replace the baseline.`
    );
    expect(error).toMatchObject({ actualPath: 'b.actual.png', baselinePath: 'b.png', diffPath: 'b.diff.png', verdict });
  });

  it('omits the diff when none was drawn', async () => {
    const verdict = await diffScreenshots({ actual: await buildPng({ overrides: new Map<number, Pixel>([[0, [0, 0, 0]]]) }), baseline: await buildPng({}) });
    expect(buildBaselineMismatchMessage({ actualPath: 'b.actual.png', baselinePath: 'b.png', diffPath: null, verdict }))
      .toContain('The capture was written to b.actual.png. If');
  });

  it('names both sizes when they differ', () => {
    expect(buildBaselineMismatchMessage({
      actualPath: 'b.actual.png',
      baselinePath: 'b.png',
      diffPath: null,
      verdict: {
        actualHeightInPixels: 2,
        actualWidthInPixels: 1,
        baselineHeightInPixels: 4,
        baselineWidthInPixels: 3,
        isMatch: false,
        kind: 'size-mismatch'
      }
    })).toContain('the capture is 1 x 2 pixels, the baseline 3 x 4. The capture was written to b.actual.png.');
  });

  it('says how to create a missing baseline', () => {
    expect(buildMissingBaselineMessage('b.png')).toContain(`b.png does not exist. Run once with ${UPDATE_BASELINES_ENVIRONMENT_VARIABLE}=1`);
  });
});

/**
 * Builds a small gray PNG with some pixels overridden.
 *
 * @param spec - The size, channel count and overridden pixels.
 * @returns A {@link Promise} that resolves to the PNG bytes.
 */
async function buildPng(spec: ImageSpec): Promise<Uint8Array> {
  const channels = spec.channels ?? RGB;
  const width = spec.width ?? WIDTH;
  const height = spec.height ?? HEIGHT;
  const pixels = new Uint8Array(width * height * channels);
  for (let index = 0; index < width * height; index++) {
    const [r, g, b] = spec.overrides?.get(index) ?? [200, 200, 200];
    pixels[index * channels] = r;
    pixels[index * channels + 1] = g;
    pixels[index * channels + 2] = b;
    if (channels === RGBA) {
      pixels[index * channels + 3] = 255;
    }
  }
  const sharpModule = await importSharpForTest();
  return new Uint8Array(await sharpModule.default(pixels, { raw: { channels, height, width } }).png().toBuffer());
}

/**
 * Loads `sharp` for the test's own image fixtures and pixel reads.
 *
 * @returns A {@link Promise} that resolves to the `sharp` module.
 */
async function importSharpForTest(): Promise<typeof import('sharp')> {
  // eslint-disable-next-line no-restricted-syntax -- Mirrors the deferred load in the module under test, where `sharp` is an optional peer.
  return import('sharp');
}

/**
 * Decodes a PNG to raw RGBA pixels.
 *
 * @param bytes - The PNG.
 * @returns A {@link Promise} that resolves to the pixels.
 */
async function readRgba(bytes: Uint8Array): Promise<Uint8Array> {
  const sharpModule = await importSharpForTest();
  return new Uint8Array(await sharpModule.default(bytes).ensureAlpha().raw().toBuffer());
}
