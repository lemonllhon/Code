import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import {
  isSkillCategoryNameTaken,
  SKILL_BUILTIN_CATEGORY_IDS,
  skillCategoryActionSchema,
  skillCategoryStateSchema,
  type SkillCategoryRequest,
  type SkillCategoryResult,
  type SkillCategoryState,
  type SkillSummary,
  type SkillsCapability,
} from "@lcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import {
  getUserCliSettingsDir,
  normalizeConfigFilePathKey,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import { createSkillFile } from "./createSkillFile.js";

type Workspace = Pick<SkillCategoryRequest, "workspacePath" | "workspaceIdentity">;
type CategoryStore = SkillCategoryState & { assignments: Record<string, string> };
const requestSchema = z
  .object({
    workspacePath: z.string().refine(isAbsolute),
    workspaceIdentity: z.string().optional(),
    expectedRevision: z.number().int().nonnegative().safe(),
    action: skillCategoryActionSchema,
  })
  .strict();
const assignmentsSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/u), z.string());

export function skillCategoryPath(): string {
  return join(getUserCliSettingsDir(), "skill-categories.json");
}

function assignmentKey(workspace: Workspace, skill: SkillSummary): string {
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

function checkCategory(store: SkillCategoryState, id: string) {
  if (
    !SKILL_BUILTIN_CATEGORY_IDS.some((item) => item === id) &&
    !store.custom.some((item) => item.id === id)
  ) {
    throw new Error("skillCategories.unknown");
  }
}

async function readStore(path: string): Promise<CategoryStore> {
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
  for (const id of new Set(Object.values(saved))) checkCategory(categories, id);
  return { ...categories, assignments: saved };
}

async function saveStore(path: string, store: CategoryStore) {
  store.revision += 1;
  skillCategoryStateSchema.parse({ revision: store.revision, custom: store.custom });
  await atomicWritePrivateTextFile(path, JSON.stringify(store, null, 2) + "\n");
}

export async function attachSkillCategories(
  workspace: Workspace,
  skills: SkillSummary[],
): Promise<SkillCategoryState | undefined> {
  // 偏好文件损坏仅关闭编辑，不能让原技能发现失败或把损坏内容当作空配置覆盖。
  const store = await readStore(skillCategoryPath()).catch(() => undefined);
  if (!store) return undefined;
  for (const skill of skills) {
    const id = store.assignments[assignmentKey(workspace, skill)];
    if (id) skill.categoryId = id;
  }
  return { revision: store.revision, custom: store.custom };
}

function setName(store: CategoryStore, name: string, id?: string): string {
  if (isSkillCategoryNameTaken(name, store.custom, id))
    throw new Error("skillCategories.duplicate");
  if (id) {
    const category = store.custom.find((item) => item.id === id);
    if (!category) throw new Error("skillCategories.unknown");
    category.name = name;
    return id;
  }
  if (store.custom.length >= 64) throw new Error("skillCategories.limit");
  const newId = `custom:${randomUUID()}`;
  store.custom.push({ id: newId, name });
  return newId;
}

function removeCategory(store: CategoryStore, id: string) {
  const index = store.custom.findIndex((item) => item.id === id);
  if (index < 0) throw new Error("skillCategories.unknown");
  store.custom.splice(index, 1);
  for (const [key, value] of Object.entries(store.assignments)) {
    if (value === id) delete store.assignments[key];
  }
}

export async function updateSkillCategories(
  params: SkillCategoryRequest,
  capability: SkillsCapability,
  discover: () => Promise<{ skills: SkillSummary[] }>,
): Promise<SkillCategoryResult> {
  const request = requestSchema.parse(params);
  const { action } = request;
  const path = skillCategoryPath();
  return withFileLock(path, async () => {
    const store = await readStore(path);
    if (request.expectedRevision !== store.revision) throw new Error("skillCategories.stale");
    const result: SkillCategoryResult = { revision: store.revision + 1 };
    let created: Awaited<ReturnType<typeof createSkillFile>> | undefined;
    try {
      if (action.type === "create" || action.type === "rename") {
        result.categoryId = setName(
          store,
          action.name,
          action.type === "rename" ? action.id : undefined,
        );
      } else if (action.type === "delete") {
        removeCategory(store, action.id);
      } else {
        const categoryId =
          action.type === "createSkill" && action.newCategoryName
            ? setName(store, action.newCategoryName)
            : action.categoryId;
        if (categoryId) checkCategory(store, categoryId);
        if (action.type === "createSkill") {
          if (action.scope === "user" && !capability.userScopeAvailable)
            throw new Error("skillCategories.userUnavailable");
          created = await createSkillFile(action, request.workspacePath);
        }
        // 新技能也走实际发现路径，确保归属和回执指向相同作用域下可见的技能。
        const { skills } = await discover();
        const skill =
          action.type === "assign"
            ? skills.find((item) => item.id === action.skillId)
            : skills.find(
                (item) =>
                  item.scope === action.scope &&
                  item.path === created?.path &&
                  item.name === action.name,
              );
        if (!skill && created && skills.some((item) => item.path === created?.path)) {
          // 工作区祖先也是资料根时，已有的工作树发现规则仍会把用户技能投影成项目技能。
          throw new Error("skillCategories.sharedRoot");
        }
        if (!skill) throw new Error("skillCategories.skillNotFound");
        // 外部移除技能可能留下旧模式覆盖，不能把用户选择的手动技能意外转成自动。
        if (action.type === "createSkill" && skill.mode !== action.mode) {
          throw new Error("skillCategories.modeConflict");
        }
        const key = assignmentKey(request, skill);
        result.skillId = skill.id;
        if (categoryId) {
          store.assignments[key] = categoryId;
          result.categoryId = categoryId;
        } else delete store.assignments[key];
      }
      await saveStore(path, store);
      return result;
    } catch (error) {
      await created?.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function clearSkillCategory(workspace: Workspace, skill: SkillSummary) {
  const path = skillCategoryPath();
  await withFileLock(path, async () => {
    const store = await readStore(path);
    const key = assignmentKey(workspace, skill);
    if (!store.assignments[key]) return;
    // 删除与重新创建可能来自两个窗口。锁内已出现的新文件及其归属应保留。
    try {
      await lstat(skill.sourcePath ?? skill.path);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    delete store.assignments[key];
    await saveStore(path, store);
  });
}
