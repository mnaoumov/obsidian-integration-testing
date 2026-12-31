/**
 * @file
 *
 * Contains the entry point for the integration testing module.
 */

export type { RunAdbParams } from './android/adb/adb.ts';
export {
  runAdbBinary,
  runAdbText,
  runAdbTextWithoutDevice
} from './android/adb/adb.ts';
export type {
  AppiumReplacementSession,
  AppiumSessionInfo,
  AppiumTransportConfig
} from './android/appium/transport-appium.ts';
export { AppiumTransport } from './android/appium/transport-appium.ts';
export type {
  EmulatorDeviceCandidate,
  SelectEmulatorDeviceIdParams
} from './android/avd/emulator-device-id.ts';
export { selectEmulatorDeviceId } from './android/avd/emulator-device-id.ts';
export type { ResolveEmulatorDeviceIdParams } from './android/avd/resolve-emulator-device-id.ts';
export { resolveEmulatorDeviceId } from './android/avd/resolve-emulator-device-id.ts';
export type {
  DeviceSettingRestore,
  DeviceSettingRestoreDelete,
  DeviceSettingRestoreWrite
} from './android/device-setting-restore.ts';
export {
  DeviceSettingRestoreKind,
  resolveDeviceSettingRestore
} from './android/device-setting-restore.ts';
export type { BuildDeviceSettingsCommandArgumentsParams } from './android/device-settings-command.ts';
export {
  buildDeviceSettingsCommandArguments,
  DeviceSettingNamespace,
  DeviceSettingVerb
} from './android/device-settings-command.ts';
export type {
  DeviceSettingParams,
  WithSoftKeyboardEnabledParams,
  WriteDeviceSettingParams
} from './android/device-settings.ts';
export {
  deleteDeviceSetting,
  readDeviceSetting,
  withSoftKeyboardEnabled,
  writeDeviceSetting
} from './android/device-settings.ts';
export type {
  PidSystemServerIdentity,
  StartCountSystemServerIdentity,
  SystemServerIdentity
} from './android/framework-readiness.ts';
export type {
  BuildSoftKeyboardDiagnosticMessageParams,
  CheckIsSoftKeyboardUpParams,
  ElementRect,
  ResolveSoftKeyboardTapPointsParams,
  SoftKeyboardTapPoint,
  SoftKeyboardViewportSnapshot
} from './android/soft-keyboard/soft-keyboard-geometry.ts';
export {
  buildSoftKeyboardDiagnosticMessage,
  checkIsInputMethodShown,
  checkIsSoftKeyboardUp,
  DEFAULT_MINIMUM_KEYBOARD_HEIGHT_IN_PIXELS,
  parseInputMethodState,
  resolveSoftKeyboardTapPoints
} from './android/soft-keyboard/soft-keyboard-geometry.ts';
export type {
  RaiseSoftKeyboardParams,
  TapDeviceParams
} from './android/soft-keyboard/soft-keyboard.ts';
export {
  raiseSoftKeyboard,
  tapDevice
} from './android/soft-keyboard/soft-keyboard.ts';
export type {
  ApplyObsidianThemeParams,
  AssertObsidianThemeUnchangedParams,
  ObsidianTheme
} from './capture/apply-obsidian-theme.ts';
export {
  applyObsidianTheme,
  assertObsidianThemeUnchanged
} from './capture/apply-obsidian-theme.ts';
export type { CaptureObsidianScreenshotOptions } from './capture/capture-obsidian-screenshot.ts';
export { captureObsidianScreenshot } from './capture/capture-obsidian-screenshot.ts';
export type {
  ResolveScreenshotGeometryOptions,
  ScreenshotGeometry,
  ScreenshotPreset,
  ScreenshotPresetName
} from './capture/capture-quality-options.ts';
export {
  buildForbiddenElementMessage,
  resolveFrozenTimestamp,
  resolveScreenshotGeometry,
  SCREENSHOT_PRESETS
} from './capture/capture-quality-options.ts';
export type {
  CaptureMobileViewport,
  CaptureScreenshotParams,
  PngDimensions,
  ResolveCaptureMetricsOverrideParams
} from './capture/capture-screenshot.ts';
export {
  buildDeviceMetricsOverride,
  decodeBase64Png,
  isPng,
  readPngDimensions,
  resolveCaptureMetricsOverride,
  SIZED_CAPTURE_DEVICE_SCALE_FACTOR,
  UNSIZED_CAPTURE_DEVICE_SCALE_FACTOR
} from './capture/capture-screenshot.ts';
export type {
  CleanedObsidianUi,
  CleanObsidianUiOptions
} from './capture/clean-obsidian-ui.ts';
export { cleanObsidianUi } from './capture/clean-obsidian-ui.ts';
export type { CaptureDeviceScreenshotParams } from './capture/device-screenshot.ts';
export { captureDeviceScreenshot } from './capture/device-screenshot.ts';
export type {
  BuildFailureArtifactBaseNameParams,
  FailureArtifactsSettings,
  FailureArtifactsTransportOptions,
  ResolveFailureArtifactsSettingsParams,
  ScreencastFrame
} from './capture/failure-artifacts-options.ts';
export {
  buildFailureArtifactBaseName,
  buildScreencastFrameFileName,
  DEFAULT_FAILURE_ARTIFACTS_DIRECTORY,
  FAILURE_SCREENCAST_FRAMES_ENVIRONMENT_VARIABLE_NAME,
  FAILURE_SCREENSHOT_ENVIRONMENT_VARIABLE_NAME,
  FAILURE_STATE_ENVIRONMENT_VARIABLE_NAME,
  MAX_FAILURE_ARTIFACT_BASE_NAME_LENGTH,
  MAX_FAILURE_SCREENCAST_FRAME_COUNT,
  resolveFailureArtifactsSettings,
  ScreencastFrameRing
} from './capture/failure-artifacts-options.ts';
export type {
  FailureArtifactsResult,
  StartFailureScreencastParams,
  WriteFailureArtifactsParams
} from './capture/failure-artifacts.ts';
export {
  describeFailureArtifacts,
  FAILURE_ARTIFACT_STEP_TIMEOUT_IN_MILLISECONDS,
  startFailureScreencast,
  writeFailureArtifacts
} from './capture/failure-artifacts.ts';
export type {
  BuildFailureStateFilesParams,
  FailureStateConsoleMessage,
  FailureStateEditor,
  FailureStateFile,
  FailureStateNotice,
  FailureStateNotices,
  FailureStatePart,
  FailureStatePartError,
  FailureStatePartValue,
  FailureStatePluginData,
  FailureStateRead,
  FailureStateRuntimeError
} from './capture/failure-state-options.ts';
export {
  buildFailureStateDirectoryName,
  buildFailureStateFiles,
  buildPluginDataFileName,
  FAILURE_STATE_FILE_NAMES,
  MAX_FAILURE_STATE_RECORDED_ENTRY_COUNT,
  readPluginUnderTestId
} from './capture/failure-state-options.ts';
export type {
  ReadFailureStateParams,
  StartFailureStateRecorderParams
} from './capture/failure-state.ts';
export {
  FAILURE_STATE_RECORDER_START_TIMEOUT_IN_MILLISECONDS,
  readFailureState,
  startFailureStateRecorder
} from './capture/failure-state.ts';
export type {
  ComputeFitToCanvasParams,
  FitScreenshotToCanvasOptions,
  FitToCanvasGeometry
} from './capture/fit-screenshot.ts';
export {
  computeFitToCanvas,
  fitScreenshotToCanvas
} from './capture/fit-screenshot.ts';
export type { AssertNoForbiddenElementsParams } from './capture/forbidden-elements.ts';
export { assertNoForbiddenElements } from './capture/forbidden-elements.ts';
export type {
  FreezeAnimationsOptions,
  FrozenAnimations
} from './capture/freeze-animations.ts';
export { freezeAnimations } from './capture/freeze-animations.ts';
export type {
  FreezeObsidianTimeParams,
  FrozenObsidianTime
} from './capture/freeze-obsidian-time.ts';
export { freezeObsidianTime } from './capture/freeze-obsidian-time.ts';
export type {
  FreezePageForCaptureOptions,
  FrozenPage
} from './capture/freeze-page-for-capture.ts';
export { freezePageForCapture } from './capture/freeze-page-for-capture.ts';
export type {
  HiddenCaret,
  HideCaretOptions
} from './capture/hide-caret.ts';
export { hideCaret } from './capture/hide-caret.ts';
export type { HideVaultNameOptions } from './capture/hide-vault-name.ts';
export { hideVaultName } from './capture/hide-vault-name.ts';
export type {
  ComputeLabelBandParams,
  LabelBandGeometry,
  LabelCaptionMeasurement,
  LabelScreenshotOptions,
  MeasureLabelCaptionParams
} from './capture/label-screenshot.ts';
export {
  buildLabelSvg,
  computeLabelBand,
  escapeSvgText,
  labelScreenshot,
  measureLabelCaption
} from './capture/label-screenshot.ts';
export type {
  BuildStatusBarBandFailureMessageParams,
  PaintOutStatusBarOptions,
  ResolveStatusBarBandParams,
  StatusBarBandColor,
  StatusBarBandVerdict
} from './capture/paint-out-status-bar.ts';
export {
  buildStatusBarBandFailureMessage,
  DEFAULT_STATUS_BAR_EDGE_MARGIN_IN_PIXELS,
  DEFAULT_STATUS_BAR_SAMPLE_INSET_IN_PIXELS,
  paintOutStatusBar,
  resolveStatusBarBand
} from './capture/paint-out-status-bar.ts';
export type {
  PinnedWindowFocus,
  PinWindowFocusOptions
} from './capture/pin-window-focus.ts';
export { pinWindowFocus } from './capture/pin-window-focus.ts';
export type {
  BaselineArtifactPaths,
  BaselineComparisonOptions,
  BuildBaselineMismatchMessageParams,
  CheckIsBaselineUpdateEnabledParams,
  CropRegion,
  DiffScreenshotsParams,
  ElementBox,
  ResolveElementCropRegionParams,
  ScreenshotBaselineMismatchErrorConstructorParams,
  ScreenshotDiffMatch,
  ScreenshotDiffSizeMismatch,
  ScreenshotDiffVerdict
} from './capture/screenshot-baseline-options.ts';
export {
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
} from './capture/screenshot-baseline-options.ts';
export type {
  AssertObsidianScreenshotMatchesBaselineParams,
  CompareScreenshotWithBaselineParams,
  CompareScreenshotWithBaselineSharedOptions,
  ScreenshotBaselineResult
} from './capture/screenshot-baseline.ts';
export {
  assertObsidianScreenshotMatchesBaseline,
  compareScreenshotWithBaseline
} from './capture/screenshot-baseline.ts';
export type {
  PageNotSettledErrorConstructorParams,
  PageSettleState,
  SettleOptions
} from './capture/settle-options.ts';
export {
  DEFAULT_SETTLE_QUIET_IN_MILLISECONDS,
  DEFAULT_SETTLE_TIMEOUT_IN_MILLISECONDS,
  PageNotSettledError
} from './capture/settle-options.ts';
export type { WaitForSettledPageOptions } from './capture/wait-for-settled-page.ts';
export { waitForSettledPage } from './capture/wait-for-settled-page.ts';
export type { CdpCommandTimeoutErrorConstructorParams } from './desktop/cdp-command-timeout-error.ts';
export { CdpCommandTimeoutError } from './desktop/cdp-command-timeout-error.ts';
export type {
  AsarFallback,
  AsarFallbackTier,
  ResolveAsarFallbackParams
} from './desktop/compatibility/asar-fallback-detection.ts';
export { resolveAsarFallback } from './desktop/compatibility/asar-fallback-detection.ts';
export type {
  ElectronCompatibility,
  ElectronCompatibilityTier,
  ResolveElectronCompatibilityParams
} from './desktop/compatibility/electron-compatibility.ts';
export { resolveElectronCompatibility } from './desktop/compatibility/electron-compatibility.ts';
export type { IncompatibleInstallerVersionErrorConstructorParams } from './desktop/compatibility/incompatible-installer-version-error.ts';
export { IncompatibleInstallerVersionError } from './desktop/compatibility/incompatible-installer-version-error.ts';
export type {
  InstallerCompatibility,
  InstallerCompatibilityTier,
  ResolveInstallerCompatibilityParams
} from './desktop/compatibility/installer-compatibility.ts';
export { resolveInstallerCompatibility } from './desktop/compatibility/installer-compatibility.ts';
export { RendererFailedToInitializeError } from './desktop/compatibility/renderer-failed-to-initialize-error.ts';
export type { SilentAsarFallbackErrorConstructorParams } from './desktop/compatibility/silent-asar-fallback-error.ts';
export { SilentAsarFallbackError } from './desktop/compatibility/silent-asar-fallback-error.ts';
export type { ConfigDirectoryFallbackErrorConstructorParams } from './desktop/config-directory-fallback-error.ts';
export { ConfigDirectoryFallbackError } from './desktop/config-directory-fallback-error.ts';
export {
  assertValidConfigDirectory,
  DEFAULT_CONFIG_DIRECTORY
} from './desktop/config-directory.ts';
export type {
  CdpConnection,
  ConnectToCdpOptions
} from './desktop/connect-to-cdp.ts';
export { connectToCdp } from './desktop/connect-to-cdp.ts';
export type {
  BuildMobileLayoutTimeoutMessageParams,
  DescribeMobileLayoutPendingParams,
  MobileLayoutPageState,
  MobileLayoutTimeoutErrorConstructorParams,
  MobileLayoutViewport,
  MobileLayoutViewportOptions,
  ResolveMobileLayoutViewportOptions,
  WaitForMobileLayoutStateParams
} from './desktop/mobile-layout-options.ts';
export {
  DEFAULT_MOBILE_LAYOUT_TIMEOUT_IN_MILLISECONDS,
  DEFAULT_MOBILE_LAYOUT_VIEWPORT,
  MobileLayoutTimeoutError
} from './desktop/mobile-layout-options.ts';
export type {
  DisableMobileLayoutOptions,
  EnableMobileLayoutOptions,
  WithMobileLayoutParams
} from './desktop/mobile-layout.ts';
export {
  disableMobileLayout,
  enableMobileLayout,
  withMobileLayout
} from './desktop/mobile-layout.ts';
export type { OwnedInstanceExitedErrorConstructorParams } from './desktop/owned-instance/owned-instance-exited-error.ts';
export { OwnedInstanceExitedError } from './desktop/owned-instance/owned-instance-exited-error.ts';
export type {
  PersistentProfileInUseErrorConstructorParams,
  PersistentProfileLock
} from './desktop/owned-instance/persistent-profile.ts';
export { PersistentProfileInUseError } from './desktop/owned-instance/persistent-profile.ts';
export type { WithoutFocusEmulationParams } from './desktop/page-focus.ts';
export { withoutFocusEmulation } from './desktop/page-focus.ts';
export type {
  DesktopCdpTransportConfig,
  OwnedInstanceAsar,
  OwnedInstanceConfig,
  OwnedInstanceEndpoint
} from './desktop/transport-desktop-cdp.ts';
export { DesktopCdpTransport } from './desktop/transport-desktop-cdp.ts';
export type {
  ObsidianRuntimeVersions,
  ObsidianVersionChangelogUrls,
  ObsidianVersionDownloads,
  ObsidianVersionMetadata
} from './desktop/versions/obsidian-metadata.ts';
export { getVersionMetadata } from './desktop/versions/obsidian-metadata.ts';
export {
  CATALYST_LATEST,
  PUBLIC_LATEST
} from './desktop/versions/obsidian-version.ts';
export type { RunObsidianVersionMatrixParams } from './desktop/versions/run-version-matrix.ts';
export { runObsidianVersionMatrix } from './desktop/versions/run-version-matrix.ts';
export type { ObsidianVersionMatrixEntry } from './desktop/versions/version-matrix.ts';
export { DEFAULT_OBSIDIAN_VERSION_SPECS } from './desktop/versions/version-matrix.ts';
export type { CollectedPromiseErrorConstructorParams } from './eval/collected-promise-error.ts';
export { CollectedPromiseError } from './eval/collected-promise-error.ts';
export type { EvalCapExceededErrorConstructorParams } from './eval/eval-cap-exceeded-error.ts';
export {
  EvalCapExceededError,
  isScriptTimeoutError
} from './eval/eval-cap-exceeded-error.ts';
export { DEFAULT_EVAL_CAP_IN_MILLISECONDS } from './eval/eval-cap.ts';
export type {
  ClickElementParams,
  ClickMouseParams,
  CommitCompositionParams,
  CommonArguments,
  ComposeIntoEditorParams,
  CreateNoteParams,
  DragMouseParams,
  EvalInObsidianParams,
  GenericObject,
  GetInMemoryClipboardOptions,
  HoverElementParams,
  InMemoryClipboard,
  IntegrationTestingFixtures,
  Lib,
  MouseButton,
  MousePoint,
  MoveMouseParams,
  OpenSettingsTabParams,
  PressKeyParams,
  SetCompositionParams,
  TypeIntoEditorParams,
  UnhoverElementParams,
  UseInMemoryClipboardOptions,
  UseVaultConfigParams,
  VaultConfigOverride,
  WaitUntilParams,
  WithVaultConfigParams
} from './eval/eval-in-obsidian.ts';
export { evalInObsidian } from './eval/eval-in-obsidian.ts';
export type { EvalResultLostErrorConstructorParams } from './eval/eval-result-lost-error.ts';
export { EvalResultLostError } from './eval/eval-result-lost-error.ts';
export type { PollInObsidianParams } from './eval/poll-in-obsidian.ts';
export { pollInObsidian } from './eval/poll-in-obsidian.ts';
export type {
  AssertLayoutParams,
  FindLayoutProblemsParams,
  LayoutAssertionErrorConstructorParams
} from './layout/assert-layout.ts';
export {
  assertLayout,
  findLayoutProblems,
  LayoutAssertionError
} from './layout/assert-layout.ts';
export type {
  FocusRingCheckOptions,
  LayoutCheckName,
  LayoutCheckOptions,
  LayoutCut,
  LayoutFinding,
  LayoutProblem,
  OverflowCheckOptions,
  TouchTargetCheckOptions
} from './layout/layout-options.ts';
export {
  DEFAULT_MAXIMUM_FOCUS_STOP_COUNT,
  DEFAULT_MINIMUM_TOUCH_SIZE_IN_PIXELS,
  DEFAULT_TOUCH_TARGET_SELECTOR,
  MAXIMUM_FINDINGS_PER_CHECK,
  MAXIMUM_FOCUS_STOP_COUNT
} from './layout/layout-options.ts';
export type {
  BuildFrontmatterResultParams,
  BuildJsonFileResultParams,
  BuildNoteResultParams,
  BuildOpenTabResultParams,
  BuildPluginDataResultParams,
  NoteExpectation,
  NoteStateResultParams,
  ObsidianVaultMatchers,
  ResolvedVaultMatcherTarget,
  VaultMatcherContext,
  VaultMatcherResult,
  VaultMatcherTarget
} from './matchers/vault-matchers.ts';
export {
  buildActiveFileResult,
  buildCommandResult,
  buildEditorTextResult,
  buildFileContainingResult,
  buildFileResult,
  buildFrontmatterResult,
  buildJsonFileResult,
  buildNoteResult,
  buildOpenTabResult,
  buildPluginDataResult,
  buildWorkspaceNodeResult,
  MAX_VAULT_MATCHER_PREVIEW_LENGTH,
  obsidianVaultMatchers,
  resolveVaultMatcherTarget
} from './matchers/vault-matchers.ts';
export type {
  ReadCommandStateParams,
  ReadNoteStateParams,
  ReadPluginDataStateParams,
  VaultActiveFileState,
  VaultCommandState,
  VaultEditorState,
  VaultFileState,
  VaultNoteParts,
  VaultNoteState,
  VaultPluginDataState,
  VaultStateReadTarget,
  VaultTabState,
  VaultWorkspaceNode
} from './matchers/vault-state.ts';
export {
  MAX_VAULT_STATE_LISTED_ENTRY_COUNT,
  readActiveFileState,
  readCommandState,
  readEditorState,
  readNoteState,
  readPluginDataState,
  readTabsState,
  readWorkspaceState
} from './matchers/vault-state.ts';
export type {
  ClearFixturesOptions,
  FixtureKey,
  GetFixtureParams
} from './namespace/fixtures.ts';
export {
  clearFixtures,
  getFixture
} from './namespace/fixtures.ts';
export type { LibResolver } from './namespace/lib-registry.ts';
export { registerLibResolver } from './namespace/lib-registry.ts';
export type { OpenObsidianSettingsTabParams } from './namespace/open-obsidian-settings-tab.ts';
export { openObsidianSettingsTab } from './namespace/open-obsidian-settings-tab.ts';
export type {
  IstanbulBranchMapping,
  IstanbulCoverageMapData,
  IstanbulFileCoverageData,
  IstanbulFunctionMapping,
  IstanbulPosition,
  IstanbulRange
} from './plugin-coverage/merge-istanbul-coverage.ts';
export { mergeIstanbulCoverage } from './plugin-coverage/merge-istanbul-coverage.ts';
export type {
  BuildRawPluginCoverageFileNameParams,
  CoverageRange,
  FileSourceMapReference,
  FunctionCoverage,
  InlineSourceMapReference,
  PluginCoverageSettings,
  PluginCoverageSummary,
  PluginCoverageTotals,
  PluginCoverageTransportOptions,
  PluginScriptCoverage,
  PreciseCoverageEntry,
  RawPluginCoverage,
  ResolvePluginCoverageSettingsParams,
  SourceMapReference
} from './plugin-coverage/plugin-coverage-options.ts';
export {
  buildRawPluginCoverageFileName,
  checkIsPluginScriptUrl,
  checkIsProjectSource,
  DEFAULT_PLUGIN_COVERAGE_DIRECTORY,
  findBundleOffset,
  getPluginIdFromScriptUrl,
  parseRawPluginCoverage,
  PLUGIN_COVERAGE_ENVIRONMENT_VARIABLE_NAME,
  PRECISE_COVERAGE_PARAMS,
  RAW_PLUGIN_COVERAGE_DIRECTORY_NAME,
  RAW_PLUGIN_COVERAGE_VERSION,
  readPreciseCoverageEntries,
  resolvePluginCoverageSettings,
  resolveSourceMapReference,
  stripSourceMappingComment
} from './plugin-coverage/plugin-coverage-options.ts';
export type {
  GeneratePluginCoverageReportParams,
  MergeCoverageReportsParams
} from './plugin-coverage/plugin-coverage-report.ts';
export {
  clearPluginCoverageTakes,
  DEFAULT_COVERAGE_REPORTERS,
  generatePluginCoverageReport,
  mergeCoverageReports
} from './plugin-coverage/plugin-coverage-report.ts';
export type { TakePluginCoverageOptions } from './plugin-coverage/take-plugin-coverage.ts';
export { takePluginCoverage } from './plugin-coverage/take-plugin-coverage.ts';
export { DesktopOnlyPluginSkipError } from './plugin/desktop-only-plugin-skip-error.ts';
export type {
  DetectPluginUnloadLeakParams,
  PluginLifecycleTarget,
  PluginUnloadLeakResult,
  ReloadPluginParams,
  ReloadPluginResult
} from './plugin/plugin-lifecycle.ts';
export {
  detectPluginUnloadLeak,
  reloadPlugin
} from './plugin/plugin-lifecycle.ts';
export type { StaleBuildErrorConstructorParams } from './plugin/stale-build-error.ts';
export { StaleBuildError } from './plugin/stale-build-error.ts';
export type {
  ContextArguments,
  ContextOf
} from './transport/context-id.ts';
export { ContextId } from './transport/context-id.ts';
export type {
  SetupErrorResolver,
  TestSignalResolver,
  TransportOptionsResolver,
  VaultPathResolver
} from './transport/context-provider.ts';
export {
  setSetupErrorResolver,
  setTestSignalResolver,
  setTransportOptionsResolver,
  setVaultPathResolver
} from './transport/context-provider.ts';
export type { IntegrationSetupFailedErrorConstructorParams } from './transport/integration-setup-failed-error.ts';
export { IntegrationSetupFailedError } from './transport/integration-setup-failed-error.ts';
export { createTransportFromOptions } from './transport/transport-factory.ts';
export type {
  ObsidianAndroidAppiumTransportOptions,
  ObsidianCdpTransportOptions,
  ObsidianTransportOptions
} from './transport/transport-options.ts';
export { checkIsMobileTransport } from './transport/transport-options.ts';
export type {
  ConsoleCaptureHandle,
  ObsidianTransport,
  ScreencastRecording,
  SetPageFocusEmulationParams,
  SetViewportOverrideParams,
  StartScreencastParams,
  TransportEvalOptions
} from './transport/transport.ts';
export type {
  AppConfigRestore,
  GetAppConfigParams,
  SetAppConfigParams,
  WithAppConfigParams
} from './vault/app-config.ts';
export {
  getAppConfig,
  restoreAppConfig,
  setAppConfig,
  withAppConfig
} from './vault/app-config.ts';
export type {
  BootstrapDemoVaultPluginsParams,
  BootstrapDemoVaultPluginsResult,
  BuildDemoVaultPopulateAsyncParams,
  InstalledPluginInfo
} from './vault/demo-vault/demo-vault-bootstrap.ts';
export {
  bootstrapDemoVaultPlugins,
  buildDemoVaultPopulateAsync
} from './vault/demo-vault/demo-vault-bootstrap.ts';
export type {
  BuildDemoVaultPopulateParams,
  InjectPluginParams,
  ResolveInjectedPluginStaleReasonParams,
  ResolveMissingInjectedPluginsParams
} from './vault/demo-vault/demo-vault-populate.ts';
export {
  buildDemoVaultPopulate,
  resolveInjectedPluginStaleReason,
  resolveMissingInjectedPlugins
} from './vault/demo-vault/demo-vault-populate.ts';
export type { ReadDemoVaultTreeParams } from './vault/demo-vault/demo-vault-tree.ts';
export { readDemoVaultTree } from './vault/demo-vault/demo-vault-tree.ts';
export type { GenerateLargeVaultParams } from './vault/large-vault-generator.ts';
export { generateLargeVault } from './vault/large-vault-generator.ts';
export type {
  PopulateFileContent,
  PopulateFilesParams,
  TemporaryVaultConstructorOptions
} from './vault/temporary-vault.ts';
export { TemporaryVault } from './vault/temporary-vault.ts';
export {
  registerVault,
  unregisterVault
} from './vault/vault-registry.ts';
