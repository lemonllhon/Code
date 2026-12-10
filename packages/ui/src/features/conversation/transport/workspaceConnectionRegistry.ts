// 按 endpoint + workspaceKey 复用的 conversation 连接注册表（引用计数 + keep-warm）
// ——分屏多 pane 跨 workspace 的连接层。
// 同一 endpoint 同一 workspace 的多个 pane 共享一条 transport + 一个 SessionDataLayer
// （同 session 多 pane 由 layer 内 per-topic refCount 单订阅收口，不触发 CLI
// (connectionId, topic) 重订阅替换）。与 sessionsIndexRegistry 同构，多两点：
// - 30s keep-warm：refCount 归零不立即 dispose（防 pane 关/开、布局调整抖动）；
// - agentService 换代：远程条目保持 layer/transport 身份并单向切换最新 proxy；
//   本地 __base__ 用新 service 重建条目。
import type { ILCodeAgentService } from "@lcode/services";
import type { ConversationStoreState } from "@/features/conversation/timeline/conversationProjectionStore.js";
import { createAgentConversationTransport } from "./agentConversationTransport.js";
import { remoteAgentServiceGeneration } from "@/features/remote-connection/model/remoteAgentServiceGeneration.js";
import { ReplaceableConversationTransport } from "./replaceableConversationTransport.js";
import { SessionDataLayer } from "./sessionDataLayer.js";
import type { ConversationTransport } from "./transport.js";
import { forgetSettledColdWorkspacePrewarm } from "@/features/composer/core/coldWorkspacePrewarmGate.js";
import { logger } from "@/shared/lib/logger.js";

/** 注册表需要的 agentService 窄面（= conversation transport 的依赖面，便于测试注入）。 */
export type WorkspaceConnectionAgentService = Pick<
  ILCodeAgentService,
  | "helloConversationV4"
  | "initializeConversationV4"
  | "subscribeConversationV4"
  | "resyncConversationV4"
  | "unsubscribeConversationV4"
  | "sendConversationCommandV4"
  | "queryConversationCommandsV4"
  | "conversationRowsRangeV4"
  | "conversationPlansV4"
  | "conversationWorkflowRunEventsV4"
  | "conversationWorkflowRunsV4"
  | "conversationWorkflowRunArtifactsV4"
  | "conversationWorkflowRunArtifactDataV4"
  | "conversationWorkflowRunArtifactReadV4"
  | "conversationWorkflowRunWorkspaceV4"
  | "conversationWorkflowRunNodeResultV4"
  | "conversationFileChangesV4"
  | "conversationFileRewindPreviewV4"
  | "attachmentBeginV4"
  | "attachmentChunkV4"
  | "attachmentCommitV4"
  | "attachmentAbortV4"
  | "attachmentPreviewSourceV4"
  | "attachmentReadV4"
  | "onDynamicConversationFrame"
  | "onDynamicLocalTtftFacts"
  | "onAgentRuntimeRestarted"
  | "releaseIdleWorkspace"
>;

interface WorkspaceConnectionScope {
  /** = pane 绑定的 primary workspace（连接路由键）。 */
  workspacePath: string;
  workspaceIdentity?: string;
  /** endpoint 维度：remote shard 的 remoteSessionId；缺省 = 本机 __base__。 */
  remoteSessionId?: string;
}

/** pane 持有的连接租约；release 幂等。 */
/**
 * useSavedWorkflowLauncher 的推断返回类型包含 lease，声明生成要求保留可命名的导出。
 */
export interface WorkspaceConnectionLease {
  readonly layer: SessionDataLayer;
  readonly transport: ConversationTransport;
  /** React commit 后激活本租约携带的远程 service；本地租约为 no-op。 */
  activateRemoteService(): void;
  release(): void;
}

