import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  getProjectPromptFallback,
  listPromptGroups,
  resolveProjectPromptKey,
  resolveWorkspaceKey,
  type LCodeProjectPromptConfigParams,
  type LCodeProjectPromptConfigResult,
  type LCodeWorkspaceRef,
  type ProjectContextSnapshot,
  type PromptLibrary,
} from "@lcode/shared";
import type { IFileService } from "#src/foundation/file/file.js";

import { projectPromptOrigin } from "./projectPromptScope.js";
import { parseProjectPromptLibraryChange, visiblePrompt } from "./projectPromptLibraryChange.js";

type Files = Pick<
  IFileService,
  | "readPromptLibrary"
  | "changePromptLibrary"
  | "readInstructionFile"
  | "saveInstructionFile"
  | "readRuleSuggestions"
>;
type Request = LCodeProjectPromptConfigParams;
type Result = LCodeProjectPromptConfigResult;

export interface ProjectPromptModelContext {
  current?: { providerId: string; modelId: string };
  available?: Array<{
    providerId: string;
    modelId: string;
    label: string;
    providerLabel?: string;
  }>;
}

export interface ProjectPromptInspectExtras {
  modelContext?: ProjectPromptModelContext;
  frozen?: ProjectContextSnapshot;
}

const targets = [
  "prompt",
  "binding",
  "projectSettings",
  "combinationRule",
  "personalRule",
] as const;
const MAX_PENDING_SUGGESTIONS = 20;

export function configRevision(target: string, key: string, revision: string | number | null) {
  return createHash("sha256")
    .update(JSON.stringify([target, key, revision]))
    .digest("hex");
}
export function requireRevision(request: Request, revision: string) {
  if (request.action === "apply" && request.expectedRevision !== revision)
    throw new Error("Configuration revision conflict. Inspect this target again.");
}
function libraryView(target: string, library: PromptLibrary, key: string) {
  if (target === "prompt")
    return {
      groups: listPromptGroups(library, key).map(({ project, defaultPromptId, ...group }) => ({
        ...group,
        ...(defaultPromptId ? { defaultPromptId } : {}),
        scope: project ? "project" : "shared",
        prompts: group.prompts.map(({ id, title, versions }) => ({ id, title, versions })),
      })),
    };
  if (target === "binding")
    return {
      bindings: library.plans
        .filter((p) => p.project === key && visiblePrompt(library, key, p.promptId))
        .map(({ project: _project, ...binding }) => binding),
    };
  const fallback = getProjectPromptFallback(library, key);
  return {
    autoApply: !library.autoApplyDisabledProjects.includes(key),
    fallback:
      fallback.kind === "group"
        ? {
            kind: "group",
            folders: fallback.folders,
            scope: fallback.project ? "project" : "shared",
          }
        : fallback.kind === "prompt" && !visiblePrompt(library, key, fallback.promptId)
          ? { kind: "none" }
          : fallback,
  };
}

async function readDirectoryRulesOverview(
  files: Files,
  origin: { workspacePath: string; workspaceIdentity?: string },
  frozen?: ProjectContextSnapshot,
) {
  const members = frozen
    ? frozen.members.map((member, index) => ({
        memberId: member.memberId,
        label: member.label,
        role: member.role,
        workspacePath: member.workspacePath,
        isPrimary: index === 0,
        environment: member.source?.kind ?? "local",
        deviceId: member.source?.kind === "remote" ? member.source.deviceId : undefined,
        workspaceIdentity: member.workspaceIdentity,
      }))
    : [
        {
          memberId: undefined,
          label: "",
          role: "",
          workspacePath: origin.workspacePath,
          isPrimary: true,
          environment: "local" as const,
          deviceId: undefined,
          workspaceIdentity: origin.workspaceIdentity,
        },
      ];
  const entries = await Promise.all(
    members.map(async (member) => {
      const summary = {
        ...(member.memberId ? { memberId: member.memberId } : {}),
        label: member.label,
        role: member.role,
        workspacePath: member.workspacePath,
        isPrimary: member.isPrimary,
        environment: member.environment,
      };
      if (files.readRuleSuggestions) {
        try {
          const view = await files.readRuleSuggestions({
            directory: member.workspacePath,
            workspaceIdentity: member.workspaceIdentity,
            projectId: frozen?.projectId,
            deviceId: member.deviceId,
          });
          return {
            ...summary,
            pendingSuggestionsStatus: "available",
            pendingSuggestionCount: view.pending.length,
            hasMore: view.pending.length > MAX_PENDING_SUGGESTIONS,
            pendingSuggestions: view.pending
              .slice(0, MAX_PENDING_SUGGESTIONS)
              .map(({ id, text, count }) => ({
                id,
                text,
                count,
              })),
          };
        } catch {
          // 单个成员读取失败不能中断其他成员的盘点，也不能把未读取误报为零条建议。
        }
      }
      return { ...summary, pendingSuggestionsStatus: "unavailable", pendingSuggestions: [] };
    }),
  );
  return {
    projectId: frozen?.projectId ?? null,
    projectName: frozen?.name ?? null,
    members: entries,
  };
}

