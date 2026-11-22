import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  emptyPromptLibrary,
  LCODE_PROMPT_LIBRARY_FILE_ENV,
  promptLibrarySchema,
  readProjectPromptPolicy,
  type ProjectPromptPolicy,
  type PromptLibrary,
} from "@lcode/shared";

let cached: { path: string; revision: string; library: PromptLibrary } | undefined;

export function createWorkspacePromptPolicyReader(
  workspaceKey: string,
  env?: NodeJS.ProcessEnv,
): (() => Promise<ProjectPromptPolicy>) | undefined {
  const path = (env ?? process.env)[LCODE_PROMPT_LIBRARY_FILE_ENV];
  if (!path || !isAbsolute(path)) return undefined;
  return async () => {
    try {
      const state = await stat(path, { bigint: true });
      const revision = `${state.dev}:${state.ino}:${state.size}:${state.mtimeNs}:${state.ctimeNs}`;
      if (cached?.path === path && cached.revision === revision) {
        return readProjectPromptPolicy(cached.library, workspaceKey);
      }
      const library = promptLibrarySchema.parse(JSON.parse(await readFile(path, "utf8")));
      cached = { path, revision, library };
      return readProjectPromptPolicy(library, workspaceKey);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (cached?.path === path) cached = undefined;
      return readProjectPromptPolicy(emptyPromptLibrary(), workspaceKey);
    }
  };
}
