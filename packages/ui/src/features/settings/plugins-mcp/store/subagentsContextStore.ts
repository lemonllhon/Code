import { create } from "zustand";
import type { IBroadcastService, ISubagentsService } from "@lcode/services";
import {
  resolveModelPlanPolicy,
  resolvePlanRoleRule,
  getRemoteWorkspaceHostAuthority,
  normalizeAgentProviderToLCodeAgent,
  type AgentSummary,
  type AgentsCapability,
  type LCodeProvider,
} from "@lcode/shared";
import { logger } from "@/shared/lib/logger.js";

export const SUBAGENTS_STATE_BROADCAST_CHANNEL = "state:subagents";

interface SubagentsContextSnapshot {
  workspacePath: string;
  workspaceIdentity: string | null;
  provider: LCodeProvider;
  agents: (AgentSummary & { expectedRule?: ReturnType<typeof resolvePlanRoleRule> })[];
  autoRoleDelegation: boolean;
  capability: AgentsCapability | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

interface SubagentsContextStoreState {
  contexts: Record<string, SubagentsContextSnapshot>;
  initialize: (
    workspacePath: string,
    provider: LCodeProvider,
    subagentsService: ISubagentsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
  refresh: (
    workspacePath: string,
    provider: LCodeProvider,
    subagentsService: ISubagentsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
  /** 刷新所有已加载的本地工作区桶（用户级设置变更或全局自动分工切换后同步全部本地对话窗格）。 */
  refreshAllLocal: (subagentsService: ISubagentsService) => Promise<void>;
  /** 刷新与目标宿主机权威匹配的已加载桶（本地全桶，或同一 SSH/WSL/Docker 远端宿主机的多个工作区桶）。 */
  refreshHostBuckets: (
    subagentsService: ISubagentsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
  setEnabled: (
    workspacePath: string,
    provider: LCodeProvider,
    agentId: string,
    enabled: boolean,
    subagentsService: ISubagentsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
  setAutoRoleDelegation: (
    workspacePath: string,
    provider: LCodeProvider,
    enabled: boolean,
    subagentsService: ISubagentsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
}

const inFlightLoads = new Map<string, ReturnType<ISubagentsService["list"]>>();
const latestRequestIds = new Map<string, number>();
let nextRequestId = 0;

export function getSubagentsHostAuthority(workspaceIdentity?: string | null): string {
  const trimmed = workspaceIdentity?.trim();
  if (!trimmed) return "local";
  return getRemoteWorkspaceHostAuthority(trimmed) ?? trimmed;
}

export function broadcastSubagentsChanged(
  broadcastService: Pick<IBroadcastService, "send"> | undefined,
  workspaceIdentity?: string | null,
): void {
  if (!broadcastService) return;
  void broadcastService
    .send({
      channel: SUBAGENTS_STATE_BROADCAST_CHANNEL,
      payload: { hostAuthority: getSubagentsHostAuthority(workspaceIdentity) },
    })
    .catch(() => {
      // 跨窗口广播属于尽力同步，失败不影响当前窗口已落盘的权威状态。
    });
}

export function getSubagentsContextKey(
  workspacePath: string,
  provider: LCodeProvider,
  workspaceIdentity?: string | null,
): string {
  return `${workspaceIdentity?.trim() || workspacePath}::${normalizeAgentProviderToLCodeAgent(provider)}`;
}

function projectExpectedModels(
  agents: AgentSummary[],
  state: Parameters<typeof resolveModelPlanPolicy>[0],
  key: string,
) {
  const policy = resolveModelPlanPolicy(state, key);
  return agents.map((agent) => ({
    ...agent,
    expectedRule: resolvePlanRoleRule(policy, agent.id, agent.modelSelection),
  }));
}

function updateContext(
  state: SubagentsContextStoreState,
  key: string,
  update: SubagentsContextSnapshot,
): Pick<SubagentsContextStoreState, "contexts"> {
  return { contexts: { ...state.contexts, [key]: update } };
}

function loadAgents(
  key: string,
  workspacePath: string,
  provider: LCodeProvider,
  subagentsService: ISubagentsService,
  workspaceIdentity?: string,
  bypassCache = false,
): ReturnType<ISubagentsService["list"]> {
  if (!bypassCache) {
    const current = inFlightLoads.get(key);
    if (current) return current;
  }
  const request = subagentsService
    .list({ workspacePath, workspaceIdentity, provider })
    .finally(() => {
      if (inFlightLoads.get(key) === request) inFlightLoads.delete(key);
    });
  inFlightLoads.set(key, request);
  return request;
}

async function loadContext(
  params: {
    workspacePath: string;
    provider: LCodeProvider;
    subagentsService: ISubagentsService;
    workspaceIdentity?: string;
    bypassCache: boolean;
  },
  set: (
    updater: (state: SubagentsContextStoreState) => Partial<SubagentsContextStoreState>,
  ) => void,
  get: () => SubagentsContextStoreState,
): Promise<void> {
  const provider = normalizeAgentProviderToLCodeAgent(params.provider);
  const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
  const key = getSubagentsContextKey(params.workspacePath, provider, workspaceIdentity);
  const existing = get().contexts[key];
  const requestId = ++nextRequestId;
  latestRequestIds.set(key, requestId);
  set((state) =>
    updateContext(state, key, {
      workspacePath: params.workspacePath,
      workspaceIdentity: workspaceIdentity ?? null,
      provider,
      agents: existing?.agents ?? [],
      autoRoleDelegation: existing?.autoRoleDelegation ?? true,
      capability: existing?.capability ?? null,
      loading: existing?.loaded !== true,
      loaded: existing?.loaded ?? false,
      error: null,
    }),
  );
  try {
    const result = await loadAgents(
      key,
      params.workspacePath,
      provider,
      params.subagentsService,
      workspaceIdentity,
      params.bypassCache,
    );
    if (latestRequestIds.get(key) !== requestId) return;
    set((state) =>
      updateContext(state, key, {
        workspacePath: params.workspacePath,
        workspaceIdentity: workspaceIdentity ?? null,
        provider,
        // 这里只投影下一次委派的预计规则。已运行的实例使用会话事件确认的模型。
        agents: result.modelPlans
          ? projectExpectedModels(
              result.agents,
              result.modelPlans,
              workspaceIdentity ?? params.workspacePath,
            )
          : result.agents,
        autoRoleDelegation: result.autoRoleDelegation !== false,
        capability: result.capability,
        loading: false,
        loaded: true,
        error: null,
      }),
    );
  } catch (error) {
    if (latestRequestIds.get(key) !== requestId) return;
    const message = error instanceof Error ? error.message : String(error);
    logger.error("[subagents] workspace context load failed", {
      workspacePath: params.workspacePath,
      workspaceIdentity,
      provider,
      error: message,
    });
    set((state) =>
      updateContext(state, key, {
        ...(state.contexts[key] ?? {
          workspacePath: params.workspacePath,
          workspaceIdentity: workspaceIdentity ?? null,
          provider,
          agents: [],
          autoRoleDelegation: true,
          capability: null,
          loaded: false,
        }),
        loading: false,
        error: message,
      }),
    );
  }
}

function isSameHostBucket(
  bucket: SubagentsContextSnapshot,
  targetWorkspaceIdentity?: string,
): boolean {
  // 根因：远端 workspaceIdentity 包含具体路径，直接等值比较会导致同台 SSH/WSL/Docker 宿主机的多个工作区桶互不同步。
  // 修复依据：统一按宿主机权威（local 或 remote:<kind>:<authority>）归组。
  return (
    getSubagentsHostAuthority(bucket.workspaceIdentity) ===
    getSubagentsHostAuthority(targetWorkspaceIdentity)
  );
}

export const useSubagentsContextStore = create<SubagentsContextStoreState>((set, get) => ({
  contexts: {},
  async initialize(workspacePath, provider, subagentsService, workspaceIdentity) {
    const key = getSubagentsContextKey(workspacePath, provider, workspaceIdentity);
    const existing = get().contexts[key];
    // 根因：此前仅判 `if (existing) return`，导致首次瞬时失败写入 `{ loaded: false, error }` 后永久锁死空态。
    // 修复依据：仅在已加载成功或正在加载时短路，允许断线重连或重新挂载后自动恢复。
    if (existing && (existing.loaded || existing.loading)) return;
    await loadContext(
      { workspacePath, provider, subagentsService, workspaceIdentity, bypassCache: false },
      set,
      get,
    );
  },
  async refresh(workspacePath, provider, subagentsService, workspaceIdentity) {
    await loadContext(
      { workspacePath, provider, subagentsService, workspaceIdentity, bypassCache: true },
      set,
      get,
    );
  },
  async refreshAllLocal(subagentsService) {
    await get().refreshHostBuckets(subagentsService, undefined);
  },
  async refreshHostBuckets(subagentsService, workspaceIdentity) {
    const buckets = Object.values(get().contexts).filter(
      (snapshot) =>
        isSameHostBucket(snapshot, workspaceIdentity) && snapshot.workspacePath.trim().length > 0,
    );
    await Promise.all(
      buckets.map((snapshot) =>
        loadContext(
          {
            workspacePath: snapshot.workspacePath,
            provider: snapshot.provider,
            subagentsService,
            workspaceIdentity: snapshot.workspaceIdentity ?? undefined,
            bypassCache: true,
          },
          set,
          get,
        ),
      ),
    );
  },
  async setEnabled(workspacePath, provider, agentId, enabled, subagentsService, workspaceIdentity) {
    try {
      await subagentsService.setEnabled({ agentId, enabled });
      await get().refreshHostBuckets(subagentsService, workspaceIdentity);
    } catch (error) {
      const key = getSubagentsContextKey(workspacePath, provider, workspaceIdentity);
      const message = error instanceof Error ? error.message : String(error);
      set((state) => {
        const existing = state.contexts[key];
        return existing
          ? updateContext(state, key, { ...existing, loading: false, error: message })
          : {};
      });
    }
  },
  async setAutoRoleDelegation(
    workspacePath,
    provider,
    enabled,
    subagentsService,
    workspaceIdentity,
  ) {
    // 只更新同宿主机权威下的桶，并仅记录 autoRoleDelegation 字段用于精准回滚，避免覆写并发刷新的 agents 列表。
    const previousDelegation = new Map<string, boolean>();
    set((state) => {
      const nextContexts = { ...state.contexts };
      for (const [bucketKey, snapshot] of Object.entries(nextContexts)) {
        if (!isSameHostBucket(snapshot, workspaceIdentity)) continue;
        previousDelegation.set(bucketKey, snapshot.autoRoleDelegation);
        nextContexts[bucketKey] = { ...snapshot, autoRoleDelegation: enabled };
      }
      return { contexts: nextContexts };
    });
    try {
      await subagentsService.setAutoRoleDelegation({ enabled });
      await get().refreshHostBuckets(subagentsService, workspaceIdentity);
    } catch (error) {
      if (previousDelegation.size > 0) {
        set((state) => {
          const restored = { ...state.contexts };
          for (const [bucketKey, prevValue] of previousDelegation.entries()) {
            const current = restored[bucketKey];
            if (current) {
              restored[bucketKey] = { ...current, autoRoleDelegation: prevValue };
            }
          }
          return { contexts: restored };
        });
      }
      throw error;
    }
  },
}));
