import { LCODE_SKILL_CREATOR_ID, type SkillSummary } from "@lcode/shared";
import type { CreateTaskOptions } from "@/features/app-shell/layout/types.js";
import { buildSkillMentionMarkdown } from "@/features/composer/mentions/mentionMarkdown.js";

export function skillCreatorMention(
  skills: readonly SkillSummary[],
): NonNullable<CreateTaskOptions["initialPromptMention"]> {
  const creators = skills.filter((skill) => skill.enabled && skill.name === "skill-creator");
  const official = creators.find(
    (skill) => skill.scope === "plugin" && skill.pluginId === LCODE_SKILL_CREATOR_ID,
  );
  const creator = official ?? creators[0];
  // 运行时按名称解析技能，只有路径仍会被个人同名技能截获。官方创建器使用插件限定名。
  const name = official ? "skill-creator:skill-creator" : "skill-creator";
  return {
    id: `skill:${creator?.id ?? name}`,
    category: "skills",
    label: name,
    value: name,
    markdown: buildSkillMentionMarkdown(name, creator?.path),
    ...(creator?.description ? { description: creator.description } : {}),
    ...(creator ? { data: { path: creator.path, scope: creator.scope } } : {}),
  };
}

export function skillCreatorTarget(
  target: {
    workspacePath?: string | null;
    workspaceIdentity?: string;
    localProjectId?: string;
    remoteSessionId?: string;
  },
  resolution: { rpcReady: boolean; isRemoteTarget: boolean; remoteSessionId: string | null },
): Pick<CreateTaskOptions, "expectedWorkspaceKey" | "targetWorkspace"> | null {
  const { workspacePath, localProjectId, remoteSessionId } = target;
  const workspaceIdentity = target.workspaceIdentity?.trim() || undefined;
  if (!workspacePath || !resolution.rpcReady) return null;
  if (resolution.isRemoteTarget && (!workspaceIdentity || !resolution.remoteSessionId)) return null;
  if (remoteSessionId && remoteSessionId !== resolution.remoteSessionId) return null;
  // 设置选择的工作区可能不是当前焦点，回退到焦点会把另一台主机的创建器引用写到错误的草稿。
  return {
    targetWorkspace: { workspacePath, workspaceIdentity, localProjectId },
    expectedWorkspaceKey: workspaceIdentity || workspacePath,
  };
}
