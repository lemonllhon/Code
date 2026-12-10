import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorktreeBinding, IServiceAccessor } from "@lcode/services";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { sidebarEntryKey, type SidebarEntryRef } from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { buildWorkspaceServiceLookup } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { diffSidebarScopeSignatures } from "./sidebarScopeDiff.js";

export interface SidebarWorktreeEntry {
  binding: WorktreeBinding;
  origin: WorkspaceTabState;
  sourceKey?: string;
}
export interface SidebarWorktreesResult {
  deletedReferences: SidebarEntryRef[];
  unavailableScopeKeys: string[];
  entries: SidebarWorktreeEntry[];
  loading: boolean;
  loadingScopeKeys: string[];
  failures: Record<string, string>;
  errors: string[];
  refresh: (scopeKey?: string) => Promise<void>;
  lookup: Map<
    string,
    { services: IServiceAccessor; remoteSessionId?: string; isRemoteWorkspace: boolean }
  >;
}

const worktreeServiceIds = new WeakMap<object, number>();
let nextWorktreeServiceId = 1;
function getWorktreeServiceId(service: object | undefined): number {
  if (!service) return 0;
  let id = worktreeServiceIds.get(service);
  if (id === undefined) {
    id = nextWorktreeServiceId++;
    worktreeServiceIds.set(service, id);
  }
  return id;
}

const inFlightWorktreeLists = new WeakMap<object, Map<string, Promise<WorktreeBinding[]>>>();

// 原因：侧栏与会话配置等 hook 在启动期会同毫秒为相同工作区并发调用 worktree.list。
// 按 (worktreeService, workspaceKey) 复用在途 Promise，不缓存陈旧结果且消除并发风暴。
function listWorktreesDeduplicated(
  service: NonNullable<IServiceAccessor["worktreeService"]>,
  scope: { workspacePath: string; workspaceIdentity?: string },
): Promise<WorktreeBinding[]> {
  const key = scope.workspaceIdentity?.trim() || scope.workspacePath;
  let byScope = inFlightWorktreeLists.get(service);
  if (!byScope) {
    byScope = new Map();
    inFlightWorktreeLists.set(service, byScope);
  }
  const existing = byScope.get(key);
  if (existing) return existing;
  const request = service.list(scope).finally(() => {
    if (byScope.get(key) === request) byScope.delete(key);
  });
  byScope.set(key, request);
  return request;
}

