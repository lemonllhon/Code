import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  buildProjectContextSnapshot,
  projectContextForDefinition,
  lcodeProjectPromptConfigParamsSchema,
  replaceRemoteWorkspaceIdentityPath,
  projectContextSnapshotSchema,
  lcodeWorkspaceRefSchema,
  projectMemberKey,
  resolveWorkspaceKey,
  supportsProjectCombinationRule,
  type ProjectContextSnapshot,
  type ProjectDefinition,
  type LCodeWorkspaceRef,
  type LCodeProjectPromptConfigParams,
  type LCodeProjectPromptConfigResult,
} from "@lcode/shared";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import { configRevision, requireRevision } from "./projectPromptConfig.js";

import { assertFrozenPromptScope, projectPromptOrigin } from "./projectPromptScope.js";

type Settings = Pick<ISettingService, "get" | "mutateProject">;
export const PROJECT_PROMPT_SETTINGS_CHANNEL = "project-prompt-settings";
export interface ProjectPromptSettingsRelay {
  combination(
    workspace: LCodeWorkspaceRef,
    request: LCodeProjectPromptConfigParams,
    frozen?: ProjectContextSnapshot,
  ): Promise<LCodeProjectPromptConfigResult>;
}
export function createProjectPromptSettingsRelay(
  settings: Settings,
  authority: string,
  authorizeSession?: (workspace: LCodeWorkspaceRef, sessionId: string) => Promise<void>,
): ProjectPromptSettingsRelay {
  return {
    async combination(input, command, snapshot) {
      const workspace = lcodeWorkspaceRefSchema.parse(input);
      const request = lcodeProjectPromptConfigParamsSchema.parse(command);
      const origin = projectPromptOrigin(workspace);
      const frozen =
        snapshot === undefined ? undefined : projectContextSnapshotSchema.parse(snapshot);
      if (
        !origin.workspaceIdentity ||
        replaceRemoteWorkspaceIdentityPath(origin.workspaceIdentity, "/") !== authority ||
        replaceRemoteWorkspaceIdentityPath(authority, origin.workspacePath) !==
          origin.workspaceIdentity
      )
        throw new Error("Configuration source device mismatch");
      if (authorizeSession) {
        if (!frozen) throw new Error("Frozen project scope unavailable");
        assertFrozenPromptScope(workspace, frozen);
      }
      // 远端工作集不是桌面授予的引用。按确切来源目录与项目 ID 查找，避免设备内跨目录读取。
      const scope = {
        workspacePath: origin.workspacePath,
        workspaceIdentity: origin.workspaceIdentity,
        workspaceKey: origin.workspaceIdentity,
        projectCombinationId:
          workspace.projectCombinationId ?? workspace.executionSetRef?.projectId,
      };
      await authorizeSession?.(
        { ...scope, remoteSessionId: workspace.remoteSessionId },
        request.sessionId,
      );
      return handleCombinationRule(settings, scope, request, undefined, frozen);
    },
  };
}
export async function handleCombinationRule(
  settings: Settings,
  workspace: LCodeWorkspaceRef,
  request: LCodeProjectPromptConfigParams,
  assertActive: () => void = () => {},
  frozen?: ProjectContextSnapshot,
): Promise<LCodeProjectPromptConfigResult> {
  if (request.target !== "combinationRule") throw new Error("Expected combination rule target");
  const read = async (accepted = frozen) => {
    const state = await settings.get();
    const context = buildProjectContextSnapshot(state, workspace);
    const projects: readonly ProjectDefinition[] =
      state.projectDefinitions?.projects ?? state.localProjects;
    const project = projects.find((p) => p.id === context?.projectId);
    if (!context || !project || project.archivedAt)
      throw new Error("Project definition unavailable");
    if (accepted) {
      const frozen = accepted;
      const sameMember = (
        member: ProjectContextSnapshot["members"][number],
        other: typeof member,
      ) =>
        member.memberId === other.memberId &&
        projectMemberKey(
          { path: member.sourcePath, source: member.source },
          frozen.origin.workspaceIdentity,
        ) ===
          projectMemberKey(
            { path: other.sourcePath, source: other.source },
            context.origin.workspaceIdentity,
          ) &&
        (member.source?.kind === "remote" ? member.source.deviceId : undefined) ===
          (other.source?.kind === "remote" ? other.source.deviceId : undefined);
      if (
        context.projectId !== frozen.projectId ||
        resolveWorkspaceKey(context.origin) !== resolveWorkspaceKey(frozen.origin) ||
        context.members.length !== frozen.members.length ||
        !context.members.every((member) =>
          frozen.members.some((other) => sameMember(other, member)),
        )
      )
        throw new Error("Frozen project member scope changed. Submit a new input.");
    }
    const rule = project.combinationRule;
    const supported = supportsProjectCombinationRule(project);
    return {
      context,
      revision: configRevision("combinationRule", context.projectId, context.revision),
      snapshot: {
        supported,
        projectName: project.name,
        content: rule?.content ?? "",
        memberIds: rule?.members.map((m) => m.id) ?? [],
        active: context.combinationRule !== undefined,
        members: context.members.map((m, index) => ({
          id: m.memberId,
          label: m.label,
          workspacePath: m.workspacePath,
          isPrimary: index === 0,
          environment: m.source?.kind ?? "local",
        })),
      },
    };
  };
  let state = await read();
  requireRevision(request, state.revision);
  if (request.action === "apply") {
    if (!state.snapshot.supported) {
      throw new Error("Project collaboration rules require a multi-member project or combination");
    }
    const patch = z
      .strictObject({
        content: z.string().trim().max(8192),
        memberIds: z.array(z.string().min(1)).max(256),
      })
      .parse(request.changes);
    const selected = new Set(patch.memberIds);
    if (
      selected.size !== patch.memberIds.length ||
      !!patch.content !== !!selected.size ||
      patch.memberIds.some((id) => !state.context.members.some((m) => m.memberId === id))
    )
      throw new Error("Select participating members for this rule");
    if (
      state.snapshot.content !== patch.content ||
      state.snapshot.memberIds.length !== selected.size ||
      !state.snapshot.memberIds.every((id) => selected.has(id)) ||
      (!state.snapshot.active && !!patch.content)
    ) {
      assertActive();
      const saved = await settings.mutateProject({
        type: "setCombinationRule",
        operationId: randomUUID(),
        projectId: state.context.projectId,
        expectedRevision: state.context.revision,
        ...patch,
      });
      if (saved.status !== "applied")
        throw new Error(`${saved.status}: ${saved.reason ?? "Project update failed"}`);
      if (!saved.project) throw new Error("Project update has no saved definition");
      // 旧项目首次保存时设置 owner 为 legacy 成员分配永久 ID。复读核对事务返回的成员身份。
      const persisted = saved.project.combinationRule?.members ?? [];
      state = await read(projectContextForDefinition(saved.project, state.context.origin));
      if (
        state.context.projectId !== saved.project.id ||
        state.context.revision !== saved.project.revision ||
        state.snapshot.content !== patch.content ||
        state.snapshot.memberIds.length !== selected.size ||
        !state.snapshot.memberIds.every((id) => persisted.some((member) => member.id === id))
      )
        throw new Error("Combination rule changed after saving. Inspect again.");
    }
  }
  return { revision: state.revision, snapshot: state.snapshot };
}
