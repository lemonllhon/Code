import { resolveSkillUsageMode, type SkillUsageMode } from "@lcode/shared";

interface EnableOverride {
  enable?: boolean;
  mode?: SkillUsageMode;
}

export function collectDisabledPaths(
  overrides: Record<string, EnableOverride> | undefined,
): string[] {
  if (!overrides) return [];
  return Object.entries(overrides)
    .filter(([, value]) => resolveSkillUsageMode(value) === "disabled")
    .map(([path]) => path);
}

export function collectManualPaths(
  overrides: Record<string, EnableOverride> | undefined,
): string[] {
  return Object.entries(overrides ?? {})
    .filter(([, value]) => resolveSkillUsageMode(value) === "manual")
    .map(([path]) => path);
}
