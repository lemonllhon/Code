import { LCODE_PROMPT_LIBRARY_FILE_ENV } from "@lcode/shared";
import { getCliStorageRoot, getModelIoDir } from "./paths.js";
export async function deleteSessionDiagnostics(storageRoot: string, ids: readonly string[]) {
  // 按需加载模型诊断清理辅助，避免 app-server 冷启提前拉起 @lcode/adapters 根入口与 AI SDK。
  const { deleteModelIODebugRecords, deleteSessionRuntimeArtifacts } =
    await import("@lcode/adapters/model");
  const cliRoot = getCliStorageRoot(storageRoot);
  await deleteModelIODebugRecords(ids, [
    getModelIoDir(cliRoot, false),
    getModelIoDir(cliRoot, true),
  ]);
  await deleteSessionRuntimeArtifacts(ids, cliRoot);
  const library = process.env[LCODE_PROMPT_LIBRARY_FILE_ENV];
  if (library) {
    const { createDirectoryRuleSuggestions } = await import("@lcode/shared/node");
    await createDirectoryRuleSuggestions(library).withdraw(ids);
  }
}
