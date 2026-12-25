/**
 * @file
 *
 * Per-worker setup for this repo's own desktop projects that have no global setup and register their vaults in the
 * worker: it hides the Obsidian windows those suites launch, the way a consumer's setup does. Without it each one is a
 * visible window that takes the OS focus, from the user and from the suites running beside it.
 *
 * A suite that passes its own transport options (`connectToCdp`) is not affected.
 */
/* v8 ignore start -- Integration-time setup covered by integration tests, not unit tests. */

import { setTransportOptionsResolver } from '../../src/transport/context-provider.ts';

setTransportOptionsResolver(() => ({ isObsidianAppVisible: false, type: 'obsidian-cdp' }));

/* v8 ignore stop */
