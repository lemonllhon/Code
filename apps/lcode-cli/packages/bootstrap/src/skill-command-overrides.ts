import { resolveSkillModeOverride, type SkillUsageMode } from "@lcode/shared";

interface EnableOverride {
  enable?: boolean;
  mode?: SkillUsageMode;
}

export function collectDisabledPaths(
  overrides: Record<string, EnableOverride> | undefined,
): string[] {
  return pathsForMode(overrides, "disabled");
}

export function collectManualPaths(
  overrides: Record<string, EnableOverride> | undefined,
): string[] {
  return pathsForMode(overrides, "manual");
}

export function collectOnDemandPaths(
  overrides: Record<string, EnableOverride> | undefined,
): string[] {
  return pathsForMode(overrides, "on-demand");
}

export function collectAutoPaths(overrides: Record<string, EnableOverride> | undefined): string[] {
  return pathsForMode(overrides, "auto");
}

function pathsForMode(
  overrides: Record<string, EnableOverride> | undefined,
  mode: SkillUsageMode,
): string[] {
  return Object.entries(overrides ?? {})
    .filter(([, value]) => resolveSkillModeOverride(value) === mode)
    .map(([path]) => path);
}
