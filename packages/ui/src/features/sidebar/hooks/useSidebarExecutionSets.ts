import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  executionSetSnapshotSchema,
  sidebarEntryKey,
  type ExecutionSetSnapshot,
  type SidebarEntryRef,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { SidebarWorktreesResult } from "./useSidebarWorktrees.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { scopeKey, executionSetRef } from "@/features/sidebar/tree/sidebarReferences.js";
import type { IServiceAccessor } from "@lcode/services";
import { diffSidebarScopeSignatures } from "./sidebarScopeDiff.js";
export interface SidebarExecutionSetEntry {
  snapshot: ExecutionSetSnapshot;
  origin: WorkspaceTabState;
}
type ExecutionSetService = NonNullable<IServiceAccessor["projectExecutionSetService"]>;
type ExecutionSetCapabilities = Awaited<ReturnType<ExecutionSetService["capabilities"]>>;

const serviceIds = new WeakMap<object, number>();
let nextServiceId = 1;
function getServiceIdentity(service: object | undefined): number {
  if (!service) return 0;
  let id = serviceIds.get(service);
  if (id === undefined) {
    id = nextServiceId++;
    serviceIds.set(service, id);
  }
  return id;
}

// 修复依据：capabilities() 是 Host/服务级能力协商，原先 refresh() 与订阅 useEffect 按项目逐一
// 重复调用同一 service，导致同 Host 多项目瞬间并发 8-10 次相同 RPC。按 service 实例做单飞缓存，
// 失败时清除缓存以允许后续重试，不跨 Host 共享。
const capabilitiesCache = new WeakMap<object, Promise<ExecutionSetCapabilities>>();
export function getExecutionSetCapabilities(
  service: ExecutionSetService,
): Promise<ExecutionSetCapabilities> {
  const cached = capabilitiesCache.get(service);
  if (cached) return cached;
  const promise = service.capabilities().catch((error) => {
    if (capabilitiesCache.get(service) === promise) capabilitiesCache.delete(service);
    throw error;
  });
  capabilitiesCache.set(service, promise);
  return promise;
}

// 修复依据：启动与窗口恢复阶段多个订阅/刷新会瞬间并发查询同一 (service, scopeKey) 的 list，
// 在途期间按 service+scope 做单飞去重，完成后立即移出以保证后续增量变化拿到最新快照。
const inFlightListCache = new WeakMap<object, Map<string, Promise<ExecutionSetSnapshot[]>>>();
export function listExecutionSetsSingleFlight(
  service: ExecutionSetService,
  key: string,
  origin: Pick<WorkspaceTabState, "workspacePath" | "workspaceIdentity">,
): Promise<ExecutionSetSnapshot[]> {
  let bucket = inFlightListCache.get(service);
  if (!bucket) {
    bucket = new Map();
    inFlightListCache.set(service, bucket);
  }
  const existing = bucket.get(key);
  if (existing) return existing;
  const flight = service
    .list({
      workspacePath: origin.workspacePath,
      workspaceIdentity: origin.workspaceIdentity,
    })
    .then((list) =>
      list
        .map((snapshot) => executionSetSnapshotSchema.parse(snapshot))
        .filter((snapshot) => !snapshot.deletedAt),
    )
    .finally(() => {
      if (bucket?.get(key) === flight) bucket.delete(key);
    });
  bucket.set(key, flight);
  return flight;
}

