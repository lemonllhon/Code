import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  getProjectPromptFallback,
  modelSelectionSchema,
  type PromptLibrary,
  type PromptLibraryChange,
} from "@lcode/shared";

const id = z.string().trim().min(1).max(160);
const title = z.string().trim().min(1).max(160);
const folders = z.array(title).max(8);
const scope = z.enum(["project", "shared"]);
const promptContent = z
  .string()
  .max(32_768)
  .refine((s) => Boolean(s.trim()), "Prompt content cannot be blank");

const promptGroupSave = z.strictObject({
  groupAction: z.literal("save"),
  name: title,
  previousFolders: folders.optional(),
  scope: scope.optional(),
  defaultPromptId: id.nullable().optional(),
});
const promptGroupDelete = z.strictObject({
  groupAction: z.literal("delete"),
  folders: folders.min(1),
  scope: scope.optional(),
});
const promptArchive = z.strictObject({
  id,
  archive: z.literal(true),
});
const promptDeleteVersion = z.strictObject({
  id,
  deleteVersion: z.number().int().positive(),
});
const promptUpdate = z
  .strictObject({
    id,
    content: promptContent.optional(),
    title: title.optional(),
    folders: folders.optional(),
    scope: scope.optional(),
  })
  .refine(
    (value) =>
      value.content !== undefined ||
      value.title !== undefined ||
      value.folders !== undefined ||
      value.scope !== undefined,
    "Specify at least one prompt field to update",
  );
const promptCreate = z.strictObject({
  title,
  content: promptContent,
  folders: folders.optional(),
  scope: scope.optional(),
});
const promptChange = z.union([
  promptGroupSave,
  promptGroupDelete,
  promptArchive,
  promptDeleteVersion,
  promptUpdate,
  promptCreate,
]);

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
        folders,
        scope,
      }),
    ]),
  }),
]);

export function visiblePrompt(library: PromptLibrary, key: string, promptId: string) {
  return library.prompts.find(
    (p) => p.id === promptId && !p.archived && (!p.project || p.project === key),
  );
}

/**
 * 统一解析并校验 ManagePromptConfig 针对提示词库（提示词、分组、绑定、项目设置）的变更请求。
 * 保持单一所有者（PromptLibraryChange）与项目可见性隔离，禁止越权引用其他项目的私有提示词。
 */
export function parseProjectPromptLibraryChange(
  target: string,
  input: Record<string, unknown>,
  lib: PromptLibrary,
  key: string,
): PromptLibraryChange | undefined {
  if (target === "prompt") {
    const patch = promptChange.parse(input);
    if ("groupAction" in patch) {
      const project = patch.scope === "project" ? key : undefined;
      if (patch.groupAction === "delete") {
        return { kind: "deleteGroup", folders: patch.folders, ...(project ? { project } : {}) };
      }
      if (patch.defaultPromptId) {
        const prompt = visiblePrompt(lib, key, patch.defaultPromptId);
        if (!prompt || prompt.project !== project)
          throw new Error("Default prompt unavailable in this group scope");
      }
      return {
        kind: "saveGroup",
        name: patch.name,
        ...(project ? { project } : {}),
        ...(patch.previousFolders ? { previousFolders: patch.previousFolders } : {}),
        ...(patch.defaultPromptId !== undefined ? { defaultPromptId: patch.defaultPromptId } : {}),
      };
    }
    if ("archive" in patch) {
      if (!visiblePrompt(lib, key, patch.id)) throw new Error("Prompt unavailable in this project");
      return { kind: "archivePrompt", id: patch.id };
    }
    if ("deleteVersion" in patch) {
      const prompt = visiblePrompt(lib, key, patch.id);
      if (!prompt) throw new Error("Prompt unavailable in this project");
      if (prompt.versions.length <= 1)
        throw new Error("A prompt must keep at least one version; archive the prompt instead");
      if (!prompt.versions.some((v) => v.version === patch.deleteVersion))
        throw new Error("Prompt version unavailable in this project");
      return { kind: "deletePromptVersion", id: patch.id, version: patch.deleteVersion };
    }
    if ("id" in patch) {
      const prompt = visiblePrompt(lib, key, patch.id);
      if (!prompt) throw new Error("Prompt unavailable in this project");
      const nextTitle = patch.title ?? prompt.title;
      const nextFolders = patch.folders ?? prompt.folders;
      const nextProject =
        patch.scope === undefined ? prompt.project : patch.scope === "project" ? key : undefined;
      const latestContent = prompt.versions.at(-1)?.content ?? "";
      const nextContent = patch.content ?? latestContent;
      if (
        nextTitle === prompt.title &&
        nextProject === prompt.project &&
        nextContent === latestContent &&
        isDeepStrictEqual(nextFolders, prompt.folders)
      )
        return;
      return {
        kind: "savePrompt",
        id: prompt.id,
        title: nextTitle,
        folders: nextFolders,
        ...(nextProject ? { project: nextProject } : {}),
        content: nextContent,
      };
    }
    const project = patch.scope === "project" ? key : undefined;
    const nextFolders = patch.folders ?? [];
    // 新建没有 ID，重复提交会生成副本。只有同作用域、同分组的有效最新版完全一致才跳过。
    if (
      lib.prompts.some(
        (prompt) =>
          !prompt.archived &&
          prompt.project === project &&
          prompt.title === patch.title &&
          prompt.versions.at(-1)?.content === patch.content &&
          isDeepStrictEqual(prompt.folders, nextFolders),
      )
    )
      return;
    return {
      kind: "savePrompt",
      title: patch.title,
      folders: nextFolders,
      ...(project ? { project } : {}),
      content: patch.content,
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
