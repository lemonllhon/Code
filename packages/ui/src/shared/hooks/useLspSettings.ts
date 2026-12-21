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
  const {
    statuses,
    livePhase,
    refresh: refreshMembers,
  } = useLspWorkspaceStatuses([workspacePath, ...otherPaths]);
  const seenLiveRef = useRef<{ owner: typeof settingService; workspacePath: string } | undefined>(
    undefined,
  );
  const selectDirectory = useSelectDirectory();
  const sequence = useRef(0);
  const inFlightMutationRef = useRef(0);
  const syncedLiveRef = useRef<
    | {
        owner: typeof settingService;
        workspacePath: string;
        configRevision?: string;
        mavenReadySynced?: boolean;
      }
    | undefined
  >(undefined);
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
      if (changes.length > 0) inFlightMutationRef.current++;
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
        // 修复：并发对齐 getLspSettings 与本机动态状态，确保配置版本号与其余项目目录状态同步落地，
        // 避免自写完成后误判外部变更或滞后计算全局服务可用态。
        const [response, latestStatuses] = await Promise.all([
          settingService.getLspSettings({ workspacePath }),
          refreshMembers(),
        ]);
        if (sequence.current !== request) return;
        // 旧 Host 可能只下发清单。仅兼容读取，不能把缺失字段当成可写的关闭状态。
        const supportsAutoFetch = response.autoFetchDependencies !== undefined;
        const input = supportsAutoFetch ? response : { ...response, autoFetchDependencies: false };
        if (!supportsAutoFetch) Reflect.deleteProperty(input, "cargoManifests");
        const snapshot = lspSettingsSnapshotSchema.parse(input);
        const latestPrimary = latestStatuses?.get(workspacePath);
        if (latestPrimary?.root !== undefined) {
          syncedLiveRef.current = {
            owner: settingService,
            workspacePath,
            configRevision: latestPrimary.configRevision,
            mavenReadySynced:
              latestPrimary.dependencyStatus === "ready" &&
              !snapshot.mavenDependenciesMissing &&
              snapshot.mavenStatus?.mode !== "synthetic",
          };
        }
        setState({ owner: settingService, snapshot, supportsAutoFetch, pending: false, result });
      } catch {
        if (sequence.current !== request) return;
        // 写入结果不明或复查失败时只允许刷新，不能重放安装或沿用旧快照。
        setState({ owner: settingService, pending: false });
      } finally {
        if (changes.length > 0) inFlightMutationRef.current--;
      }
    },
    [settingService, workspacePath, selectDirectory, refreshMembers],
  );

  const silentRefresh = useCallback(async () => {
    if (!settingService.getLspSettings || inFlightMutationRef.current > 0) return;
    const request = sequence.current;
    // 后台热刷 RPC 失败时保留既有已展示快照，交由后续事件或用户手动刷新兜底。
    const response = await settingService.getLspSettings({ workspacePath }).catch(() => undefined);
    if (!response || sequence.current !== request || inFlightMutationRef.current > 0) return;
    const supportsAutoFetch = response.autoFetchDependencies !== undefined;
    const normalized = supportsAutoFetch ? response : { ...response, autoFetchDependencies: false };
    if (!supportsAutoFetch) Reflect.deleteProperty(normalized, "cargoManifests");
    const parsed = lspSettingsSnapshotSchema.safeParse(normalized);
    if (!parsed.success) return;
    setState((previous) =>
      previous.owner === settingService && !previous.pending
        ? { ...previous, snapshot: parsed.data, supportsAutoFetch }
        : previous,
    );
  }, [settingService, workspacePath]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);

  const current = state.owner === settingService;
  const primaryLive = statuses.get(workspacePath);
  const hasPrimaryLive = primaryLive?.root !== undefined;
  useEffect(() => {
    if (
      !current ||
      state.pending ||
      !state.snapshot ||
      livePhase !== "ready" ||
      !hasPrimaryLive ||
      inFlightMutationRef.current > 0
    ) {
      return;
    }
    const prev = syncedLiveRef.current;
    const sameScope = prev?.owner === settingService && prev.workspacePath === workspacePath;
    if (!sameScope) {
      syncedLiveRef.current = {
        owner: settingService,
        workspacePath,
        configRevision: primaryLive.configRevision,
        mavenReadySynced: false,
      };
    }
    const prevRevision = sameScope ? prev.configRevision : primaryLive.configRevision;
    const revisionChanged =
      primaryLive.configRevision !== undefined && primaryLive.configRevision !== prevRevision;
    const authChanged =
      (primaryLive.trusted !== undefined && primaryLive.trusted !== state.snapshot.trusted) ||
      (primaryLive.enabled !== undefined && primaryLive.enabled !== state.snapshot.enabled);
    const mavenNeedsRefresh =
      primaryLive.dependencyStatus === "ready" &&
      Boolean(
        state.snapshot.mavenDependenciesMissing || state.snapshot.mavenStatus?.mode === "synthetic",
      ) &&
      !(sameScope && prev.mavenReadySynced);
    if (!revisionChanged && !authChanged && !mavenNeedsRefresh) return;
    syncedLiveRef.current = {
      owner: settingService,
      workspacePath,
      configRevision: primaryLive.configRevision,
      mavenReadySynced: mavenNeedsRefresh ? true : sameScope ? prev.mavenReadySynced : false,
    };
    void silentRefresh();
  }, [
    current,
    hasPrimaryLive,
    livePhase,
    primaryLive?.configRevision,
    primaryLive?.dependencyStatus,
    primaryLive?.enabled,
    primaryLive?.trusted,
    settingService,
    silentRefresh,
    state.pending,
    state.snapshot,
    workspacePath,
  ]);
  if (livePhase === "ready" || livePhase === "error") {
    seenLiveRef.current = { owner: settingService, workspacePath };
  }
  const hasSettledLiveOnce =
    seenLiveRef.current?.owner === settingService &&
    seenLiveRef.current.workspacePath === workspacePath;
  const supportsAutoFetch = current && state.supportsAutoFetch;
  // 区分三类动态阶段：未首次拿到实时状态（loading 且未曾结算，或旧 Host unsupported）可使用初始快照；
  // 已确认实时状态（含清空）或动态查询异常（error）时，绝不回退展示初始快照中的历史 ready 状态。
  const useLiveDependencyAuthority =
    Boolean(supportsAutoFetch) &&
    livePhase !== "unsupported" &&
    (livePhase === "ready" || livePhase === "error" || hasSettledLiveOnce);
  const snapshot =
    current && state.snapshot
      ? hasPrimaryLive
        ? {
            ...state.snapshot,
            ...(primaryLive.enabled !== undefined ? { enabled: primaryLive.enabled } : {}),
            ...(primaryLive.trusted !== undefined ? { trusted: primaryLive.trusted } : {}),
            dependencyStatus:
              primaryLive.trusted === false || primaryLive.enabled === false
                ? undefined
                : useLiveDependencyAuthority
                  ? livePhase === "ready"
                    ? primaryLive.dependencyStatus
                    : undefined
                  : state.snapshot.dependencyStatus,
          }
        : useLiveDependencyAuthority
          ? {
              ...state.snapshot,
              dependencyStatus: undefined,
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
    // 动态状态的读取阶段需要透出给设置页：error 阶段状态表为空，不能把缺失项解读为已停或已授权。
    livePhase,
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
