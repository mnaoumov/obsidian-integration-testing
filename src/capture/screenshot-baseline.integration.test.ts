import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import { evalInObsidian } from '../eval/eval-in-obsidian.ts';
import { TemporaryVault } from '../vault/temporary-vault.ts';
import { readPngDimensions } from './capture-screenshot.ts';
import { ScreenshotBaselineMismatchError } from './screenshot-baseline-options.ts';
import { assertObsidianScreenshotMatchesBaseline } from './screenshot-baseline.ts';

const REGISTRATION_TIMEOUT_IN_MILLISECONDS = 60_000;
const CAPTURE_TIMEOUT_IN_MILLISECONDS = 120_000;

const PROBE_SELECTOR = '.screenshot-baseline-probe';
const PROBE_WIDTH = 120;
const PROBE_HEIGHT = 80;
const MARK_SIZE = 10;

const temporaryVault = new TemporaryVault();
const baselineDirectory = mkdtempSync(join(tmpdir(), 'screenshot-baseline-'));

beforeAll(async () => {
  await temporaryVault.register();
  await evalInObsidian({
    callback({ height, markSize, width }): void {
      const probe = document.body.createDiv({ cls: 'screenshot-baseline-probe' });
      probe.setCssStyles({
        background: 'rgb(30, 120, 200)',
        height: `${String(height)}px`,
        left: '40px',
        position: 'fixed',
        top: '40px',
        width: `${String(width)}px`,
        zIndex: '100000'
      });
      const mark = probe.createDiv({ cls: 'screenshot-baseline-mark' });
      mark.setCssStyles({
        background: 'rgb(30, 120, 200)',
        height: `${String(markSize)}px`,
        left: '20px',
        position: 'absolute',
        top: '20px',
        width: `${String(markSize)}px`
      });
    },
    input: { height: PROBE_HEIGHT, markSize: MARK_SIZE, width: PROBE_WIDTH },
    vaultPath: temporaryVault.path
  });
}, REGISTRATION_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await temporaryVault.dispose();
  rmSync(baselineDirectory, { force: true, recursive: true });
});

