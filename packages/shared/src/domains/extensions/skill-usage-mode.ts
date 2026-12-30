import { z } from "zod";

export const SKILL_ENABLED_MODES = ["auto", "on-demand", "manual"] as const;
export type EnabledSkillUsageMode = (typeof SKILL_ENABLED_MODES)[number];
export const SKILL_USAGE_MODES = [...SKILL_ENABLED_MODES, "disabled"] as const;
export const skillUsageModeSchema = z.enum(SKILL_USAGE_MODES);
export type SkillUsageMode = z.infer<typeof skillUsageModeSchema>;

export const SKILL_MODE_HEADERS: Record<EnabledSkillUsageMode, string> = {
  auto: "",
  "on-demand": "lcode-usage-mode: on-demand\n",
  manual: "disable-model-invocation: true\n",
};

// Host 和 CLI 使用不同的 YAML 读取器。只认顶层标量，手动声明优先于按需声明。
export function declaredSkillUsageMode(frontmatter: string | null): EnabledSkillUsageMode {
  if (!frontmatter) return "auto";
  if (
    /^disable-model-invocation[ \t]*:[ \t]+(?:true|True|TRUE)(?:[ \t]+#.*)?[ \t]*$/mu.test(
      frontmatter,
    )
  )
    return "manual";
  return /^lcode-usage-mode[ \t]*:[ \t]+on-demand(?:[ \t]+#.*)?[ \t]*$/mu.test(frontmatter)
    ? "on-demand"
    : "auto";
}
