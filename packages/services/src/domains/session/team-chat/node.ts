import { isTeamChatInternalSessionTitle, type ModelSelection, type TeamRoom } from "@lcode/shared";
import { getTeamChatDatabasePath } from "#src/foundation/paths.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { ILCodeTaskService } from "#src/domains/session/task-index/lcodeTaskService.js";
export { ITeamChatService } from "./contract.js";
import type { ITeamChatService } from "./contract.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";
import { createTeamChatAppService } from "./app/service.js";
import type { TeamMemberExecutionPort, TeamSessionCleanupPort } from "./app/ports.js";
import {
  createTeamSessionCleanup,
  type TeamChatCleanupResolver,
} from "./adapters/teamSessionCleanup.js";
export type { TeamChatCleanupResolver };

export type TeamChatAgentResolver = (room: TeamRoom) => ILCodeAgentService | null;

interface ModelCatalogLikeView {
  readonly providers?: ReadonlyArray<{
    readonly providerId: string;
    readonly models: ReadonlyArray<{
      readonly modelId: string;
      readonly config?: {
        readonly optionSpecs?: {
          readonly reasoningLevel?: { readonly values?: readonly string[] };
          readonly speed?: { readonly values?: readonly string[] };
        };
      };
    }>;
  }>;
}

export function completeTeamModelSelection(
  view: ModelCatalogLikeView | null | undefined,
  selection: ModelSelection,
): ModelSelection {
  const model = view?.providers
    ?.find((provider) => provider.providerId === selection.providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) return selection;
  const reasoningValues = model.config?.optionSpecs?.reasoningLevel?.values ?? [];
  const currentReasoning = selection.options?.reasoningLevel;
  // 许多 OAuth/推理模型（如 hy4flash-free）在 CLI 创建模型时强制要求 reasoningLevel；
  // 若选择未携带或已失效，按与新建会话一致的目录末档自动补齐。
  const reasoningLevel =
    currentReasoning && reasoningValues.includes(currentReasoning)
      ? currentReasoning
      : reasoningValues.at(-1);
  const speedValues = model.config?.optionSpecs?.speed?.values ?? [];
  const currentSpeed = selection.options?.speed;
  const speed =
    currentSpeed && speedValues.includes(currentSpeed)
      ? currentSpeed
      : (speedValues.find((v) => v === "standard" || v === "default") ?? speedValues[0]);
  if (!reasoningLevel && !speed) return selection;
  return {
    ...selection,
    options: {
      ...selection.options,
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(speed ? { speed } : {}),
    },
  };
}

export interface CreateTeamChatServiceOptions {
  dbPath?: string;
  resolveAgentService?: TeamChatAgentResolver;
  resolveModelSelection?: (selection: ModelSelection) => Promise<ModelSelection>;
  memberRunner?: TeamMemberExecutionPort;
  sessionCleanup?: TeamSessionCleanupPort;
  now?: () => number;
}

export function createTeamChatService(options: CreateTeamChatServiceOptions = {}): {
  service: ITeamChatService;
  isInternalSession(sessionId?: string | null, title?: string | null): boolean;
  close(): void;
} {
  const store = new TeamChatSqliteStore(options.dbPath ?? getTeamChatDatabasePath());
  const runner =
    options.memberRunner ??
    createAgentSessionBridge({
      resolveAgentService: options.resolveAgentService ?? (() => null),
      resolveModelSelection: options.resolveModelSelection,
    });
  const app = createTeamChatAppService({
    store,
    runner,
    sessionCleanup: options.sessionCleanup,
    now: options.now,
  });

  return {
    service: app.service,
    isInternalSession(sessionId?: string | null, title?: string | null): boolean {
      return Boolean(
        (sessionId && store.hasBoundSessionId(sessionId)) || isTeamChatInternalSessionTitle(title),
      );
    },
    close() {
      app.dispose();
      store.close();
    },
  };
}

export function createHostTeamChat(
  fallback: ILCodeAgentService,
  tasks: ILCodeTaskService,
  provider: { modelSelection: { getView(): Promise<ModelCatalogLikeView> } },
  opts?: {
    resolveTeamChatAgentService?: TeamChatAgentResolver;
    resolveTeamChatCleanup?: TeamChatCleanupResolver;
  },
): {
  service: ITeamChatService;
  isInternalSession(sessionId?: string | null, title?: string | null): boolean;
  close(): void;
} {
  const resolve = opts?.resolveTeamChatAgentService;
  return createTeamChatService({
    resolveAgentService: (room) => (resolve ? resolve(room) : fallback),
    sessionCleanup: createTeamSessionCleanup(
      { agentService: fallback, taskService: tasks },
      opts?.resolveTeamChatCleanup,
    ),
    resolveModelSelection: async (selection) =>
      completeTeamModelSelection(await provider.modelSelection.getView(), selection),
  });
}
