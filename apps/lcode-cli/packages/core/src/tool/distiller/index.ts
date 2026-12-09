export {
  stripAnsiAndSpinnerNoise,
  truncateUtf8AndCloseCodeFences,
} from "./ansi-clean.js";
export {
  foldBuildAndPackageProgressLines,
  foldTurboCachedReplayBlocks,
  type BuildLogFoldResult,
} from "./build-log-distiller.js";
export {
  foldGeneratedGitDiffSections,
  isGeneratedOrLockfileDiffPath,
} from "./git-diff-distiller.js";
export {
  distillCommandOutput,
  type DistillCommandOutputOptions,
  type DistillCommandOutputResult,
} from "./test-log-distiller.js";