interface RegistryEntry {
  key: string;
  agentService: WorkspaceConnectionAgentService;
  agentServiceGeneration: number;
  transport: ConversationTransport;
  replaceableTransport: ReplaceableConversationTransport | null;
  layer: SessionDataLayer;
  refCount: number;
  keepWarmTimer: ReturnType<typeof setTimeout> | null;
  /** 本地 service 换代或项目永久删除后被移出注册表的旧条目：末位 lease release 时立即 dispose。 */
  stale: boolean;
  /** 本机项目从侧栏移除或归档后标记：末位 lease release 时跳过 10 分钟保温直接执行空闲回收。 */
  reclaimOnRelease: boolean;
  /** 进入零引用保温的单调序号，供本地保温池超出容量上限时按 LRU 淘汰最老空闲项目。 */
  idleSequence: number;
  workspaceKey: string;
  requestIdleWorkspaceReclaim?: () => Promise<boolean>;
}

const registry = new Map<string, RegistryEntry>();
let nextIdleSequence = 0;

/** 本机 endpoint 的保留键（与 sessionsIndexRegistry / task list shardKey 口径一致）。 */
const LOCAL_WORKSPACE_CONNECTION_ENDPOINT = "__base__";

/**
 * 引用归零后延迟释放窗口（ms）：10 分钟（600 秒）。
 * 根因：180 秒窗口下在 2–3 个活跃项目之间切换 72 分钟仍触发 10 次 workspace-idle 回收与 ~1.2s CLI 冷重启；
 * 修复依据：延长本地空闲保活窗口至 10 分钟（仍受 Host runtimeMemoryBudget 内存压力回收约束），
 * SessionDataLayer 仍保持 30 秒回收渲染订阅。
 */
const WORKSPACE_CONNECTION_KEEP_WARM_MS = 600_000;
/** 本地零引用保温池容量上限：最多保留最近 3 个空闲项目，超出时对最老零引用条目立即触发空闲回收。 */
const MAX_WARM_LOCAL_WORKSPACES = 3;

/** 注册表条目键 = endpoint + workspaceKey（同 workspaceKey 不同 endpoint 不共用）。 */
function buildWorkspaceConnectionKey(scope: WorkspaceConnectionScope): string {
  const workspaceKey = scope.workspaceIdentity?.trim() || scope.workspacePath;
  return `${scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT} ${workspaceKey}`;
}

