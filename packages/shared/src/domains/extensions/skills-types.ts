import { z } from "zod";
import type { ExtensionSecurityReport } from "./extension-security-scan-types.js";
import type { SkillUsageRoiMetrics } from "./extensionRoiAndHealth.js";
export * from "./extensionRoiAndHealth.js";
export * from "./skill-conflict-policy.js";
export * from "./skill-categories.js";
export * from "./skill-category-content.js";

export const SKILL_USAGE_MODES = ["auto", "manual", "disabled"] as const;
export const skillUsageModeSchema = z.enum(SKILL_USAGE_MODES);
export type SkillUsageMode = z.infer<typeof skillUsageModeSchema>;

interface SkillModeOverride {
  mode?: SkillUsageMode;
  enable?: boolean;
}

export function resolveSkillModeOverride(override?: SkillModeOverride): SkillUsageMode | undefined {
  if (override?.mode !== undefined) return override.mode;
  if (override?.enable !== undefined) return override.enable ? "auto" : "disabled";
  return undefined;
}

export function resolveSkillUsageMode(override?: SkillModeOverride): SkillUsageMode {
  return resolveSkillModeOverride(override) ?? "auto";
}

// Host 和 CLI 使用不同的 YAML 读取器。仅匹配顶层布尔值，避免把嵌套示例或字符串当作调用声明。
export function declaredSkillUsageMode(frontmatter: string | null): "manual" | "auto" {
  return frontmatter &&
    /^disable-model-invocation[ \t]*:[ \t]+(?:true|True|TRUE)(?:[ \t]+#.*)?[ \t]*$/mu.test(
      frontmatter,
    )
    ? "manual"
    : "auto";
}

export type SkillScope = "workspace" | "user" | "plugin";

export interface SkillMetadata {
  slug?: string;
  version?: string;
  ownerId?: string;
  publishedAt?: number;
}

export interface SkillSummary {
  /** Host 个人分类覆盖，缺省时由展示层推导，独立于使用模式。 */
  categoryId?: string;
  id: string;
  name: string;
  description: string;
  body: string;
  path: string;
  /**
   * 发现阶段命中的原始 SKILL.md 路径（未经 realpath 解析）。
   * 软链导入的技能里 `path` 是 realpath 后的目标文件，`sourcePath` 才指向 `~/.lcode/skills/<name>` 下的链接本体，
   * 删除时必须用它才能只删链接、不动目标。普通技能与 `path` 相同。
   */
  sourcePath?: string;
  scope: SkillScope;
  enabled: boolean;
  /** 旧 payload 缺省时由 enabled 推导；manual 的 enabled 仍为 true。 */
  mode?: SkillUsageMode;
  /** plugin scope 时为来源插件名；其它 scope 留空。 */
  pluginName?: string;
  /** plugin scope 时为来源插件完整 ID（name@marketplace）；旧 payload 可缺省。 */
  pluginId?: string;
  metadata?: SkillMetadata;
  /** Host 零网络静态安全扫描结果（只读派生，不落盘）。 */
  securityReport?: ExtensionSecurityReport;
  /** Host 只读本地 SQLite 派生技能 ROI 指标（显式调用/读取次数与提示词 token 开销）。 */
  roi?: SkillUsageRoiMetrics;
}

export interface SkillsCapability {
  userScopeAvailable: boolean;
  userScopeReason?: "desktop_only";
}

export type SkillDiagnosticSeverity = "warning" | "error";

/** 与 lcode-cli `SkillDiagnosticCode` 同步。变动时一并改 apps/lcode-cli/packages/contracts/src/skills/index.ts。 */
export type SkillDiagnosticCode =
  | "skill_root_not_found"
  | "skill_scan_failed"
  | "skill_read_failed"
  | "skill_missing_frontmatter"
  | "skill_invalid_frontmatter"
  | "skill_missing_name"
  | "skill_invalid_name"
  | "skill_missing_description"
  | "skill_description_too_long"
  | "skill_unknown_frontmatter"
  | "skill_duplicate_name"
  | "skill_too_large"
  | "skill_not_found";

export interface SkillDiagnostic {
  code: SkillDiagnosticCode;
  severity: SkillDiagnosticSeverity;
  message: string;
  path?: string;
  skillName?: string;
}

export interface SkillWatchTarget {
  path: string;
  recursive: boolean;
}

export interface SkillsListResult {
  categories?: import("./skill-categories.js").SkillCategoryState;
  skills: SkillSummary[];
  capability: SkillsCapability;
  diagnostics: SkillDiagnostic[];
  /** 目标 Host 解析出的技能目录与配置监听路径（目录未创建时退化到最近已存在父目录的非递归监听）。 */
  watchPaths?: SkillWatchTarget[];
}

export interface SkillsPromptContext {
  prompt: string;
  activatedSkillNames: string[];
}
