import { useCallback, useEffect, useRef, useState } from "react";
import {
  lspSettingsSnapshotSchema,
  type LspManagedId,
  type LspSettingsChange,
  type LspSettingsFailure,
  type LspSettingsSnapshot,
} from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import {
  getCurrentWorkspaceTab,
  isSettingsTab,
  isWorkspaceTab,
} from "@/features/app-shell/store/tabStore.js";
import { useSelectDirectory } from "./usePlatform.js";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";

type PackageChange = Extract<LspSettingsChange, { kind: "package" }>;
type Change = Exclude<LspSettingsChange, PackageChange> | Omit<PackageChange, "directory">;
type Result = "reloaded" | "cargoFetched" | LspSettingsFailure;
type Operation = Pick<PackageChange, "id" | "action"> | "fetchCargo";

export function useLspSettingsTarget(isDesktop: boolean) {
  return useTabStore((state) => {
    const path = state.activeWorkspacePath;
    const tab = getCurrentWorkspaceTab(state);
    if (!isDesktop || state.activeWorkspaceIdentity?.trim() || tab?.workspaceIdentity?.trim()) {
      return "remote";
    }
    if (!path || tab?.workspacePath !== path) return null;
    // 组合与普通项目可共用主目录，优先核对来源标签；来源失效时不能授权同名回退目标。
    const active = state.tabs.find((item) => item.id === state.activeTabId);
    const source = active && isSettingsTab(active) ? active.returnWorkspaceTabId : undefined;
    if (
      source
        ? source !== tab.id
        : state.tabs.filter((item) => isWorkspaceTab(item) && item.workspacePath === path)
            .length !== 1
    )
      return null;
    return tab.remoteSessionId || tab.remoteTarget || tab.remoteHistoryId ? "remote" : tab;
  });
}

export function useLspSettings(workspacePath: string) {
  const { settingService } = useBaseWorkspaceServices();
  const selectDirectory = useSelectDirectory();
  const sequence = useRef(0);
  const [state, setState] = useState<{
    owner: typeof settingService;
    snapshot?: LspSettingsSnapshot;
    pending: boolean;
    result?: Result;
    operation?: Operation;
    manifest?: string;
  }>({ owner: settingService, pending: true });
  const load = useCallback(
    async (change?: Change, confirm?: () => Promise<boolean>) => {
      const request = ++sequence.current;
      const pack = change?.kind === "package" ? change : undefined;
      const operation = change?.kind === "fetchCargo" ? change.kind : pack;
      setState((previous) => ({ ...previous, pending: true, result: undefined, operation: pack }));
      function finish(result?: LspSettingsFailure) {
        if (sequence.current === request)
          setState((previous) => ({
            ...previous,
            pending: false,
            result,
            operation: result ? operation : undefined,
          }));
      }
      try {
        if (!settingService.getLspSettings || !settingService.updateLspSettings) {
          throw new Error("LSP settings unavailable");
        }
        let result: Result | undefined;
        if (change) {
          if (confirm && !(await confirm())) return finish();
          let command: LspSettingsChange;
          if (change.kind === "package") {
            const { action } = change;
            if (action === "import") {
              const directory = await selectDirectory().catch(() => undefined);
              if (!directory) return finish(directory === null ? undefined : "invalidArchive");
              command = { ...change, action, directory };
            } else command = { ...change, action };
          } else command = change;
          // 等待确认或系统目录选择时，原工作区可能已关闭或切换。
          if (sequence.current !== request) return;
          if (operation === "fetchCargo") setState((previous) => ({ ...previous, operation }));
          const failure = await settingService.updateLspSettings(command);
          if (failure && failure !== "conflict" && failure !== "reloadFailed") {
            return finish(failure);
          }
          if (failure) result = failure;
          else if (change.kind === "reload") result = "reloaded";
          else if (change.kind === "fetchCargo") result = "cargoFetched";
        }
        if (sequence.current !== request) return;
        const snapshot = lspSettingsSnapshotSchema.parse(
          await settingService.getLspSettings({ workspacePath }),
        );
        // 清单选择只对原快照有效。冲突或热更新失败后也必须重新选择、确认。
        if (sequence.current === request)
          setState({
            owner: settingService,
            snapshot,
            pending: false,
            result,
            operation: operation === "fetchCargo" ? operation : undefined,
          });
      } catch {
        if (sequence.current !== request) return;
        // 写入结果不明或复查失败时只允许刷新，不能重放安装或沿用旧快照。
        setState({ owner: settingService, pending: false });
      }
    },
    [settingService, workspacePath, selectDirectory],
  );

  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const current = state.owner === settingService;
  const snapshot = current ? state.snapshot : undefined;
  const pending = !current || state.pending;
  const target = snapshot && { workspacePath, root: snapshot.root };
  const manifests =
    snapshot?.enabled &&
    snapshot.trusted &&
    snapshot.source === "automatic" &&
    snapshot.servers?.some(
      (server) =>
        server.id === "rust-analyzer" && !server.switchedOff && server.status === "available",
    )
      ? snapshot.cargoManifests
      : undefined;
  const manifest = state.manifest;
  return {
    pending,
    snapshot,
    result: current ? state.result : undefined,
    operation: current && state.operation !== "fetchCargo" ? state.operation : undefined,
    cargo:
      target && manifests?.length
        ? {
            root: target.root,
            manifests,
            manifest,
            active: state.operation === "fetchCargo",
            select(value: string) {
              if (!pending && manifests.includes(value))
                setState((previous) =>
                  previous.snapshot === snapshot && !previous.pending
                    ? { ...previous, manifest: value, operation: undefined, result: undefined }
                    : previous,
                );
            },
            fetch(confirm: () => Promise<boolean>) {
              if (!pending && manifest && manifests.includes(manifest))
                void load({ ...target, kind: "fetchCargo", manifest, confirmed: true }, confirm);
            },
          }
        : undefined,
    refresh: () => {
      if (!pending) void load();
    },
    change(kind: "enabled" | "trusted", value: boolean) {
      if (!pending && target) void load({ ...target, kind, value });
    },
    reload() {
      if (!pending && target) void load({ ...target, kind: "reload" });
    },
    restore(confirm: () => Promise<boolean>) {
      if (!pending && target && snapshot?.source === "explicit" && snapshot.revision)
        void load({ ...target, kind: "restore", revision: snapshot.revision }, confirm);
    },
    setServer(id: LspManagedId, value: boolean) {
      if (!pending && target && snapshot?.source === "automatic")
        void load({ ...target, kind: "server", id, value });
    },
    manage(
      id: PackageChange["id"],
      action: PackageChange["action"],
      confirm?: () => Promise<boolean>,
    ) {
      if (!pending && target && snapshot?.source === "automatic")
        void load({ ...target, kind: "package", id, action }, confirm);
    },
  };
}