function disposeEntry(entry: RegistryEntry): void {
  if (entry.keepWarmTimer !== null) {
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  entry.layer.dispose();
}

function flushIdleReclaim(entry: RegistryEntry): void {
  if (entry.keepWarmTimer !== null) {
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  forgetSettledColdWorkspacePrewarm(entry.workspaceKey);
  if (registry.get(entry.key) === entry) {
    registry.delete(entry.key);
  }
  void entry.layer
    .disposeAndWait()
    .then(() => {
      if (!registry.has(entry.key)) return entry.requestIdleWorkspaceReclaim?.();
    })
    .catch((error: unknown) =>
      logger.warn("[v4-workspace] on-idle Agent release failed", { error }),
    );
}

function evictOverflowWarmLocalWorkspaces(): void {
  const idleLocals = [...registry.values()]
    .filter(
      (candidate) =>
        !candidate.stale &&
        candidate.replaceableTransport === null &&
        candidate.refCount <= 0 &&
        candidate.keepWarmTimer !== null,
    )
    .sort((left, right) => left.idleSequence - right.idleSequence);
  while (idleLocals.length > MAX_WARM_LOCAL_WORKSPACES) {
    const oldest = idleLocals.shift();
    if (oldest) flushIdleReclaim(oldest);
  }
}

function releaseEntry(entry: RegistryEntry): void {
  entry.refCount -= 1;
  if (entry.refCount > 0) {
    logger.lifecycle.info("v4 workspace connection lease released", {
      event: "v4.workspace_connection.release",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: entry.refCount,
      status: "completed",
    });
    return;
  }
  if (entry.stale) {
    // 已被换代移出注册表：没有新消费者会再命中它，立即清场。
    disposeEntry(entry);
    logger.lifecycle.info("v4 stale workspace connection disposed", {
      event: "v4.workspace_connection.stale_disposed",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 0,
      status: "completed",
    });
    return;
  }
  if (entry.reclaimOnRelease) {
    // 原因：本机项目从侧栏移除或归档时视图异步卸载，若继续进入 10 分钟保温会让已隐藏项目长期驻留 Agent 与目录句柄。
    // 修复依据：末位租约归零时跳过保温计时，结清订阅后立即交由既有 releaseIdleWorkspace 空闲门禁决定是否退出进程。
    flushIdleReclaim(entry);
    return;
  }
  // 关 pane ≠ 停 session：延迟退订，防布局抖动期间反复建连/退订。
  entry.idleSequence = ++nextIdleSequence;
  entry.keepWarmTimer = setTimeout(() => {
    if (registry.get(entry.key) !== entry) return;
    // 根因：旧保温计时只卸载了 Renderer，预热进程失去视图后仍长期驻留。
    // 先结清退订。期间同一 workspace 被重新获取时由新租约继续使用，不提交回收建议。
    flushIdleReclaim(entry);
    logger.lifecycle.info("v4 workspace connection keep-warm expired", {
      event: "v4.workspace_connection.keep_warm_expired",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 0,
      status: "completed",
    });
  }, WORKSPACE_CONNECTION_KEEP_WARM_MS);
  logger.lifecycle.info("v4 workspace connection lease released", {
    event: "v4.workspace_connection.release",
    keepWarmMs: WORKSPACE_CONNECTION_KEEP_WARM_MS,
    key: entry.key,
    module: "ui.v4.workspace_connection_registry",
    refCount: 0,
    status: "keep_warm",
  });
  if (entry.replaceableTransport === null) {
    evictOverflowWarmLocalWorkspaces();
  }
}

/** 只读探查当前同代连接中已就绪的会话投影，不增加引用计数、不触发连接创建。 */
export function peekWarmWorkspaceSessionState(
  scope: WorkspaceConnectionScope,
  agentService: WorkspaceConnectionAgentService,
  sessionId: string,
): ConversationStoreState | null {
  const existing = registry.get(buildWorkspaceConnectionKey(scope));
  if (!existing || existing.stale) return null;
  const isRemote =
    (scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT) !==
    LOCAL_WORKSPACE_CONNECTION_ENDPOINT;
  if (!isRemote && existing.agentService !== agentService) return null;
  return existing.layer.peek(sessionId)?.getState() ?? null;
}

/**
 * 取/建某 endpoint+workspace 的共享 conversation 连接，refCount++。
 * agentService 由调用方（V4PaneConversationProvider 经 useWorkspaceServicesResolution）解析；
 * 调用方只在 local-ready / remote-ready 时进入本层。remote-waiting 不会拿断连代理
 * 创建 registry entry，同时仍禁止回落 base services 或为 pane 另起独立 runtime。
 */
export function acquireWorkspaceConnection(
  scope: WorkspaceConnectionScope,
  agentService: WorkspaceConnectionAgentService,
  createLocalMediaPreviewUrl?: (path: string) => string,
): WorkspaceConnectionLease {
  const key = buildWorkspaceConnectionKey(scope);
  const existing = registry.get(key);
  const incomingServiceGeneration = remoteAgentServiceGeneration(agentService);
  const isRemote =
    (scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT) !==
    LOCAL_WORKSPACE_CONNECTION_ENDPOINT;
  let entry: RegistryEntry;
  if (existing && (existing.agentService === agentService || isRemote)) {
    existing.refCount += 1;
    existing.reclaimOnRelease = false;
    if (existing.keepWarmTimer !== null) {
      clearTimeout(existing.keepWarmTimer);
      existing.keepWarmTimer = null;
    }
    entry = existing;
    logger.lifecycle.info("v4 workspace connection reused", {
      event: "v4.workspace_connection.reused",
      isRemote,
      key,
      module: "ui.v4.workspace_connection_registry",
      refCount: entry.refCount,
      serviceGeneration: incomingServiceGeneration,
      status: "completed",
    });
  } else {
    if (existing) {
      // 本地 __base__ service 换代：旧条目失效移出；
      // 无人持有则立即清场，有人持有则由其末位 release 清场。
      registry.delete(key);
      existing.stale = true;
      if (existing.refCount <= 0) {
        disposeEntry(existing);
      }
    }
    const initialTransport = createAgentConversationTransport(agentService, {
      workspacePath: scope.workspacePath,
      ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
      ...(createLocalMediaPreviewUrl ? { createLocalMediaPreviewUrl } : {}),
    });
    const replaceableTransport = isRemote
      ? new ReplaceableConversationTransport(initialTransport)
      : null;
    const transport = replaceableTransport ?? initialTransport;
    const requestIdleWorkspaceReclaim = isRemote
      ? undefined
      : agentService.releaseIdleWorkspace?.bind(agentService, {
          workspacePath: scope.workspacePath,
          ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
        });
    entry = {
      key,
      agentService,
      agentServiceGeneration: incomingServiceGeneration,
      transport,
      replaceableTransport,
      layer: new SessionDataLayer({ transport }),
      refCount: 1,
      keepWarmTimer: null,
      stale: false,
      reclaimOnRelease: false,
      idleSequence: 0,
      workspaceKey: scope.workspaceIdentity?.trim() || scope.workspacePath,
      requestIdleWorkspaceReclaim,
    };
    registry.set(key, entry);
    logger.lifecycle.info("v4 workspace connection created", {
      event: "v4.workspace_connection.created",
      isRemote,
      key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 1,
      serviceGeneration: incomingServiceGeneration,
      status: "completed",
    });
  }

  let released = false;
  return {
    layer: entry.layer,
    transport: entry.transport,
    activateRemoteService: () => {
      if (
        released ||
        !isRemote ||
        entry.stale ||
        entry.agentService === agentService ||
        incomingServiceGeneration <= entry.agentServiceGeneration
      ) {
        return;
      }
      // acquire 会在 React render 中执行；若此处同步 replace，会经
      // runtimeRestart listener 更新外部 store 并发起 RPC。租约只捕获候选 service，
      // 由 Provider 在 commit 阶段显式激活，同时保持 generation 单向切换。
      if (!entry.replaceableTransport) {
        throw new Error("远程 conversation registry 条目缺少可换代 transport");
      }
      entry.agentService = agentService;
      entry.agentServiceGeneration = incomingServiceGeneration;
      entry.replaceableTransport.replace(
        createAgentConversationTransport(agentService, {
          workspacePath: scope.workspacePath,
          ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
        }),
      );
    },
    release: () => {
      if (released) return;
      released = true;
      releaseEntry(entry);
    },
  };
}

/** 项目永久删除等显式销毁工作区运行时前驱逐连接条目，取消 10 分钟保温并让在途卸载租约立即清场。 */
export function evictWorkspaceConnection(scope: WorkspaceConnectionScope): void {
  const existing = registry.get(buildWorkspaceConnectionKey(scope));
  if (!existing) return;
  forgetSettledColdWorkspacePrewarm(existing.workspaceKey);
  registry.delete(existing.key);
  existing.stale = true;
  existing.reclaimOnRelease = false;
  if (existing.refCount <= 0) {
    disposeEntry(existing);
  }
}

/** 本机项目从侧栏移除或归档时加速空闲回收：已处于保温期则立即退订探测，仍在卸载则待末位租约归零即刻执行。 */
export function expediteIdleWorkspaceReclaim(scope: WorkspaceConnectionScope): boolean {
  const isRemote =
    (scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT) !==
    LOCAL_WORKSPACE_CONNECTION_ENDPOINT;
  if (isRemote) return false;
  const existing = registry.get(buildWorkspaceConnectionKey(scope));
  if (!existing || existing.stale) return false;
  if (existing.refCount <= 0) {
    flushIdleReclaim(existing);
    return true;
  }
  existing.reclaimOnRelease = true;
  return true;
}
