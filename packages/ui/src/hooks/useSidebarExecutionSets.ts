import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  executionSetSnapshotSchema,
  sidebarEntryKey,
  type ExecutionSetSnapshot,
  type SidebarEntryRef,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import type { SidebarWorktreesResult } from "./useSidebarWorktrees.js";
import { useWorktreeLifecycleStore } from "@/store/worktreeLifecycleStore.js";
import { scopeKey, executionSetRef } from "@/WorkspaceSidebar/sidebarReferences.js";
import type { IServiceAccessor } from "@lcode/services";
export interface SidebarExecutionSetEntry {
  snapshot: ExecutionSetSnapshot;
  origin: WorkspaceTabState;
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
  const refresh = useCallback(
    async (scope?: string) => {
      const current = new Set(projects.map(scopeKey));
      const targets = projects.filter((project) => !scope || scopeKey(project) === scope);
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
      for (let offset = 0; offset < requests.length; offset += 4)
        await Promise.all(
          requests.slice(offset, offset + 4).map(async ({ origin, key, token }) => {
            const service = lookup.get(key)?.services.projectExecutionSetService;
            let snapshots: ExecutionSetSnapshot[] | undefined;
            let reason: string | undefined;
            let capabilityFailure: string | undefined;
            let available = false;
            let canDeleteEmpty = false;
            let canDelete = false;
            try {
              const capabilities = await service?.capabilities();
              if (service && capabilities?.protocolVersion === 1) {
                available = true;
                canDeleteEmpty = capabilities.emptyDeletion === true;
                canDelete = capabilities.deletion === true;
                snapshots = (
                  await service.list({
                    workspacePath: origin.workspacePath,
                    workspaceIdentity: origin.workspaceIdentity,
                  })
                )
                  .map((snapshot) => executionSetSnapshotSchema.parse(snapshot))
                  .filter((snapshot) => !snapshot.deletedAt);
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
    },
    [projects, lookup],
  );
  useEffect(() => {
    void refresh();
    return () => {
      for (const [key, token] of tickets.current) tickets.current.set(key, token + 1);
    };
  }, [refresh, revisions]);
  useEffect(() => {
    let active = true;
    const subscriptions: Array<{ dispose(): void }> = [];
    for (const origin of projects) {
      const service = lookup.get(scopeKey(origin))?.services.projectExecutionSetService;
      if (!service) continue;
      void service
        .capabilities()
        .then((capabilities) => {
          if (!active || capabilities.protocolVersion !== 1) return;
          // 中文依据：首次订阅回放可先于 list 返回并使其失效，删除能力不能依赖那次列表成功写回。
          const key = scopeKey(origin);
          setEmptyDeletion((previous) => [
            ...previous.filter((item) => item !== key),
            ...(capabilities.emptyDeletion ? [key] : []),
          ]);
          setDeletion((previous) => [
            ...previous.filter((item) => item !== key),
            ...(capabilities.deletion ? [key] : []),
          ]);
          subscriptions.push(
            service.onDidChange((raw) => {
              const parsed = executionSetSnapshotSchema.safeParse(raw);
              if (!active || !parsed.success || scopeKey(parsed.data.origin) !== scopeKey(origin))
                return;
              let seen = observed.current.get(service);
              if (!seen) {
                seen = new Map();
                observed.current.set(service, seen);
              }
              const revisionKey = `${scopeKey(origin)}\0${parsed.data.id}`;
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
              const key = scopeKey(origin);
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
                  (entry) =>
                    entry.snapshot.id === parsed.data.id &&
                    scopeKey(entry.origin) === scopeKey(origin),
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
  }, [projects, lookup, refresh]);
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
