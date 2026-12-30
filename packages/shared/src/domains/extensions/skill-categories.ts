import { z } from "zod";
import { SKILL_ENABLED_MODES } from "./skill-usage-mode.js";
import { skillMarkdownBytes, MAX_SKILL_MARKDOWN_BYTES } from "./skill-category-content.js";
import { shouldWalkSkillDirectoryEntry } from "./skill-scan-policy.js";

/** 同一组名称供设置页展示和 Host 的保留名校验使用，不进入 Agent 技能目录。 */
export const SKILL_CATEGORY_LABELS = {
  development: { "zh-CN": "开发与调试", "en-US": "Development & debugging" },
  verification: { "zh-CN": "测试与验收", "en-US": "Testing & verification" },
  planning: { "zh-CN": "规划与协作", "en-US": "Planning & collaboration" },
  automation: { "zh-CN": "浏览器与电脑", "en-US": "Browser & computer" },
  documents: { "zh-CN": "文档与写作", "en-US": "Documents & writing" },
  media: { "zh-CN": "设计与媒体", "en-US": "Design & media" },
  extensions: { "zh-CN": "技能与扩展", "en-US": "Skills & extensions" },
  guide: { "zh-CN": "LCode 指南", "en-US": "LCode guide" },
  uncategorized: { "zh-CN": "未分类", "en-US": "Uncategorized" },
} as const;

export type SkillBuiltinCategoryId = keyof typeof SKILL_CATEGORY_LABELS;
export const SKILL_BUILTIN_CATEGORY_IDS = Object.keys(
  SKILL_CATEGORY_LABELS,
) as SkillBuiltinCategoryId[];

const presets: Record<SkillBuiltinCategoryId, readonly string[]> = {
  development: [
    "ponytail",
    "android-dev",
    "ios-dev",
    "systematic-debugging",
    "vercel-react-best-practices",
    "electron",
    "using-git-worktrees",
    "openai-docs",
    "error-handling",
    "speed-up-perf",
    "dep-refs",
    "architecture-governance",
    "session-projection",
    "upstream-absorption",
  ],
  verification: [
    "verifiable-delivery",
    "web-gui-tester",
    "verification-before-completion",
    "test-driven-development",
    "requesting-code-review",
    "receiving-code-review",
    "code-review",
    "test-reliability",
    "public-content-check",
    "dogfood",
  ],
  planning: [
    "dynamic-workflows",
    "brainstorming",
    "dispatching-parallel-agents",
    "executing-plans",
    "finishing-a-development-branch",
    "subagent-driven-development",
    "using-superpowers",
    "writing-plans",
    "feature-boundary-planner",
    "lead",
    "swarm",
  ],
  automation: ["control-browser", "computer-use", "agent-browser", "browser-use", "playwright"],
  documents: [
    "caveman",
    "docx",
    "pdf",
    "pptx",
    "xlsx",
    "documents",
    "spreadsheets",
    "presentations",
    "excel-live-control",
    "alma-send-file",
  ],
  media: ["video-studio", "imagegen", "visualize", "ui-design-and-responsive", "ai-elements"],
  extensions: [
    "skill-creator",
    "skill-installer",
    "plugin-creator",
    "writing-skills",
    "template-creator",
    "agent-experience",
  ],
  guide: [
    "lcode-configuration-guide",
    "diagnosing-lcode-skills",
    "diagnosing-lcode-plugins",
    "diagnosing-lcode-mcp",
    "diagnosing-lcode-commands",
    "diagnosing-lcode-hooks",
  ],
  uncategorized: [],
};
const presetByName = new Map(
  SKILL_BUILTIN_CATEGORY_IDS.flatMap((id) => presets[id].map((name) => [name, id] as const)),
);

const nameKey = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const reserved = new Set(
  [
    "全部",
    "全部分类",
    "自动归类",
    "新建分类",
    "All",
    "All categories",
    "Automatic",
    "New category",
    ...Object.values(SKILL_CATEGORY_LABELS).flatMap((item) => Object.values(item)),
  ].map(nameKey),
);

export function isSkillCategoryNameTaken(
  name: string,
  custom: readonly SkillCategory[],
  exceptId?: string,
): boolean {
  const key = nameKey(name);
  return (
    reserved.has(key) || custom.some((item) => item.id !== exceptId && nameKey(item.name) === key)
  );
}
export function resolveSkillCategoryId(
  skill: { name: string; categoryId?: string },
  custom: readonly SkillCategory[],
): string {
  const choice = skill.categoryId;
  if (
    choice &&
    (SKILL_BUILTIN_CATEGORY_IDS.some((id) => id === choice) ||
      custom.some((item) => item.id === choice))
  )
    return choice;
  const name = skill.name.trim().toLowerCase();
  return presetByName.get(name) ?? (name.startsWith("chatcut-") ? "media" : "uncategorized");
}

const customId = z.string().regex(/^custom:[A-Za-z0-9_-]{1,80}$/u);
const selectedId = z.union([customId, z.enum(SKILL_BUILTIN_CATEGORY_IDS)]).nullable();
const singleLine = z
  .string()
  .regex(/^[^\p{Cc}\u2028\u2029]+$/u)
  .trim()
  .min(1);
export const skillCategoryNameSchema = singleLine.max(32).refine((value) => !/\p{Cf}/u.test(value));
export const skillCategorySkillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .refine(
    (name) =>
      shouldWalkSkillDirectoryEntry(name) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(name),
  );

const categorySchema = z.object({ id: customId, name: skillCategoryNameSchema }).strict();
export type SkillCategory = z.infer<typeof categorySchema>;
export const skillCategoryStateSchema = z
  .object({
    revision: z.number().int().nonnegative().safe(),
    custom: z.array(categorySchema).max(64),
  })
  .strict()
  .refine(
    ({ custom }) =>
      new Set(custom.map((item) => item.id)).size === custom.length &&
      custom.every(({ id, name }) => !isSkillCategoryNameTaken(name, custom, id)),
  );
export type SkillCategoryState = z.infer<typeof skillCategoryStateSchema>;

export const skillCategoryActionSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("create"), name: skillCategoryNameSchema }).strict(),
    z.object({ type: z.literal("rename"), id: customId, name: skillCategoryNameSchema }).strict(),
    z.object({ type: z.literal("delete"), id: customId }).strict(),
    z
      .object({
        type: z.literal("assign"),
        skillId: z.string().min(1).max(32768),
        categoryId: selectedId,
      })
      .strict(),
    z
      .object({
        type: z.literal("createSkill"),
        scope: z.enum(["workspace", "user"]),
        name: skillCategorySkillNameSchema,
        description: singleLine.max(1024),
        body: z
          .string()
          .min(1)
          .max(65536)
          .refine((value) => Boolean(value.trim()) && !value.includes("\0")),
        mode: z.enum(SKILL_ENABLED_MODES),
        categoryId: selectedId,
        newCategoryName: skillCategoryNameSchema.optional(),
      })
      .strict(),
  ])
  .refine(
    (action) =>
      action.type !== "createSkill" ||
      ((!action.newCategoryName || action.categoryId === null) &&
        skillMarkdownBytes(action) <= MAX_SKILL_MARKDOWN_BYTES),
  );
export type SkillCategoryAction = z.infer<typeof skillCategoryActionSchema>;
export interface SkillCategoryRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  expectedRevision: number;
  action: SkillCategoryAction;
}
export interface SkillCategoryResult {
  revision: number;
  categoryId?: string;
  skillId?: string;
}
