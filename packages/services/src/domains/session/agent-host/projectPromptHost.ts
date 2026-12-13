import type {
  LCodeProjectPromptConfigParams,
  LCodeProjectPromptConfigResult,
  LCodeWorkspaceRef,
  ProjectContextSnapshot,
} from "@lcode/shared";
import {
  lcodeProjectPromptConfigParamsSchema,
  lcodeProtocolMethods,
  projectContextSnapshotSchema,
  lcodeSessionStateSnapshotSchema,
} from "@lcode/shared";
import type { ServiceCollection } from "#src/di/collection.js";
import type { IFileService } from "#src/foundation/file/file.js";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";
import { authorizeProjectContextRequest } from "./projectContextScope.js";
import { assertFrozenPromptScope } from "./projectPromptScope.js";
import {
  handleProjectPromptConfig,
  type ProjectPromptModelContext,
} from "./projectPromptConfig.js";
import {
  handleCombinationRule,
  type ProjectPromptSettingsRelay,
} from "./projectPromptCombination.js";
export {
  createProjectPromptSettingsRelay,
  PROJECT_PROMPT_SETTINGS_CHANNEL,
  type ProjectPromptSettingsRelay,
} from "./projectPromptCombination.js";

export type ResolveConfig = (
  request: LCodeProjectPromptConfigParams,
  workspace: LCodeWorkspaceRef,
  assertActive: () => void,
  frozen?: ProjectContextSnapshot,
  modelContext?: ProjectPromptModelContext,
) => Promise<LCodeProjectPromptConfigResult>;
const relays = new WeakMap<ServiceCollection, Set<ProjectPromptSettingsRelay>>();
export function attachProjectPromptSettingsRelay(
  services: ServiceCollection,
  relay: ProjectPromptSettingsRelay,
) {
  let connections = relays.get(services);
  if (!connections) {
    connections = new Set();
    relays.set(services, connections);
  }
  connections.add(relay);
  return () => connections.delete(relay);
}
export function createProjectPromptResolver(
  files: IFileService,
  settings: ISettingService,
  external?: () => ServiceCollection,
): ResolveConfig {
  return (request, workspace, assertActive, frozen, modelContext) =>
    handleProjectPromptConfig(
      request,
      workspace,
      files,
      (command) => {
        assertActive();
        if (!frozen) throw new Error("Frozen project scope unavailable");
        if (!external)
          return handleCombinationRule(settings, workspace, command, assertActive, frozen);
        // 共享远端进程的多个窗口不能按最后连接者选择桌面设置 owner。
        const connections = relays.get(external());
        if (connections?.size !== 1)
          throw new Error("Desktop project settings connection unavailable or ambiguous");
        const [relay] = connections;
        return relay!.combination(workspace, command, frozen);
      },
      assertActive,
      { modelContext, frozen },
    );
}
export async function dispatchProjectPromptRequest(
  client: Pick<LCodeProtocolClient, "request" | "respond" | "respondError">,
  request: { id: string | number; params?: unknown },
  attached: Parameters<typeof authorizeProjectContextRequest>[2],
  active: () => boolean,
  options?: {
    resolveProjectPromptConfig?: ResolveConfig;
    worktreeService?: Parameters<typeof authorizeProjectContextRequest>[3];
    projectExecutionSetService?: Parameters<typeof authorizeProjectContextRequest>[4];
  },
) {
  const assertActive = () => {
    if (!active()) throw new Error("Configuration requires an active chat runtime");
  };
  let result;
  try {
    assertActive();
    if (!options?.resolveProjectPromptConfig) throw new Error("Configuration owner unavailable");
    const params = lcodeProjectPromptConfigParamsSchema.parse(request.params);
    const { session, settings, messages } = await client.request(
      lcodeProtocolMethods.sessionRead,
      { sessionId: params.sessionId },
      lcodeSessionStateSnapshotSchema,
    );
    if (
      session.sessionId !== params.sessionId ||
      (session.sessionKind !== "interactive" && session.sessionKind !== "fork")
    )
      throw new Error("Configuration requires an interactive session");
    await authorizeProjectContextRequest(
      session.workspace,
      session.sessionId,
      attached,
      options.worktreeService,
      options.projectExecutionSetService,
    );
    // 冻结范围来自已执行的用户输入。后续排队输入与合成消息均不能提升当前权限。
    const user = messages
      ?.map((m) => m.info)
      .reverse()
      .find((info) => {
        if (info.role !== "user" || info.synthetic || info.sessionId !== session.sessionId)
          return false;
        const intent = info.metadata?.conversationInputIntent as
          | { dispatch?: { state?: string } }
          | undefined;
        return intent?.dispatch?.state !== "queued";
      });
    const intent =
      user?.role === "user"
        ? (user.metadata?.conversationInputIntent as { projectContext?: unknown } | undefined)
        : undefined;
    const frozen =
      intent?.projectContext === undefined
        ? undefined
        : projectContextSnapshotSchema.parse(intent.projectContext);
    assertFrozenPromptScope(session.workspace, frozen);
    const modelContext: ProjectPromptModelContext | undefined = settings?.model
      ? {
          ...(settings.model.current ? { current: settings.model.current } : {}),
          available: settings.model.available
            .filter((item) => !item.disabledReason)
            .slice(0, 40)
            .map((item) => ({
              providerId: item.ref.providerId,
              modelId: item.ref.modelId,
              label: item.label,
              ...(item.providerLabel ? { providerLabel: item.providerLabel } : {}),
            })),
        }
      : undefined;
    assertActive();
    result = await options.resolveProjectPromptConfig(
      params,
      session.workspace,
      assertActive,
      frozen,
      modelContext,
    );
  } catch (error) {
    return client.respondError(request.id, {
      code: -32603,
      message: error instanceof Error ? error.message : "Configuration request failed",
    });
  }
  return client.respond(request.id, result);
}
