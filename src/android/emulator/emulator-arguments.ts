/**
 * @file
 *
 * Builds the argument list for spawning the Android emulator.
 *
 * **The harness owns the snapshot it loads, or it loads none.** This file used
 * to pass `-no-snapshot-save` alone — the one combination that is never
 * correct. It never *writes* `default_boot`, yet every run *resumed* it, so the
 * guest each run started from was state nothing had validated since whenever a
 * human last saved it. Measured 2026-09-03, same AVD back to back:
 *
 * | Launch | Result |
 * | --- | --- |
 * | snapshot resumed (`-no-snapshot-save` alone) | guest dies ~90s in, every time |
 * | `-no-snapshot-load` (cold) | booted in 50s, alive at 60/120/180/240s |
 *
 * A resumed snapshot rots silently, and the failure it eventually produces —
 * a device that serves adb, accepts a session and then drops `offline` a
 * half-minute later — is indistinguishable from a code regression. So the
 * default is a full cold boot, and snapshot reuse is an explicit opt-in that
 * takes **both** halves: load and save together, so the snapshot the next run
 * resumes is one this run wrote.
 *
 * **The environment quiets `netsimd`, because nothing else can.** The emulator
 * starts `netsimd`, its network simulator, and netsimd has a loop that never
 * checks its hostapd socket for end-of-file: once that socket closes, every
 * pass decodes an empty Wi-Fi frame and logs the failure, with no rate limit.
 * On 2026-09-10 an idle emulator's netsimd wrote 278 GB of that one warning to
 * `%TEMP%\netsimd\netsim_stderr.log` in six hours, filling the drive. netsimd
 * has no flag to quiet it; its log level is `RUST_LOG`, read from the
 * environment it inherits. See **L56**.
 */

const DEFAULT_EMULATOR_CPU_COUNT = 4;

/**
 * The fewest guest cores a `BULK_CORES` cap leaves an auto-started emulator.
 *
 * A one-core Android guest is not slow but broken. Measured 2026-12-04 on an
 * idle host with obsidian-more-events' keyboard suite against 18.1.0: `-cores 4`
 * and `-cores 2` passed 2 of 2, `-cores 1` never started Obsidian within the
 * 180 s app-start budget. Under bulk load one core also failed to finish
 * booting within 600 s, twice, and lost the soft keyboard's lift three times.
 * So the cap does not go below 2: the extra virtual core time-shares the
 * caller's processor share rather than claiming another processor. An explicit
 * `emulatorCpuCount` of 1 is still honored.
 */
export const MINIMUM_BULK_CAPPED_EMULATOR_CPU_COUNT = 2;

/**
 * The `RUST_LOG` filter the harness hands the emulator, and through it `netsimd`.
 *
 * `error` rather than a directive aimed at the one noisy module: nothing reads
 * netsimd's log, real failures are still recorded, and a level can be verified
 * by the absence of `netsimd I` lines where a module directive could only be
 * verified by reproducing the flood.
 */
export const NETSIM_LOG_FILTER = 'error';

const RUST_LOG_VARIABLE_NAME = 'RUST_LOG';

/**
 * Parameters for {@link buildEmulatorArguments}.
 */
export interface BuildEmulatorArgumentsParams {
  /**
  The Android Virtual Device name.
   */
  readonly avdName: string;

  /**
  The BULK_CORES environment value, when set.
   */
  readonly bulkCores?: string | undefined;

  /**
  Requested guest CPU count. Defaults to 4, capped by BULK_CORES.
   */
  readonly cpuCount?: number | undefined;

  /**
  Explicit DNS override; an empty list requests native emulator discovery.
   */
  readonly dnsServers?: readonly string[] | undefined;

  /**
  Host resolvers discovered at launch, used when no override is supplied.
   */
  readonly hostDnsServers?: readonly string[] | undefined;

  /**
   * Whether to run the emulator headless (`-no-window`), so it never steals
   * focus. Resolved from the `isEmulatorVisible` transport option.
   */
  readonly isHidden: boolean;

