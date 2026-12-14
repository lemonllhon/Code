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
import { useLspWorkspaceStatuses } from "./useLspWorkspaceStatuses.js";

type PackageChange = Extract<LspSettingsChange, { kind: "package" }>;
type Change = Exclude<LspSettingsChange, PackageChange> | Omit<PackageChange, "directory">;
type Result = "reloaded" | LspSettingsFailure;
type Operation = Pick<PackageChange, "id" | "action">;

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

export function useLspSettings(workspacePath: string, otherPaths: readonly string[]) {
  const { settingService } = useBaseWorkspaceServices();
  // 根因：此前仅订阅非主目录路径，单目录或主目录在后台完成依赖检查/拉取或服务启停时设置页主状态不会自动刷新。
  // 修复依据：始终把主目录纳入动态状态订阅集合，并把主目录的实时依赖与授权/运行态合入展示快照。
  const { statuses, refresh: refreshMembers } = useLspWorkspaceStatuses([
    workspacePath,
    ...otherPaths,
  ]);
  const selectDirectory = useSelectDirectory();
  const sequence = useRef(0);
  const [state, setState] = useState<{
    owner: typeof settingService;
    snapshot?: LspSettingsSnapshot;
    pending: boolean;
    result?: Result;
    operation?: Operation;
    supportsAutoFetch?: boolean;
  }>({ owner: settingService, pending: true });
  const load = useCallback(
    async (input?: Change | readonly Change[], confirm?: () => Promise<boolean>) => {
      const changes: readonly Change[] = !input ? [] : Array.isArray(input) ? input : [input];
      const firstChange = changes[0];
      const request = ++sequence.current;
      const operation = firstChange?.kind === "package" ? firstChange : undefined;
      setState((previous) => ({ ...previous, pending: true, result: undefined, operation }));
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
        if (changes.length > 0) {
          if (confirm && !(await confirm())) return finish();
          for (const change of changes) {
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
            const failure = await settingService.updateLspSettings(command);
            if (failure && failure !== "conflict" && failure !== "reloadFailed") {
              return finish(failure);
            }
            if (failure) result = failure;
            else if (change.kind === "reload") result = "reloaded";
          }
        }
        if (sequence.current !== request) return;
        // 修复：并发对齐 getLspSettings 与本机其余项目目录状态，避免当前项目未授权时误闪或滞后计算全局服务可用态。
        const shouldRefreshMembers =
          changes.length === 0 ||
          changes.some(
            (change) =>
              change.kind === "trusted" ||
              change.kind === "enabled" ||
              change.kind === "autoFetchDependencies" ||
              change.kind === "retryDependencies",
          );
        const [response] = await Promise.all([
          settingService.getLspSettings({ workspacePath }),
          shouldRefreshMembers ? refreshMembers() : Promise.resolve(),
        ]);
        if (sequence.current !== request) return;
        // 旧 Host 可能只下发清单。仅兼容读取，不能把缺失字段当成可写的关闭状态。
        const supportsAutoFetch = response.autoFetchDependencies !== undefined;
        const input = supportsAutoFetch ? response : { ...response, autoFetchDependencies: false };
        if (!supportsAutoFetch) Reflect.deleteProperty(input, "cargoManifests");
        const snapshot = lspSettingsSnapshotSchema.parse(input);
        setState({ owner: settingService, snapshot, supportsAutoFetch, pending: false, result });
      } catch {
        if (sequence.current !== request) return;
        // 写入结果不明或复查失败时只允许刷新，不能重放安装或沿用旧快照。
        setState({ owner: settingService, pending: false });
      }
    },
    [settingService, workspacePath, selectDirectory, refreshMembers],
  );

  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const current = state.owner === settingService;
  const primaryLive = statuses.get(workspacePath);
  const hasPrimaryLive = primaryLive?.root !== undefined;
  const supportsAutoFetch = current && state.supportsAutoFetch;
  const snapshot =
    current && state.snapshot
      ? hasPrimaryLive
        ? {
            ...state.snapshot,
            ...(primaryLive.enabled !== undefined ? { enabled: primaryLive.enabled } : {}),
            ...(primaryLive.trusted !== undefined ? { trusted: primaryLive.trusted } : {}),
            // 根因：Cargo 清单移除后实时快照不再返回 dependencyStatus，沿用 ?? state.snapshot.dependencyStatus 会残留旧态。
            // 修复依据：在支持自动依赖的本机 Host 上直接以主目录实时快照的 dependencyStatus 为准，清空即实时清空。
            dependencyStatus:
              primaryLive.trusted === false || primaryLive.enabled === false
                ? undefined
                : supportsAutoFetch
                  ? primaryLive.dependencyStatus
                  : state.snapshot.dependencyStatus,
          }
        : state.snapshot
      : undefined;
  const pending = !current || state.pending;
  const target = snapshot && { workspacePath, root: snapshot.root };
  const dependencyStatus = snapshot?.autoFetchDependencies ? snapshot.dependencyStatus : undefined;
  return {
    pending,
    snapshot,
    result: current ? state.result : undefined,
    operation: current ? state.operation : undefined,
    supportsAutoFetch,
    dependencyStatus,
    statuses,
    toggleMember(path: string) {
      const member = statuses.get(path);
      if (!pending && member?.root && member.trusted !== undefined)
        void load({
          workspacePath: path,
          root: member.root,
          kind: "trusted",
          value: !member.trusted,
        });
    },
    setGroupTrusted(
      targets: ReadonlyArray<{ workspacePath: string; root: string; trusted: boolean }>,
      nextTrusted: boolean,
      options?: { enableGlobalIfOff?: boolean },
    ) {
      if (pending || !targets.length) return;
      const commands: Change[] = [];
      if (nextTrusted && options?.enableGlobalIfOff && snapshot?.enabled === false) {
        const first = targets[0]!;
        commands.push({
          workspacePath: first.workspacePath,
          root: first.root,
          kind: "enabled",
          value: true,
        });
      }
      for (const item of targets) {
        if (item.trusted !== nextTrusted) {
          commands.push({
            workspacePath: item.workspacePath,
            root: item.root,
            kind: "trusted",
            value: nextTrusted,
          });
        }
      }
      if (commands.length > 0) void load(commands);
    },
    setAutoFetch(value: boolean, confirm: () => Promise<boolean>) {
      if (pending || !target || !supportsAutoFetch || value === snapshot?.autoFetchDependencies)
        return;
      if (value) {
        void load({ ...target, kind: "autoFetchDependencies", value, confirmed: true }, confirm);
      } else {
        void load({ ...target, kind: "autoFetchDependencies", value });
      }
    },
    retryDependencies() {
      if (!pending && target && dependencyStatus === "failed")
        void load({ ...target, kind: "retryDependencies" });
    },
    retryMemberDependencies(path: string) {
      const member = statuses.get(path);
      if (!pending && member?.root && member.dependencyStatus === "failed")
        void load({ workspacePath: path, root: member.root, kind: "retryDependencies" });
    },
    refresh: () => {
      if (pending) return;
      void load();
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
