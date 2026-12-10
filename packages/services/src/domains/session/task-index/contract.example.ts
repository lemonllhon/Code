import type { ILCodeTaskService } from "./contract.js";

export async function importCodexHistory(service: ILCodeTaskService) {
  const candidates = await service.scanImportableSessions({ provider: "codex", limit: 30 });
  if (candidates.length === 0) return null;
  return service.importSessions({ provider: "codex", sessionIds: [candidates[0]!.sessionId] });
}