export async function handleProjectPromptConfig(
  request: Request,
  workspace: LCodeWorkspaceRef,
  files: Files,
  combination: (req: Request) => Promise<Result>,
  assertActive: () => void,
  extras?: ProjectPromptInspectExtras,
): Promise<Result> {
  assertActive();
  const origin = projectPromptOrigin(workspace);
  const key = resolveProjectPromptKey(
    resolveWorkspaceKey(origin),
    workspace.projectCombinationId ?? workspace.executionSetRef?.projectId,
  );
  const target = request.target;
  if (!target) {
    const [entries, directoryRules] = await Promise.all([
      Promise.all(
        targets.map(async (name) => {
          try {
            return [
              name,
              await handleProjectPromptConfig(
                { action: "inspect", sessionId: request.sessionId, target: name },
                workspace,
                files,
                combination,
                assertActive,
                extras,
              ),
            ];
          } catch (error) {
            return [name, { error: error instanceof Error ? error.message : "Target unavailable" }];
          }
        }),
      ),
      readDirectoryRulesOverview(files, origin, extras?.frozen),
    ]);
    assertActive();
    return {
      revision: "inspect-individual-targets",
      snapshot: { ...Object.fromEntries(entries), directoryRules },
    };
  }
  if (target === "combinationRule") return combination(request);
  if (target === "personalRule") {
    const scope = { kind: "personal" } as const;
    let file = await files.readInstructionFile(scope);
    const revision = () => configRevision(target, file.path, file.revision);
    requireRevision(request, revision());
    if (request.action === "apply") {
      const { content } = z
        .strictObject({ content: z.string().max(131072) })
        .parse(request.changes);
      if (file.content !== content) {
        assertActive();
        const saved = await files.saveInstructionFile({
          scope,
          expectedRevision: file.revision,
          expectedPath: file.path,
          content,
        });
        file = await files.readInstructionFile(scope);
        if (
          file.path !== saved.path ||
          file.content !== content ||
          file.revision !== saved.revision
        )
          throw new Error("Personal rule changed after saving. Inspect again.");
      }
    }
    return {
      revision: revision(),
      snapshot: { content: file.content, exists: file.revision !== null },
    };
  }
  let library = await files.readPromptLibrary();
  const revision = () => configRevision(target, key, library.revision);
  requireRevision(request, revision());
  if (request.action === "apply") {
    const change = parseProjectPromptLibraryChange(target, request.changes, library, key);
    if (change) {
      assertActive();
      const saved = await files.changePromptLibrary({ expectedRevision: library.revision, change });
      library = await files.readPromptLibrary();
      if (
        library.revision !== saved.revision ||
        !isDeepStrictEqual(libraryView(target, library, key), libraryView(target, saved, key))
      )
        throw new Error("Prompt library changed after saving. Inspect again.");
    }
  }
  const view = libraryView(target, library, key);
  const snapshot =
    target === "binding" && extras?.modelContext
      ? {
          ...view,
          currentModel: extras.modelContext.current ?? null,
          availableModels: extras.modelContext.available ?? [],
        }
      : view;
  return { revision: revision(), snapshot };
}
