import { useCallback, useEffect, useRef, useState } from "react";
import {
  lspServerConfigSchema,
  lspSettingsSnapshotSchema,
  type LspServerConfig,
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
    result?: "saved" | "reloaded" | "reloadFailed" | "editorFailed";
  }>({ owner: settingService, pending: true });
  const load = useCallback(
    async (change?: LspSettingsChange) => {
      const request = ++sequence.current;
      setState((previous) => ({ ...previous, pending: true, result: undefined }));
      let result: "saved" | "reloaded" | undefined;
      try {
        if (!settingService.getLspSettings || !settingService.updateLspSettings) {
          throw new Error("LSP settings unavailable");
        }
        if (change) {
          const failure = await settingService.updateLspSettings(change);
          if (failure) {
            if (sequence.current === request)
              setState((previous) => ({ ...previous, pending: false }));
            return failure;
          }
          if (change.kind === "reload") result = "reloaded";
          if (change.kind === "servers") result = "saved";
        }
        if (sequence.current !== request) return;
        const snapshot = lspSettingsSnapshotSchema.parse(
          await settingService.getLspSettings({ workspacePath }),
        );
        if (sequence.current === request)
          setState({ owner: settingService, snapshot, pending: false, result });
      } catch {
        if (sequence.current !== request) return;
        if (!result && (change?.kind === "servers" || change?.kind === "reload")) {
          setState((previous) => ({
            ...previous,
            pending: false,
            result: change.kind === "reload" ? "reloadFailed" : undefined,
          }));
          return "saveFailed" as const;
        }
        // 写入已成功时不能因复查失败而重放写入。
        setState({ owner: settingService, pending: false, result });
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
  const target = snapshot && { workspacePath, root: snapshot.root };
  return {
    pending,
    snapshot,
    result: state.owner === settingService ? state.result : undefined,
    refresh: () => void load(),
    change(kind: "enabled" | "trusted", value: boolean) {
      if (!pending && target) void load({ ...target, kind, value });
    },
    reload() {
      if (!pending && target) void load({ ...target, kind: "reload" });
    },
    async readServers() {
      if (pending || !target) return;
      const request = ++sequence.current;
      setState((previous) => ({ ...previous, pending: true, result: undefined }));
      try {
        const config = lspServerConfigSchema.parse(
          await settingService.getLspServerConfig?.(target),
        );
        if (sequence.current !== request) return;
        setState((previous) => ({ ...previous, pending: false }));
        return config;
      } catch {
        if (sequence.current === request)
          setState((previous) => ({ ...previous, pending: false, result: "editorFailed" }));
      }
    },
    async saveServers({ revision, servers }: LspServerConfig) {
      if (pending || !target) return "saveFailed" as const;
      return load({ ...target, kind: "servers", revision, value: servers });
    },
  };
}
