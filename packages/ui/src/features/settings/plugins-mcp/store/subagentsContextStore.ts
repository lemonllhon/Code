import { create } from "zustand";
import type { ISubagentsService } from "@lcode/services";
import {
  normalizeAgentProviderToLCodeAgent,
  type AgentSummary,
  type AgentsCapability,
  type LCodeProvider,
} from "@lcode/shared";
import { logger } from "@/shared/lib/logger.js";

interface SubagentsContextSnapshot {
  workspacePath: string;
  workspaceIdentity: string | null;
  provider: LCodeProvider;
  agents: AgentSummary[];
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

export function getSubagentsContextKey(
  workspacePath: string,
  provider: LCodeProvider,
  workspaceIdentity?: string | null,
): string {
  return `${workspaceIdentity?.trim() || workspacePath}::${normalizeAgentProviderToLCodeAgent(provider)}`;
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
        agents: result.agents,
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
  const normalizedTarget = targetWorkspaceIdentity?.trim() || null;
  if (normalizedTarget === null) {
    return bucket.workspaceIdentity === null;
  }
  return bucket.workspaceIdentity === normalizedTarget;
}

export const useSubagentsContextStore = create<SubagentsContextStoreState>((set, get) => ({
  contexts: {},
  async initialize(workspacePath, provider, subagentsService, workspaceIdentity) {
    const key = getSubagentsContextKey(workspacePath, provider, workspaceIdentity);
    // 多个可见 pane 会各自挂载 Subagents 消费者。旧单例把“当前 workspace”
    // 当成全局可变字段，跨 workspace pane 会互相触发 initialize；按 workspaceKey+provider
    // 分桶后，每个 effect 只订阅自己的稳定快照。
    if (get().contexts[key]) return;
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
    const localBuckets = Object.values(get().contexts).filter(
      (snapshot) => snapshot.workspaceIdentity === null && snapshot.workspacePath.trim().length > 0,
    );
    await Promise.all(
      localBuckets.map((snapshot) =>
        loadContext(
          {
            workspacePath: snapshot.workspacePath,
            provider: snapshot.provider,
            subagentsService,
            workspaceIdentity: undefined,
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
      await get().refresh(workspacePath, provider, subagentsService, workspaceIdentity);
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
    // 根因：此前乐观更新遍历所有上下文桶，会把本地切换误写入远端工作区桶且失败时只回滚单桶。
    // 修复依据：只更新同宿主机范围的桶，完整记录变更前快照并在失败时全量回滚。
    const previousBuckets = new Map<string, SubagentsContextSnapshot>();
    set((state) => {
      const nextContexts = { ...state.contexts };
      for (const [bucketKey, snapshot] of Object.entries(nextContexts)) {
        if (!isSameHostBucket(snapshot, workspaceIdentity)) continue;
        previousBuckets.set(bucketKey, snapshot);
        nextContexts[bucketKey] = { ...snapshot, autoRoleDelegation: enabled };
      }
      return { contexts: nextContexts };
    });
    try {
      await subagentsService.setAutoRoleDelegation({ enabled });
      if (!workspaceIdentity?.trim()) {
        await get().refreshAllLocal(subagentsService);
      } else {
        await get().refresh(workspacePath, provider, subagentsService, workspaceIdentity);
      }
    } catch (error) {
      if (previousBuckets.size > 0) {
        set((state) => {
          const restored = { ...state.contexts };
          for (const [bucketKey, snapshot] of previousBuckets.entries()) {
            restored[bucketKey] = snapshot;
          }
          return { contexts: restored };
        });
      }
      throw error;
    }
  },
}));