/** 工作树列表只读投影；每个身份使用已有 Host attachment，断连不查询本机。 */
export function useSidebarWorktrees(
  tabs: WorkspaceTabState[],
  includeExecutionSets = false,
): SidebarWorktreesResult {
  const base = useBaseWorkspaceServices();
  const sessionsById = useRemoteWorkspaceSessionStore((s) => s.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (s) => s.sessionIdByWorkspaceIdentity,
  );
  const sessionIdByWorkspacePath = useRemoteWorkspaceSessionStore(
    (s) => s.sessionIdByWorkspacePath,
  );
  const revisions = useWorktreeLifecycleStore((s) => s.revisions);
  const lookup = useMemo(
    () =>
      buildWorkspaceServiceLookup(tabs, base, {
        sessionsById,
        sessionIdByWorkspaceIdentity,
        sessionIdByWorkspacePath,
      }),
    [tabs, base, sessionsById, sessionIdByWorkspaceIdentity, sessionIdByWorkspacePath],
  );
  const [state, setState] = useState<{
    entries: SidebarWorktreeEntry[];
    loading: boolean;
    loadingScopeKeys: string[];
    failures: Record<string, string>;
    errors: string[];
    unavailableScopeKeys: string[];
    deletedReferences: SidebarEntryRef[];
  }>({
    entries: [],
    loading: true,
    loadingScopeKeys: [],
    failures: {},
    errors: [],
    unavailableScopeKeys: [],
    deletedReferences: [],
  });
  const tickets = useRef(new Map<string, number>());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;
  // 修复依据：单个远端工作区连接或单个项目 lifecycle revision 变化时，不能重刷其余 20+ 个未变化工作区；
  // 按每个 scope 独立记录服务与 revision 签名，仅对新增/变更的 scope 发起 worktree.list，移除项原地裁剪。
  const scopeSignatures = useMemo(() => {
    const map = new Map<string, string>();
    for (const tab of tabs) {
      const key = tab.workspaceIdentity?.trim() || tab.workspacePath;
      const resolved = lookup.get(key);
      map.set(
        key,
        JSON.stringify([
          includeExecutionSets,
          tab.workspacePath,
          resolved?.remoteSessionId ?? tab.remoteSessionId ?? "",
          getWorktreeServiceId(resolved?.services.worktreeService),
          revisions[key] ?? 0,
        ]),
      );
    }
    return map;
  }, [tabs, lookup, includeExecutionSets, revisions]);
  const previousScopeSignaturesRef = useRef<Map<string, string> | null>(null);
  const previousIncludeExecutionSetsRef = useRef(includeExecutionSets);
  const refreshScopes = useCallback(
    async (scopes?: readonly string[]) => {
      const currentTabs = tabsRef.current;
      const currentLookup = lookupRef.current;
      const currentKeys = new Set(
        currentTabs.map((tab) => tab.workspaceIdentity?.trim() || tab.workspacePath),
      );
      const scopeFilter = scopes ? new Set(scopes) : null;
      const requested = currentTabs.filter(
        (tab) =>
          !scopeFilter || scopeFilter.has(tab.workspaceIdentity?.trim() || tab.workspacePath),
      );
      const requests = requested.map((origin) => {
        const key = origin.workspaceIdentity?.trim() || origin.workspacePath;
        const token = (tickets.current.get(key) ?? 0) + 1;
        tickets.current.set(key, token);
        return { origin, key, token };
      });
      setState((s) => {
        const loadingScopeKeys = [
          ...new Set([
            ...s.loadingScopeKeys.filter((key) => currentKeys.has(key)),
            ...requests.map((r) => r.key),
          ]),
        ];
        return { ...s, loading: loadingScopeKeys.length > 0, loadingScopeKeys };
      });
      const results = await Promise.all(
        requests.map(async ({ origin, key, token }) => {
          const service = currentLookup.get(key)?.services.worktreeService;
          if (!service)
            return {
              key,
              token,
              entries: [] as SidebarWorktreeEntry[],
              // 历史远端没有 attachment 属于正常未连接，不能伪造读取异常；仍保留已知工作树。
              unavailable: true,
              error: undefined,
            };
          try {
            const bindings = await listWorktreesDeduplicated(service, {
              workspacePath: origin.workspacePath,
              workspaceIdentity: origin.workspaceIdentity,
            });
            return {
              key,
              token,
              unavailable: false,
              entries: bindings
                // 原因：侧栏按协作组展示，管理页则必须能读取每个仓库的真实 binding。
                .filter(
                  (binding) => includeExecutionSets || binding.ownerRef?.kind !== "executionSet",
                )
                .map((binding) => {
                  const originKey =
                    binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath;
                  const project = currentTabs.find(
                    (tab) => (tab.workspaceIdentity?.trim() || tab.workspacePath) === originKey,
                  );
                  // list 同时接受原项目与执行 scope；一棵树只按 owner 原项目展示一次，不能复制成两个树项。
                  const canonicalOrigin = project ?? {
                    ...origin,
                    workspacePath: binding.originalWorkspacePath,
                    workspaceIdentity: binding.originalWorkspaceIdentity,
                    remoteSessionId: currentLookup.get(key)?.remoteSessionId,
                    label:
                      binding.originalWorkspacePath.replace(/\\/gu, "/").split("/").at(-1) ||
                      origin.label,
                  };
                  return { binding, origin: canonicalOrigin, sourceKey: project ? originKey : key };
                }),
              error: undefined,
            };
          } catch (error) {
            return {
              key,
              token,
              unavailable: true,
              entries: [] as SidebarWorktreeEntry[],
              error: getErrorMessage(error) || String(error) || "Unknown error",
            };
          }
        }),
      );
      // 不同来源可以同时重新读取；仅丢弃同一来源过期的响应，不能让另一来源的刷新取消本次结果。
      const accepted = results.filter((result) => tickets.current.get(result.key) === result.token);
      if (!accepted.length && requests.length) return;
      setState((previous) => {
        const entries = new Map<string, SidebarWorktreeEntry>();
        const deleted = new Map<string, SidebarEntryRef>();
        const updatedKeys = new Set(accepted.map((result) => result.key));
        const sourceKey = (entry: SidebarWorktreeEntry) =>
          entry.sourceKey ?? (entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath);
        for (const entry of previous.entries)
          if (currentKeys.has(sourceKey(entry)) && !updatedKeys.has(sourceKey(entry)))
            entries.set(
              JSON.stringify([
                entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath,
                entry.binding.id,
              ]),
              entry,
            );
        for (const ref of previous.deletedReferences)
          if (
            ref.kind === "worktree" &&
            !updatedKeys.has(ref.origin.workspaceIdentity?.trim() || ref.origin.workspacePath)
          )
            deleted.set(sidebarEntryKey(ref), ref);
        const failures = Object.fromEntries(
          Object.entries(previous.failures).filter(
            ([key]) => currentKeys.has(key) && !updatedKeys.has(key),
          ),
        );
        const unavailableKeys = new Set(
          previous.unavailableScopeKeys.filter(
            (key) => currentKeys.has(key) && !updatedKeys.has(key),
          ),
        );
        for (const result of accepted) {
          if (result.error) failures[result.key] = result.error;
          if (result.unavailable) unavailableKeys.add(result.key);
          // owner 读取失败时保留同 scope 的已知分类，避免其它视图把工作树暂时当成普通项目。
          const values = result.unavailable
            ? previous.entries.filter(
                (e) =>
                  (e.sourceKey ??
                    (e.origin.workspaceIdentity?.trim() || e.origin.workspacePath)) === result.key,
              )
            : result.entries;
          for (const entry of values) {
            if (entry.binding.status === "deleted") {
              const ref: SidebarEntryRef = {
                kind: "worktree",
                origin: {
                  workspacePath: entry.origin.workspacePath,
                  ...(entry.origin.workspaceIdentity
                    ? { workspaceIdentity: entry.origin.workspaceIdentity }
                    : {}),
                },
                bindingId: entry.binding.id,
              };
              deleted.set(sidebarEntryKey(ref), ref);
              continue;
            }
            entries.set(
              JSON.stringify([
                entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath,
                entry.binding.id,
              ]),
              entry,
            );
          }
        }
        const loadingScopeKeys = previous.loadingScopeKeys.filter(
          (key) => currentKeys.has(key) && !updatedKeys.has(key),
        );
        // 中文依据：局部刷新先保留其它来源再追加结果会让未手排的树换位；
        // 按完整身份保留已有投影槽位，仅把新 binding 追加，删除仍以 owner 结果为准。
        const orderedEntries = previous.entries.flatMap((entry) => {
          const key = JSON.stringify([
            entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath,
            entry.binding.id,
          ]);
          const next = entries.get(key);
          entries.delete(key);
          return next ? [next] : [];
        });
        return {
          entries: [...orderedEntries, ...entries.values()],
          loading: loadingScopeKeys.length > 0,
          loadingScopeKeys,
          failures,
          errors: [...new Set(Object.values(failures))],
          unavailableScopeKeys: [...unavailableKeys],
          deletedReferences: [...deleted.values()],
        };
      });
    },
    [includeExecutionSets],
  );
  const refresh = useCallback(
    (scope?: string) => refreshScopes(scope ? [scope] : undefined),
    [refreshScopes],
  );
  useEffect(() => {
    const modeChanged = previousIncludeExecutionSetsRef.current !== includeExecutionSets;
    previousIncludeExecutionSetsRef.current = includeExecutionSets;
    const diff = diffSidebarScopeSignatures(
      modeChanged ? null : previousScopeSignaturesRef.current,
      scopeSignatures,
    );
    previousScopeSignaturesRef.current = new Map(scopeSignatures);
    for (const removedKey of diff.removedScopes) {
      tickets.current.set(removedKey, (tickets.current.get(removedKey) ?? 0) + 1);
    }
    if (diff.fullRefresh) {
      void refreshScopes();
      return;
    }
    if (diff.changedScopes.length > 0 || diff.removedScopes.length > 0) {
      void refreshScopes(diff.changedScopes);
    }
  }, [includeExecutionSets, refreshScopes, scopeSignatures]);
  useEffect(
    () => () => {
      for (const [key, token] of tickets.current) tickets.current.set(key, token + 1);
    },
    [],
  );
  const ownerLookup = useMemo(() => {
    const result = new Map(lookup);
    for (const entry of state.entries) {
      const key = entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath;
      const source = lookup.get(entry.sourceKey ?? key);
      if (source) result.set(key, source);
    }
    return result;
  }, [lookup, state.entries]);
  return { ...state, refresh, lookup: ownerLookup };
}
