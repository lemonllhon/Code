import { useCallback, useEffect, useRef, useState } from "react";
import type { IMemoryService } from "@lcode/services";
import type {
  ProjectMemoryGovernanceSnapshot,
  ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";

type MemoryGovernanceService = Pick<
  IMemoryService,
  | "readProjectMemoryFile"
  | "getWorkspaceGovernance"
  | "setMemoryLocked"
  | "rejectMemoryEntry"
  | "removeRejectedMemory"
  | "undoLastConsolidation"
>;

export function useMemoryWorkspaceGovernance(
  memoryService: Partial<MemoryGovernanceService>,
  workspaceId: string | null,
  enabled: boolean,
  onAfterUndo?: () => Promise<unknown>,
) {
  const [governance, setGovernance] = useState<ProjectMemoryGovernanceSnapshot | null>(null);
  const requestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || !workspaceId || !memoryService.getWorkspaceGovernance) {
      setGovernance(null);
      return;
    }
    const id = ++requestIdRef.current;
    try {
      const next = await memoryService.getWorkspaceGovernance({ workspaceId });
      if (requestIdRef.current === id) setGovernance(next);
    } catch {
      if (requestIdRef.current === id) setGovernance(null);
    }
  }, [enabled, memoryService, workspaceId]);

  useEffect(() => {
    void refresh();
    return () => {
      requestIdRef.current += 1;
    };
  }, [refresh]);

  const toggleLock = useCallback(
    async (fileName: string, locked: boolean) => {
      if (!workspaceId || !memoryService.setMemoryLocked) return;
      const res = await memoryService.setMemoryLocked({ workspaceId, fileName, locked });
      setGovernance((prev) => (prev ? { ...prev, lockedFiles: res.lockedFiles } : prev));
    },
    [memoryService, workspaceId],
  );

  const addRejected = useCallback(
    async (text: string, fileName?: string) => {
      if (!workspaceId || !memoryService.rejectMemoryEntry) return;
      const res = await memoryService.rejectMemoryEntry({
        workspaceId,
        text,
        ...(fileName ? { fileName } : {}),
      });
      setGovernance((prev) => (prev ? { ...prev, rejected: res.rejected } : prev));
    },
    [memoryService, workspaceId],
  );

  const rejectFile = useCallback(
    async (fileName: string) => {
      if (!workspaceId || !memoryService.readProjectMemoryFile) return;
      const file = await memoryService.readProjectMemoryFile({ workspaceId, fileName });
      await addRejected(file.content, fileName);
    },
    [addRejected, memoryService, workspaceId],
  );

  const removeRejected = useCallback(
    async (id: string) => {
      if (!workspaceId || !memoryService.removeRejectedMemory) return;
      const res = await memoryService.removeRejectedMemory({ workspaceId, id });
      setGovernance((prev) => (prev ? { ...prev, rejected: res.rejected } : prev));
    },
    [memoryService, workspaceId],
  );

  const undoConsolidation =
    useCallback(async (): Promise<ProjectMemoryUndoConsolidationResult | null> => {
      if (!workspaceId || !memoryService.undoLastConsolidation) return null;
      const res = await memoryService.undoLastConsolidation({ workspaceId });
      await onAfterUndo?.();
      await refresh();
      return res;
    }, [memoryService, onAfterUndo, refresh, workspaceId]);

  return {
    governance,
    refresh,
    toggleLock: memoryService.setMemoryLocked ? toggleLock : undefined,
    rejectFile:
      memoryService.rejectMemoryEntry && memoryService.readProjectMemoryFile
        ? rejectFile
        : undefined,
    addRejected: memoryService.rejectMemoryEntry ? addRejected : undefined,
    removeRejected: memoryService.removeRejectedMemory ? removeRejected : undefined,
    undoConsolidation: memoryService.undoLastConsolidation ? undoConsolidation : undefined,
  };
}
