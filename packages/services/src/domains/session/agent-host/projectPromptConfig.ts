import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  getProjectPromptFallback,
  listPromptGroups,
  modelSelectionSchema,
  resolveProjectPromptKey,
  resolveWorkspaceKey,
  type LCodeProjectPromptConfigParams,
  type LCodeProjectPromptConfigResult,
  type LCodeWorkspaceRef,
  type PromptLibraryChange,
  type PromptLibrary,
} from "@lcode/shared";
import type { IFileService } from "#src/foundation/file/file.js";

import { projectPromptOrigin } from "./projectPromptScope.js";

type Files = Pick<
  IFileService,
  "readPromptLibrary" | "changePromptLibrary" | "readInstructionFile" | "saveInstructionFile"
>;
type Request = LCodeProjectPromptConfigParams;
type Result = LCodeProjectPromptConfigResult;
const targets = [
  "prompt",
  "binding",
  "projectSettings",
  "combinationRule",
  "personalRule",
] as const;
const id = z.string().trim().min(1).max(160);
const bindingChange = z.union([
  z.strictObject({ id, remove: z.literal(true) }),
  z.strictObject({
    id: id.optional(),
    promptId: id,
    title: id,
    selection: modelSelectionSchema,
    version: z.number().int().positive().nullable(),
    makeDefault: z.boolean(),
  }),
]);
const settingsChange = z.union([
  z.strictObject({ autoApply: z.boolean() }),
  z.strictObject({
    fallback: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("none") }),
      z.strictObject({ kind: z.literal("prompt"), promptId: id }),
      z.strictObject({
        kind: z.literal("group"),
        folders: z.array(id).max(8),
        scope: z.enum(["project", "shared"]),
      }),
    ]),
  }),
]);
export function configRevision(target: string, key: string, revision: string | number | null) {
  return createHash("sha256")
    .update(JSON.stringify([target, key, revision]))
    .digest("hex");
}
export function requireRevision(request: Request, revision: string) {
  if (request.action === "apply" && request.expectedRevision !== revision)
    throw new Error("Configuration revision conflict. Inspect this target again.");
}
function visiblePrompt(library: PromptLibrary, key: string, promptId: string) {
  return library.prompts.find(
    (p) => p.id === promptId && !p.archived && (!p.project || p.project === key),
  );
}
function libraryView(target: string, library: PromptLibrary, key: string) {
  if (target === "prompt")
    return {
      groups: listPromptGroups(library, key).map(({ project, ...group }) => ({
        ...group,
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
function libraryChange(
  target: string,
  input: Record<string, unknown>,
  lib: PromptLibrary,
  key: string,
): PromptLibraryChange | undefined {
  if (target === "prompt") {
    const patch = z
      .strictObject({
        id,
        content: z
          .string()
          .max(32768)
          .refine((s) => !!s.trim()),
      })
      .parse(input);
    const prompt = visiblePrompt(lib, key, patch.id);
    if (!prompt) throw new Error("Prompt unavailable in this project");
    if (prompt.versions.at(-1)?.content === patch.content) return;
    return {
      kind: "savePrompt",
      ...patch,
      title: prompt.title,
      folders: prompt.folders,
      project: prompt.project,
    };
  }
  if (target === "binding") {
    const patch = bindingChange.parse(input);
    const prev = lib.plans.find((p) => p.project === key && p.id === patch.id);
    if (patch.id && !prev) throw new Error("Binding unavailable in this project");
    if ("remove" in patch) return { kind: "deletePlan", id: patch.id };
    // 同值捷径也必须遵循文件 owner 的可见性及版本约束。
    const prompt = visiblePrompt(lib, key, patch.promptId);
    if (
      !prompt ||
      (patch.version !== null && !prompt.versions.some((v) => v.version === patch.version))
    )
      throw new Error("Prompt version unavailable in this project");
    if (
      prev &&
      prev.promptId === patch.promptId &&
      prev.title === patch.title &&
      prev.version === patch.version &&
      prev.isDefault === patch.makeDefault &&
      isDeepStrictEqual(prev.selection, patch.selection)
    )
      return;
    return { kind: "savePlan", project: key, ...patch };
  }
  const patch = settingsChange.parse(input);
  if ("autoApply" in patch)
    return patch.autoApply === !lib.autoApplyDisabledProjects.includes(key)
      ? undefined
      : { kind: "setProjectPromptAutoApply", project: key, enabled: patch.autoApply };
  const entry = patch.fallback;
  if (entry.kind === "prompt" && !visiblePrompt(lib, key, entry.promptId))
    throw new Error("Prompt unavailable in this project");
  const fallback =
    entry.kind === "group"
      ? {
          kind: entry.kind,
          folders: entry.folders,
          ...(entry.scope === "project" ? { project: key } : {}),
        }
      : entry;
  if (isDeepStrictEqual(fallback, getProjectPromptFallback(lib, key))) return;
  return { kind: "setProjectPromptFallback", project: key, fallback };
}
export async function handleProjectPromptConfig(
  request: Request,
  workspace: LCodeWorkspaceRef,
  files: Files,
  combination: (req: Request) => Promise<Result>,
  assertActive: () => void,
): Promise<Result> {
  assertActive();
  const origin = projectPromptOrigin(workspace);
  const key = resolveProjectPromptKey(
    resolveWorkspaceKey(origin),
    workspace.projectCombinationId ?? workspace.executionSetRef?.projectId,
  );
  const target = request.target;
  if (!target) {
    const entries = await Promise.all(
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
            ),
          ];
        } catch (error) {
          return [name, { error: error instanceof Error ? error.message : "Target unavailable" }];
        }
      }),
    );
    assertActive();
    return { revision: "inspect-individual-targets", snapshot: Object.fromEntries(entries) };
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
    const change = libraryChange(target, request.changes, library, key);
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
  return { revision: revision(), snapshot: libraryView(target, library, key) };
}
