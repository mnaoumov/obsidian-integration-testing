/**
 * @file
 *
 * Photographs the DEVICE, not the web page.
 *
 * `captureObsidianScreenshot` goes through Appium in the WebView context, so on
 * Android it captures the page: no status bar, and — the reason this exists —
 * no soft keyboard, because the IME is a system window and not part of the
 * page. A frame that is meant to show what a phone looks like therefore cannot
 * be taken that way.
 *
 * `adb exec-out screencap -p` reads the framebuffer instead, which is the same
 * route the trusted-input passes already use. The trade is deliberate and worth
 * writing down at every call site: a device capture carries the status-bar clock
 * and battery, so it is **not byte-reproducible as captured** the way a page
 * capture is. `paintOutStatusBar` is what makes one — it removes the band those
 * live in — and a frame that is going to be committed has to go through it.
 * Reach for this only for the shots that need it, and leave the rest on
 * `captureObsidianScreenshot`. Two kinds need it: a shot that shows the
 * keyboard, and a shot of a view the page capture draws wrongly. On Android the
 * page capture drew the core Bases table squashed vertically, rows a third of
 * their laid-out height with every glyph flattened, while the framebuffer showed
 * it right; so a Bases view is shot from the device (AGENTS.md L102).
 *
 * **The page is held still for the capture by default** (`shouldFreezePage`):
 * the focused field's caret is hidden and transitions and animations are
 * frozen, then both are put back (`freezePageForCapture`, AGENTS.md L106). The
 * freeze needs the page channel, so it uses only a transport the worker already
 * has — the one passed in, else the cached ambient one — and never creates one:
 * a capture from a script with no transport photographs the device as it is and
 * says so.
 */

import type { ObsidianTransport } from '../transport/transport.ts';
import type {
  FreezePageForCaptureOptions,
  FrozenPage
} from './freeze-page-for-capture.ts';

import { runAdbBinary } from '../android/adb/adb.ts';
import { log } from '../log.ts';
import { normalizeOptionalProperties } from '../normalize-optional-properties.ts';
import { getCachedTransport } from '../transport/transport-factory.ts';
import { isPng } from './capture-screenshot.ts';
import { freezePageForCapture } from './freeze-page-for-capture.ts';

/**
 * Parameters for {@link captureDeviceScreenshot}.
 */
export interface CaptureDeviceScreenshotParams {
  /**
   * The device to photograph.
   */
  readonly deviceId: string;

  /**
   * Whether to hide the focused field's caret and freeze the page's transitions
   * and animations for the capture, putting both back afterwards.
   *
   * @default true
   */
  readonly shouldFreezePage?: boolean;

  /**
   * The transport whose page to freeze. When omitted, the worker's cached
   * transport is used; with none, the page is not frozen.
   */
  readonly transport?: ObsidianTransport;

  /**
   * The vault whose Obsidian window to freeze. When omitted, the current test
   * context's vault is used.
   */
  readonly vaultPath?: string;
}

/* v8 ignore start -- Integration-time code (shells out to a real device) covered by integration tests, not unit tests. */

/**
 * Captures the device's framebuffer as a PNG.
 *
 * @param params - The device to photograph.
 * @returns A {@link Promise} that resolves to the raw PNG bytes.
 * @throws Error if what came back is not a PNG — which is what a truncated or text-decoded capture looks
 *   like, and is far cheaper to catch here than in an image diff.
 */
export async function captureDeviceScreenshot(params: CaptureDeviceScreenshotParams): Promise<Uint8Array> {
  let frozenPage: FrozenPage | null = null;
  if (params.shouldFreezePage ?? true) {
    const transport = params.transport ?? getCachedTransport();
    if (transport) {
      frozenPage = await freezePageForCapture(normalizeOptionalProperties<FreezePageForCaptureOptions>({
        transport,
        vaultPath: params.vaultPath
      }));
    } else {
      log(
        `captureDeviceScreenshot: no transport for ${params.deviceId}, so the page is not frozen; `
          + 'its caret and animations are photographed as they are.'
      );
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = await runAdbBinary({
      commandArguments: ['exec-out', 'screencap', '-p'],
      deviceId: params.deviceId
    });
  } finally {
    await frozenPage?.restore();
  }

  if (!isPng(bytes)) {
    throw new Error(
      `captureDeviceScreenshot: ${params.deviceId} returned ${String(bytes.length)} bytes that are not a PNG. `
        + 'A device that is still booting, or an adb transport that decoded the stream as text, both look like this.'
    );
  }

  return bytes;
}

/* v8 ignore stop */