describe('screenshot baseline integration', () => {
  it('creates an element baseline, matches it, then fails on a change with the capture and a diff beside it', async () => {
    const baselinePath = join(baselineDirectory, 'probe.png');

    await expect(assertObsidianScreenshotMatchesBaseline({ baselinePath, selector: PROBE_SELECTOR, vaultPath: temporaryVault.path }))
      .rejects.toThrow('does not exist');

    const created = await assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      selector: PROBE_SELECTOR,
      shouldUpdateBaseline: true,
      vaultPath: temporaryVault.path
    });
    expect(created.status).toBe('created');

    const matched = await assertObsidianScreenshotMatchesBaseline({ baselinePath, selector: PROBE_SELECTOR, vaultPath: temporaryVault.path });
    expect(matched.status).toBe('matched');
    expect(matched.verdict).toMatchObject({ differingPixelCount: 0, kind: 'compared' });
    // An unsized capture is taken at twice the window's density.
    expect(matched.verdict).toMatchObject({ heightInPixels: PROBE_HEIGHT * 2, widthInPixels: PROBE_WIDTH * 2 });

    await setMarkColor('rgb(220, 40, 40)');
    const mismatch = await catchError(assertObsidianScreenshotMatchesBaseline({ baselinePath, selector: PROBE_SELECTOR, vaultPath: temporaryVault.path }));
    expect(mismatch).toBeInstanceOf(ScreenshotBaselineMismatchError);
    if (!(mismatch instanceof ScreenshotBaselineMismatchError)) {
      return;
    }
    expect(mismatch.verdict).toMatchObject({ differingPixelCount: (MARK_SIZE * 2) ** 2, kind: 'compared' });
    expect(mismatch.diffPath).not.toBeNull();
    expect(existsSync(mismatch.actualPath)).toBe(true);
    expect(existsSync(mismatch.diffPath ?? '')).toBe(true);

    const tolerated = await assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      maxDifferingPixels: (MARK_SIZE * 2) ** 2,
      selector: PROBE_SELECTOR,
      vaultPath: temporaryVault.path
    });
    expect(tolerated.status).toBe('matched');
    // A passing comparison removes what the failed one left.
    expect(existsSync(mismatch.actualPath)).toBe(false);

    const updated = await assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      selector: PROBE_SELECTOR,
      shouldUpdateBaseline: true,
      vaultPath: temporaryVault.path
    });
    expect(updated.status).toBe('updated');
    const afterUpdate = await assertObsidianScreenshotMatchesBaseline({ baselinePath, selector: PROBE_SELECTOR, vaultPath: temporaryVault.path });
    expect(afterUpdate.status).toBe('matched');
    await setMarkColor('rgb(30, 120, 200)');
  }, CAPTURE_TIMEOUT_IN_MILLISECONDS);

  it('matches a sized whole frame against itself on a second capture', async () => {
    const baselinePath = join(baselineDirectory, 'frame.png');
    const created = await assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      heightInPixels: 800,
      shouldUpdateBaseline: true,
      vaultPath: temporaryVault.path,
      widthInPixels: 1200
    });
    expect(created.status).toBe('created');
    const matched = await assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      heightInPixels: 800,
      vaultPath: temporaryVault.path,
      widthInPixels: 1200
    });
    expect(matched.status).toBe('matched');

    // A capture of another size is reported, not compared.
    const resized = await catchError(assertObsidianScreenshotMatchesBaseline({ baselinePath, preset: 'social', vaultPath: temporaryVault.path }));
    expect(resized).toBeInstanceOf(ScreenshotBaselineMismatchError);
    if (!(resized instanceof ScreenshotBaselineMismatchError)) {
      return;
    }

    expect(resized.verdict.kind).toBe('size-mismatch');
    expect(resized.diffPath).toBeNull();
    expect(readPngDimensions(new Uint8Array(readFileSync(resized.actualPath))))
      .toStrictEqual({ heightInPixels: 630, widthInPixels: 1200 });
  }, CAPTURE_TIMEOUT_IN_MILLISECONDS);

  it('refuses an element crop of a sized capture, a missing element and a bad tolerance', async () => {
    const baselinePath = join(baselineDirectory, 'refused.png');
    await expect(assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      heightInPixels: 800,
      selector: PROBE_SELECTOR,
      shouldUpdateBaseline: true,
      vaultPath: temporaryVault.path,
      widthInPixels: 1200
    })).rejects.toThrow('cannot crop');
    await expect(assertObsidianScreenshotMatchesBaseline({
      baselinePath,
      selector: '.screenshot-baseline-nothing',
      shouldUpdateBaseline: true,
      vaultPath: temporaryVault.path
    })).rejects.toThrow('nothing matches ".screenshot-baseline-nothing"');
    await expect(assertObsidianScreenshotMatchesBaseline({ baselinePath, channelTolerance: 300, vaultPath: temporaryVault.path }))
      .rejects.toThrow('channelTolerance');
    expect(existsSync(baselinePath)).toBe(false);
  }, CAPTURE_TIMEOUT_IN_MILLISECONDS);
});

/**
 * Awaits a promise expected to reject.
 *
 * @param promise - The promise.
 * @returns A {@link Promise} that resolves to the rejection, or
ull when it resolved.
 */
async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error: unknown) {
    return error;
  }
}

/**
 * Recolors the small mark inside the probe.
 *
 * @param color - The CSS color.
 */
async function setMarkColor(color: string): Promise<void> {
  await evalInObsidian({
    callback({ markColor }): void {
      document.querySelector<HTMLElement>('.screenshot-baseline-mark')?.setCssStyles({ background: markColor });
    },
    input: { markColor: color },
    vaultPath: temporaryVault.path
  });
}