  /**
   * Whether the emulator may resume — and refresh — the AVD's saved boot
   * snapshot. Resolved from the `shouldReuseEmulatorSnapshot` transport option.
   *
   * `false` (the default) cold-boots hermetically. `true` buys back the ~112s
   * boot on a persistent runner, at the cost of test isolation.
   */
  readonly shouldReuseSnapshot: boolean;
}

/**
 * Result of {@link buildEmulatorEnvironment}.
 */
export interface EmulatorEnvironment {
  /**
  The environment to spawn the emulator with.
   */
  readonly environment: NodeJS.ProcessEnv;

  /**
   * Whether the harness set `RUST_LOG` itself. `false` means the caller's
   * environment already carried one, which wins — and which leaves netsimd's
   * log unbounded if it is `warn` or chattier.
   */
  readonly isNetsimLogGuarded: boolean;
}

/**
 * Builds the argument list for spawning the Android emulator.
 *
 * @param params - The emulator argument parameters.
 * @returns The argument array to pass to the emulator binary.
 */
export function buildEmulatorArguments(params: BuildEmulatorArgumentsParams): string[] {
  const coreCount = resolveEmulatorCoreCount(params);
  const dnsServers = params.dnsServers ?? params.hostDnsServers ?? [];
  return [
    '-cores',
    String(coreCount),
    '-avd',
    params.avdName,
    /*
     * Both flags or neither: loading without saving is the resume-what-we-never-
     * wrote combination this file's header exists to rule out.
     */
    ...(params.shouldReuseSnapshot ? [] : ['-no-snapshot-load', '-no-snapshot-save']),
    ...(dnsServers.length > 0 ? ['-dns-server', dnsServers.join(',')] : []),
    ...(params.isHidden ? ['-no-window'] : [])
  ];
}

/**
 * Builds the environment for spawning the Android emulator: the caller's own,
 * plus a `RUST_LOG` that keeps `netsimd`'s log bounded.
 *
 * An explicit `RUST_LOG` is left alone — someone who set it asked for that
 * level — and reported back so the caller can say the guard is off.
 *
 * @param baseEnvironment - The environment to extend, normally `process.env`.
 * @returns The environment, and whether the harness supplied the log filter.
 */
export function buildEmulatorEnvironment(baseEnvironment: NodeJS.ProcessEnv): EmulatorEnvironment {
  const existingFilter = baseEnvironment[RUST_LOG_VARIABLE_NAME];
  return existingFilter === undefined || existingFilter === ''
    ? {
      environment: { ...baseEnvironment, [RUST_LOG_VARIABLE_NAME]: NETSIM_LOG_FILTER },
      isNetsimLogGuarded: true
    }
    : { environment: { ...baseEnvironment }, isNetsimLogGuarded: false };
}

/**
 * Resolves the guest core count `buildEmulatorArguments` passes as `-cores`:
 * the requested count (default 4), capped by `BULK_CORES` when set, but never
 * below {@link MINIMUM_BULK_CAPPED_EMULATOR_CPU_COUNT} by that cap. Exported so
 * the boot budget is scaled by the count actually launched rather than a
 * re-derivation of it.
 *
 * @param params - The requested count and the BULK_CORES value.
 * @returns The guest core count.
 * @throws If either value is not a positive safe integer.
 */
export function resolveEmulatorCoreCount(params: Pick<BuildEmulatorArgumentsParams, 'bulkCores' | 'cpuCount'>): number {
  const cpuCount = params.cpuCount ?? DEFAULT_EMULATOR_CPU_COUNT;
  if (!Number.isSafeInteger(cpuCount) || cpuCount < 1) {
    throw new Error('emulatorCpuCount must be a positive safe integer.');
  }
  const bulkCores = params.bulkCores === undefined ? cpuCount : Number(params.bulkCores);
  if (!Number.isSafeInteger(bulkCores) || bulkCores < 1) {
    throw new Error('BULK_CORES must be a positive safe integer.');
  }
  return Math.min(cpuCount, Math.max(bulkCores, MINIMUM_BULK_CAPPED_EMULATOR_CPU_COUNT));
}