export function useSidebarExecutionSets(
  projects: WorkspaceTabState[],
  lookup: SidebarWorktreesResult["lookup"],
) {
  const [entries, setEntries] = useState<SidebarExecutionSetEntry[]>([]);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<string[]>([]);
  const [capabilityFailures, setCapabilityFailures] = useState<Record<string, string>>({});
  const [supported, setSupported] = useState<string[]>([]);
  const [emptyDeletion, setEmptyDeletion] = useState<string[]>([]);
  const [deletion, setDeletion] = useState<string[]>([]);
  const [deletedReferences, setDeletedReferences] = useState<SidebarEntryRef[]>([]);
  const revisions = useWorktreeLifecycleStore((state) => state.revisions);
  const tickets = useRef(new Map<string, number>());
  const capabilityOwners = useRef(
    new Map<string, IServiceAccessor["projectExecutionSetService"]>(),
  );
  const observed = useRef(new WeakMap<object, Map<string, number>>());
  const completedReads = useRef(new Map<string, IServiceAccessor["projectExecutionSetService"]>());
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;
  // 修复依据：仅当项目范围集合或各范围解析到的 service 实例发生变化时才触发重查与重订阅，
  // 避免父组件无关状态渲染生成新 projects/lookup 引用引发 projectExecutionSet.list/onDidChange 风暴。
  const scopeServiceSignature = useMemo(
    () =>
      JSON.stringify(
        projects.map((origin) => {
          const key = scopeKey(origin);
          return [
            key,
            origin.workspacePath,
            origin.workspaceIdentity ?? "",
            getServiceIdentity(lookup.get(key)?.services.projectExecutionSetService),
          ];
        }),
      ),
    [projects, lookup],
  );
  const scopeSignatures = useMemo(() => {
    const map = new Map<string, string>();
    for (const origin of projects) {
      const key = scopeKey(origin);
      map.set(
        key,
        JSON.stringify([
          origin.workspacePath,
          origin.workspaceIdentity ?? "",
          getServiceIdentity(lookup.get(key)?.services.projectExecutionSetService),
          revisions[key] ?? 0,
        ]),
      );
    }
    return map;
  }, [projects, lookup, revisions]);
  const previousScopeSignaturesRef = useRef<Map<string, string> | null>(null);
  const refreshScopes = useCallback(async (scopes?: readonly string[]) => {
    const activeProjects = projectsRef.current;
    const activeLookup = lookupRef.current;
    const current = new Set(activeProjects.map(scopeKey));
    const scopeFilter = scopes ? new Set(scopes) : null;
    const targets = activeProjects.filter(
      (project) => !scopeFilter || scopeFilter.has(scopeKey(project)),
    );
    const requests = targets.map((origin) => {
      const key = scopeKey(origin),
        token = (tickets.current.get(key) ?? 0) + 1;
      tickets.current.set(key, token);
      return { origin, key, token };
    });
    setLoading((previous) => [
      ...new Set([
        ...previous.filter((key) => current.has(key)),
        ...requests.map((request) => request.key),
      ]),
    ]);
    if (requests.length === 0) {
      setEmptyDeletion((previous) => previous.filter((item) => current.has(item)));
      setDeletion((previous) => previous.filter((item) => current.has(item)));
      setSupported((previous) => previous.filter((item) => current.has(item)));
      setFailures((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([item]) => current.has(item))),
      );
      setEntries((previous) => previous.filter((entry) => current.has(scopeKey(entry.origin))));
      return;
    }
    for (let offset = 0; offset < requests.length; offset += 4)
      await Promise.all(
        requests.slice(offset, offset + 4).map(async ({ origin, key, token }) => {
          const service = activeLookup.get(key)?.services.projectExecutionSetService;
          let snapshots: ExecutionSetSnapshot[] | undefined;
          let reason: string | undefined;
          let capabilityFailure: string | undefined;
          let available = false;
          let canDeleteEmpty = false;
          let canDelete = false;
          try {
            const capabilities = service ? await getExecutionSetCapabilities(service) : undefined;
            if (service && capabilities?.protocolVersion === 1) {
              available = true;
              canDeleteEmpty = capabilities.emptyDeletion === true;
              canDelete = capabilities.deletion === true;
              snapshots = await listExecutionSetsSingleFlight(service, key, origin);
            }
          } catch (error) {
            // 中文依据：旧 Host 不支持能力协商属于不可用，已协商成功后的读取失败才归属具体项目。
            const message = error instanceof Error ? error.message : String(error);
            if (available) reason = message;
            else capabilityFailure = message;
          }
          if (tickets.current.get(key) !== token) return;
          completedReads.current.set(key, service);
          if (available) capabilityOwners.current.set(key, service);
          else capabilityOwners.current.delete(key);
          setEmptyDeletion((previous) => [
            ...previous.filter((item) => current.has(item) && item !== key),
            ...(canDeleteEmpty ? [key] : []),
          ]);
          setDeletion((previous) => [
            ...previous.filter((item) => current.has(item) && item !== key),
            ...(canDelete ? [key] : []),
          ]);
          setSupported((previous) => [
            ...previous.filter((item) => current.has(item) && item !== key),
            ...(available ? [key] : []),
          ]);
          setFailures((previous) => {
            const next = Object.fromEntries(
              Object.entries(previous).filter(([item]) => current.has(item) && item !== key),
            );
            if (reason) next[key] = reason;
            return next;
          });
          setCapabilityFailures((previous) => {
            const next = { ...previous };
            if (capabilityFailure) next[key] = capabilityFailure;
            else delete next[key];
            return next;
          });
          setEntries((previous) => [
            ...previous.filter(
              (entry) =>
                current.has(scopeKey(entry.origin)) &&
                (scopeKey(entry.origin) !== key || !snapshots),
            ),
            ...(snapshots?.map((snapshot) => ({ snapshot, origin })) ?? []),
          ]);
          setLoading((previous) => previous.filter((item) => current.has(item) && item !== key));
        }),
      );
  }, []);
  const refresh = useCallback(
    (scope?: string) => refreshScopes(scope ? [scope] : undefined),
    [refreshScopes],
  );
  useEffect(() => {
    const diff = diffSidebarScopeSignatures(previousScopeSignaturesRef.current, scopeSignatures);
    previousScopeSignaturesRef.current = new Map(scopeSignatures);
    for (const removedKey of diff.removedScopes) {
      tickets.current.set(removedKey, (tickets.current.get(removedKey) ?? 0) + 1);
      completedReads.current.delete(removedKey);
      capabilityOwners.current.delete(removedKey);
    }
    if (diff.fullRefresh) {
      void refreshScopes();
      return;
    }
    if (diff.changedScopes.length > 0 || diff.removedScopes.length > 0) {
      void refreshScopes(diff.changedScopes);
    }
  }, [refreshScopes, scopeSignatures]);
  useEffect(
    () => () => {
      for (const [key, token] of tickets.current) tickets.current.set(key, token + 1);
    },
    [],
  );
  useEffect(() => {
    let active = true;
    const subscriptions: Array<{ dispose(): void }> = [];
    // 修复依据：同一 Host 的多个项目共享同一个 projectExecutionSetService 实例；按 service 分组只建立
    // 1 条 onDidChange 订阅并按 scopeKey 路由，消除同 Host 5× 重复订阅风暴。
    const projectsByService = new Map<ExecutionSetService, Map<string, WorkspaceTabState>>();
    for (const origin of projectsRef.current) {
      const key = scopeKey(origin);
      const service = lookupRef.current.get(key)?.services.projectExecutionSetService;
      if (!service) continue;
      let bucket = projectsByService.get(service);
      if (!bucket) {
        bucket = new Map();
        projectsByService.set(service, bucket);
      }
      bucket.set(key, origin);
    }
    for (const [service, originsByScope] of projectsByService) {
      const scopeKeys = [...originsByScope.keys()];
      void getExecutionSetCapabilities(service)
        .then((capabilities) => {
          if (!active || capabilities.protocolVersion !== 1) return;
          // 中文依据：首次订阅回放可先于 list 返回并使其失效，删除能力不能依赖那次列表成功写回。
          setEmptyDeletion((previous) => [
            ...previous.filter((item) => !originsByScope.has(item)),
            ...(capabilities.emptyDeletion ? scopeKeys : []),
          ]);
          setDeletion((previous) => [
            ...previous.filter((item) => !originsByScope.has(item)),
            ...(capabilities.deletion ? scopeKeys : []),
          ]);
          subscriptions.push(
            service.onDidChange((raw) => {
              const parsed = executionSetSnapshotSchema.safeParse(raw);
              if (!active || !parsed.success) return;
              const key = scopeKey(parsed.data.origin);
              const origin = originsByScope.get(key);
              if (!origin) return;
              let seen = observed.current.get(service);
              if (!seen) {
                seen = new Map();
                observed.current.set(service, seen);
              }
              const revisionKey = `${key}\0${parsed.data.id}`;
              // 中文依据：移除行后仍保留该服务的已见 revision，防止迟到的旧订阅快照复活删除墓碑。
              if ((seen.get(revisionKey) ?? -1) >= parsed.data.revision) return;
              seen.set(revisionKey, parsed.data.revision);
              if (parsed.data.deletedAt) {
                const ref = executionSetRef({ snapshot: parsed.data, origin });
                setDeletedReferences((previous) => [
                  ...previous.filter((item) => sidebarEntryKey(item) !== sidebarEntryKey(ref)),
                  ref,
                ]);
              }
              // 中文依据：订阅事件可能早于较旧 list 的响应；递增同来源代际，防止旧列表覆盖新准备进度。
              tickets.current.set(key, (tickets.current.get(key) ?? 0) + 1);
              setLoading((previous) => previous.filter((item) => item !== key));
              setSupported((previous) => [...new Set([...previous, key])]);
              capabilityOwners.current.set(key, service);
              setFailures((previous) => {
                const next = { ...previous };
                delete next[key];
                return next;
              });
              setEntries((previous) => {
                const current = previous.find(
                  (entry) => entry.snapshot.id === parsed.data.id && scopeKey(entry.origin) === key,
                );
                if (current && current.snapshot.revision > parsed.data.revision) return previous;
                return [
                  ...previous.filter((entry) => entry !== current),
                  ...(parsed.data.deletedAt ? [] : [{ snapshot: parsed.data, origin }]),
                ];
              });
              // 单条事件可以使在途列表过期，但它不能证明整个项目的候选已读完。
              if (completedReads.current.get(key) !== service) void refresh(key);
            }),
          );
        })
        .catch(() => {
          /* 旧 Host 没有工作集事件；不建立另一份来源事实。 */
        });
    }
    return () => {
      active = false;
      subscriptions.forEach((subscription) => subscription.dispose());
    };
  }, [scopeServiceSignature, refresh]);
  // 中文依据：catalog 会回写 Context；能力投影必须缓存，否则新数组会触发 catalog 更新回环。
  const currentSupported = useMemo(
    () =>
      supported.filter(
        (key) =>
          Boolean(lookup.get(key)?.services.projectExecutionSetService) &&
          capabilityOwners.current.get(key) ===
            lookup.get(key)?.services.projectExecutionSetService,
      ),
    [supported, lookup],
  );
  return {
    entries,
    failures,
    loading,
    supported: currentSupported,
    capabilityFailures,
    hasRead: (key: string) =>
      completedReads.current.has(key) &&
      completedReads.current.get(key) === lookup.get(key)?.services.projectExecutionSetService,
    emptyDeletion: emptyDeletion.filter((key) => currentSupported.includes(key)),
    deletion: deletion.filter((key) => currentSupported.includes(key)),
    deletedReferences,
    refresh,
    lookup,
  };
}
export type SidebarExecutionSetsResult = ReturnType<typeof useSidebarExecutionSets>;
