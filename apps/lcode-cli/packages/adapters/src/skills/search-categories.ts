import { join } from "node:path";
import type { SkillMetadata } from "@lcode/contracts";
import {
  resolveSkillCategoryId,
  SKILL_BUILTIN_CATEGORY_IDS,
  SKILL_CATEGORY_LABELS,
} from "@lcode/shared";
import {
  readSkillCategoryStore,
  skillCategoryAssignmentKey,
  SKILL_CATEGORY_FILENAME,
} from "@lcode/shared/node";
import { resolveSkillHome, type SkillRootResolutionOptions } from "./roots.js";

interface CategoryOptions extends SkillRootResolutionOptions {
  workspaceIdentity?: string;
  skipUserConfig?: boolean;
}

/** 检索专用的临时目录。普通发现和显式加载不读取该文件，分类不改变技能的调用策略。 */
export async function attachSearchCategories(
  skills: SkillMetadata[],
  workspacePath: string,
  options: CategoryOptions,
): Promise<void> {
  const demand = skills.filter((skill) => skill.policy?.onDemand === true);
  if (!demand.length) return;
  // 无权读取或配置损坏时保留内置分类和按技能名/说明检索的能力，不回退到其他资料根。
  const store = options.skipUserConfig
    ? undefined
    : await readSkillCategoryStore(
        join(resolveSkillHome(options), ".lcode", "cli", SKILL_CATEGORY_FILENAME),
      ).catch(() => undefined);
  const custom = store?.custom ?? [];
  const labels = new Map<string, readonly string[]>(
    SKILL_BUILTIN_CATEGORY_IDS.map((id) => [
      id,
      id === "uncategorized" ? [] : Object.values(SKILL_CATEGORY_LABELS[id]),
    ]),
  );
  for (const category of custom) labels.set(category.id, [category.name]);
  const workspace = { workspacePath, workspaceIdentity: options.workspaceIdentity };
  for (const skill of demand) {
    const scope =
      skill.source === "plugin" ? "plugin" : skill.scope === "project" ? "workspace" : "user";
    const categoryId =
      store?.assignments[
        skillCategoryAssignmentKey(workspace, {
          name: skill.name,
          path: skill.path,
          pluginId: skill.pluginId,
          scope,
        })
      ];
    skill.searchCategories =
      labels.get(resolveSkillCategoryId({ name: skill.name, categoryId }, custom)) ?? [];
  }
}
