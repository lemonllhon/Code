import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { z } from "zod";
import {
  SKILL_BUILTIN_CATEGORY_IDS,
  skillCategoryStateSchema,
  type SkillCategoryState,
  type SkillCategoryRequest,
} from "../domains/extensions/skill-categories.js";
import type { SkillSummary } from "../domains/extensions/skills-types.js";

export const SKILL_CATEGORY_FILENAME = "skill-categories.json";
type Workspace = Pick<SkillCategoryRequest, "workspacePath" | "workspaceIdentity">;
export type SkillCategoryStore = SkillCategoryState & { assignments: Record<string, string> };
const assignmentsSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/u), z.string());

/** 规范化配置中按文件路径索引的 key（统一 `/` 并在 Windows 统一盘符小写）。 */
export function normalizeConfigFilePathKey(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  return /^[A-Z]:\//.test(normalized)
    ? `${normalized[0]!.toLowerCase()}${normalized.slice(1)}`
    : normalized;
}

export function skillCategoryAssignmentKey(
  workspace: Workspace,
  skill: Pick<SkillSummary, "sourcePath" | "path" | "pluginId" | "scope" | "name">,
): string {
  const path = skill.sourcePath ?? skill.path;
  // 发现 ID 含插件缓存版本号。归属只用稳定插件 ID 和技能名，项目归属另含远端身份。
  const identity =
    skill.scope === "workspace"
      ? [
          workspace.workspaceIdentity?.trim() || workspace.workspacePath,
          normalizeConfigFilePathKey(relative(workspace.workspacePath, path)),
        ]
      : skill.scope === "plugin" && skill.pluginId
        ? [skill.pluginId, skill.name]
        : [normalizeConfigFilePathKey(path)];
  return createHash("sha256")
    .update(JSON.stringify([skill.scope, ...identity]))
    .digest("hex");
}

export function checkSkillCategory(store: SkillCategoryState, id: string) {
  if (
    !SKILL_BUILTIN_CATEGORY_IDS.some((item) => item === id) &&
    !store.custom.some((item) => item.id === id)
  ) {
    throw new Error("skillCategories.unknown");
  }
}

export async function readSkillCategoryStore(path: string): Promise<SkillCategoryStore> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { revision: 0, custom: [], assignments: {} };
    throw error;
  }
  const { assignments, ...state } = JSON.parse(raw);
  const categories = skillCategoryStateSchema.parse(state);
  const saved = assignmentsSchema.parse(assignments);
  for (const id of new Set(Object.values(saved))) checkSkillCategory(categories, id);
  return { ...categories, assignments: saved };
}
