import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import {
  sessionImportScanSchema,
  type SessionImportScan,
  type LCodeImportableSessionCandidate,
} from "@lcode/shared";
import { claudeNativeSessionImportRepo } from "./claude-native/claudeNativeSessionImportRepo.js";
import { scanCodexSessions } from "./externalSessionImportRepo.js";

export async function requireImportWorkspace(workspacePath: string): Promise<void> {
  if (!isAbsolute(workspacePath) || !(await stat(workspacePath)).isDirectory()) {
    throw new Error("workspace_path_missing");
  }
}

export async function scanExternalSessions(
  input: SessionImportScan,
): Promise<LCodeImportableSessionCandidate[]> {
  const params = sessionImportScanSchema.parse(input);
  if (params.provider === "claude")
    return claudeNativeSessionImportRepo.scanImportableSessions(params);
  return scanCodexSessions(params);
}
