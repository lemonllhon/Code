import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import {
  SESSION_IMPORT_MAX_FILE_BYTES,
  sessionImportScanSchema,
  type SessionImportScan,
  type SessionImportSource,
  type LCodeImportableSessionCandidate,
} from "@lcode/shared";
import { claudeNativeSessionImportRepo } from "./claude-native/claudeNativeSessionImportRepo.js";
import { parseChatGPTExport } from "./externalSessionImportParser.js";
import { scanCodexSessions } from "./externalSessionImportRepo.js";

export async function requireImportWorkspace(workspacePath: string): Promise<void> {
  if (!isAbsolute(workspacePath) || !(await stat(workspacePath)).isDirectory()) {
    throw new Error("workspace_path_missing");
  }
}

export function readChatGPTImportSources(params: SessionImportSource) {
  if (!params.workspacePath || !params.chatgptJson)
    throw new Error("ChatGPT requires a target workspace and conversations JSON");
  if (Buffer.byteLength(params.chatgptJson, "utf8") > SESSION_IMPORT_MAX_FILE_BYTES)
    throw new Error("ChatGPT JSON exceeds 32 MiB");
  return parseChatGPTExport(params.chatgptJson, params.workspacePath);
}

export async function scanExternalSessions(
  input: SessionImportScan,
): Promise<LCodeImportableSessionCandidate[]> {
  const params = sessionImportScanSchema.parse(input);
  if (params.provider === "claude")
    return claudeNativeSessionImportRepo.scanImportableSessions(params);
  if (params.provider === "codex") return scanCodexSessions(params);
  const sources = readChatGPTImportSources(params);
  await requireImportWorkspace(params.workspacePath!);
  return sources
    .filter(
      (source) => params.modifiedSince === undefined || source.updatedAt >= params.modifiedSince,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, params.limit)
    .map((source) => ({
      provider: source.provider,
      sessionId: source.sessionId,
      workspacePath: source.workspacePath,
      sourcePath: source.sourcePath,
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
      previewTitle: source.title,
    }));
}
