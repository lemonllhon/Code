import { useCallback, useEffect, useRef, useState } from "react";
import {
  lspSettingsSnapshotSchema,
  type LspSettingsChange,
  type LspSettingsSnapshot,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";

export function useLspSettings(workspacePath: string) {
  const { settingService } = useBaseWorkspaceServices();
  const sequence = useRef(0);
  const [state, setState] = useState<{
    owner: typeof settingService;
    snapshot?: LspSettingsSnapshot;
    pending: boolean;
  }>({ owner: settingService, pending: true });
  const load = useCallback(
    async (change?: LspSettingsChange) => {
      const request = ++sequence.current;
      setState((previous) => ({ ...previous, pending: true }));
      try {
        if (!settingService.getLspSettings || !settingService.updateLspSettings) {
          throw new Error("LSP settings unavailable");
        }
        if (change) await settingService.updateLspSettings(change);
        if (sequence.current !== request) return;
        const snapshot = lspSettingsSnapshotSchema.parse(
          await settingService.getLspSettings({ workspacePath }),
        );
        if (sequence.current === request)
          setState({ owner: settingService, snapshot, pending: false });
      } catch {
        if (sequence.current === request) setState({ owner: settingService, pending: false });
      }
    },
    [settingService, workspacePath],
  );

  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const snapshot = state.owner === settingService ? state.snapshot : undefined;
  const pending = state.owner !== settingService || state.pending;
  return {
    pending,
    snapshot,
    refresh: () => void load(),
    change(kind: LspSettingsChange["kind"], value: boolean) {
      if (!pending && snapshot) void load({ workspacePath, root: snapshot.root, kind, value });
    },
  };
}
