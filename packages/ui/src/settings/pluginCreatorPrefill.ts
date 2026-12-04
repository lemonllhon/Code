import {
  canonicalizeLCodePluginId,
  LCODE_PLUGIN_CREATOR_ID,
  type SkillSummary,
} from "@lcode/shared";
import type { CreateTaskOptions } from "@/app-shell/types.js";
import { buildSkillMentionMarkdown } from "@/mentions/mentionMarkdown.js";

const PLUGIN_CREATOR_SKILL = "plugin-creator";

function buildPluginCreatorPrefill(skills: readonly SkillSummary[]): CreateTaskOptions {
  // 创建入口只信任官方来源，不让用户目录或同名市场技能截获这项产品动作。
  // 修复依据：Lemon 内置创建器规范身份已升级为 `plugin-creator@lcode-plugins-official`，
  // 此前硬编码历史身份 `plugin-creator@zcode-plugins-official` 导致创建器已启用却恒报不可用；
  // 统一经 canonicalizeLCodePluginId 兼容新旧官方身份，同时隔离第三方同名插件。
  const skill = skills.find(
    (entry) =>
      entry.name === PLUGIN_CREATOR_SKILL &&
      Boolean(
        entry.pluginId && canonicalizeLCodePluginId(entry.pluginId) === LCODE_PLUGIN_CREATOR_ID,
      ) &&
      entry.scope === "plugin" &&
      entry.enabled &&
      entry.path.trim(),
  );
  if (!skill) throw new Error("plugin_creator_unavailable");
  const markdown = buildSkillMentionMarkdown(skill.name, skill.path);
  return {
    initialPrompt: `${markdown} `,
    initialPromptMention: {
      id: `skill:${skill.id}`,
      category: "skills",
      label: skill.name,
      value: skill.name,
      markdown,
      description: skill.description,
      data: { path: skill.path, scope: skill.scope },
    },
  };
}

export async function loadPluginCreatorPrefill(
  loadSkills: () => Promise<{ skills: SkillSummary[] }>,
  isCurrent: () => boolean,
): Promise<CreateTaskOptions | null> {
  const result = await loadSkills();
  return isCurrent() ? buildPluginCreatorPrefill(result.skills) : null;
}
