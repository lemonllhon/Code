// 模型配置命令组：switchModelConfig（自旧 server-operations.switchModelConfig 语义搬运）
// + switchCollaborationMode（additive，UI 模式选择器）
// + applyRequestedSessionConfig（createSession.config 消费共用件）。
// 每个命令组一个文件：handler 纯函数 (host, envelope) → CommandResult|undefined，
// 决策逻辑直驱 core（app.setModel / app.setMode / runtime.emit*），不经旧协议 op。
import type { CollaborationMode, ModelSelection } from "@lcode/contracts";
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@lcode/shared/lcode-protocol-v4";
import { V4CommandNoopError } from "../../v4-gateway.js";
import { runSessionModelConfigMutation } from "../../model-config-mutation.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

/** 同值切换的 noop reasonCode。 */
const CONFIG_UNCHANGED = "config.unchanged";

/**
 * 目标 Provider 不在当前 Environment Registry。Gateway 将其映射为 failed ACK；
 * 调用方需要刷新当前 Environment 的 Provider Config，而不是向 Worker 重推 Host Snapshot。
 */
class V4ProviderNotInRegistryError extends Error {
  readonly reasonCode = "provider.notInRegistry";
  constructor(providerId: string) {
    super(`provider "${providerId}" is not in the workspace model registry`);
  }
}

/**
 * 切模型前确认目标 Provider 已存在于当前 Environment Registry。`applied:false` 转换为
 * 结构化领域错误（gateway → failed ACK）。Host 未注入能力时保持旧 Entry 行为。
 */
async function ensureProviderClientReady(
  host: V4CommandCoreHost,
  sessionId: string,
  providerId: string,
): Promise<void> {
  if (!host.ensureProviderAvailable) return;
  const outcome = await host.ensureProviderAvailable(sessionId, providerId);
  if (!outcome.available && outcome.reason === "provider_not_in_registry") {
    throw new V4ProviderNotInRegistryError(providerId);
  }
  // session_not_found 等其余原因：requireRecord 已在 handler 侧先行校验，理论不达；
  // 兜底不抛（让后续 setModel 走既有路径/报错），避免吞掉真实定位。
}

function readActualThought(
  record: V4SessionRecordView,
  fallbackSelection?: ModelSelection,
): string {
  const thought = record.app.getThoughtLevel();
  if (thought !== undefined) return thought;
  return fallbackSelection?.options?.reasoningLevel ?? "";
}

/** switchCollaborationMode 命令值域（command.ts z.enum 同源；auto 非用户可切不在内）。 */
const SWITCHABLE_MODES: ReadonlySet<string> = new Set(["build", "edit", "plan", "yolo"]);

/**
 * switchModelConfig：切换会话模型选型。跨模型时 app.setModel 换 provider client + 模型，
 * 同模型时 thought 才是显式思考深度切换，随后补发 ModelSelected——v4 投影的 config 区
 * 更新与中途切换的 modelChange marker 都靠这条事件（reducer onModelSelected）。
 *
 * 行为等价说明：旧协议路径无 active turn guard（运行中也允许切换），这里保持一致不加。
 */
async function switchModelConfig(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchModelConfig"];
  const record = requireRecord(host, envelope.sessionId);
  return runSessionModelConfigMutation(record.app, async () => {
    // previous 必须在串行化临界区内、setModel 之前快照。registry fallback 可能排在本命令
    // 前面，若在排队前读取会拿到过期 previous，并让 noop/事件顺序与 runtime 真值分裂。
    const previousSelection = record.app.runtime.getSessionModelSelection();
    const previousModelSelection = previousSelection;
    const previousThought = readActualThought(record, previousSelection);
    const modelIdentityChanged =
      previousSelection?.providerId !== payload.provider ||
      previousSelection?.modelId !== payload.model;
    const requestedThought = payload.thought.trim();
    const thoughtChanged =
      Boolean(requestedThought) && requestedThought !== previousSelection?.options?.reasoningLevel;
    // 同值切换收口：命中 runtime 当前值 → noop ACK（config.unchanged），
    // 不得以 accepted 静默吞掉——种子对齐后「UI 显示值 = runtime 真值」成立，
    // 客户端据此区分「已生效」与「本来就是这个值」。
    if (!modelIdentityChanged && !thoughtChanged) {
      throw new V4CommandNoopError(CONFIG_UNCHANGED);
    }
    // setModel 前由当前 Environment Registry 确认目标 Provider 可用。
    await ensureProviderClientReady(host, record.app.sessionId, payload.provider);
    let actualThought = previousThought;
    if (modelIdentityChanged) {
      const result = await record.app.setModel(`${payload.provider}/${payload.model}`);
      actualThought = result.thoughtLevel ?? readActualThought(record);
      if (requestedThought && record.app.listThoughtLevels().includes(requestedThought)) {
        // 用户即使显式选择了与默认值相同的档位，也是一项 pin。必须调用 setter 让
        // Session Selection 保存这个显式叶子，不能因为 effective 值相同而吞掉意图。
        const thoughtResult = await record.app.setThoughtLevel(requestedThought);
        actualThought = thoughtResult.thoughtLevel;
      }
    } else {
      // provider/model 相同才表示用户显式切 thought；非法值在任何模型变更前失败。
      const result = await record.app.setThoughtLevel(requestedThought);
      actualThought = result.thoughtLevel;
    }
    // 事件应使用运行时已保存的完整选择；重建 provider/model/thought 会丢速度。
    const nextModelSelection = record.app.runtime.getSessionModelSelection();
    if (!nextModelSelection) throw new Error("Model selection missing after switchModelConfig");
    await record.app.runtime.emitModelSelected({
      modelSelection: nextModelSelection,
      ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
      previousModelSelection,
      supportedThoughtLevels: record.app.listThoughtLevels(),
      // trace 链路结构透传自 record（会话根 trace），不在命令层另起无关联 traceId。
      traceContext: record.traceContext,
    });
    return undefined;
  });
}

/**
 * switchCollaborationMode：切换 agent 协作模式（plan/build/edit/yolo）。
 * 权限由 Runtime 与审批 fullAccess 共用事务，固定已有队列范围并发布授权标记；
 * 同值也需确认已有队列和 Composer 已收敛，不能只按 Runtime.mode 提前 noop。
 * Plan 兼容原 app.setMode 入口；命令层不重复发布 SessionModeChanged。
 */
async function switchCollaborationMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchCollaborationMode"];
  const record = requireRecord(host, envelope.sessionId);
  const mode = payload.mode as CollaborationMode;
  if (mode === "build" || mode === "edit" || mode === "yolo") {
    // 菜单权限必须与确认框走同一 Runtime 事务，不能只改下一条草稿或遗留旧队列权限。
    await record.app.runtime.setPermissionMode(mode, String(envelope.commandId));
    return undefined;
  }
  const previousMode = record.app.getMode();
  if (previousMode === mode && !record.app.runtime.getPlanEnabled()) {
    throw new V4CommandNoopError(CONFIG_UNCHANGED);
  }
  await record.app.setMode(mode);
  return undefined;
}

/**
 * createSession.config 消费共用件（「createSession.config 必须被消费」）：
 * 以「请求 config 覆盖 runtime 缺省」归并，只对与 runtime 当前值不同的部分生效，
 * 并补发与 switch 命令同源的事件（ModelSelected / SessionModeChanged）——日志自足，
 * 投影经既有 reducer 收口，不依赖第二条写路径。
 *
 * 为什么走事件而不是直改种子：publisher 在 createSessionRecord 事件接线期间已创建，
 * 种子读的是应用请求 config 之前的 runtime 缺省；事件补发既修正投影，又让
 * 「首发用什么模型」这个事实进日志（冷恢复重放可复原）。首次选型 prev 为空时
 * reducer 不产 modelChange marker（onModelSelected「首次选型不算切换」），无噪音行。
 *
 * 部分失败语义：会话已创建成功，config 应用失败不应连坐 createSession（record 泄漏
 * 换一个 failed ACK 不值当）——调用方捕获后降级为 warn，会话保持 runtime 缺省。
 */
export function isUnsupportedModelSpeedError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^Model speed ".+" is not supported by /u.test(error.message)
  );
}

export function stripModelSelectionSpeed<T extends { providerId: string; modelId: string; options?: Record<string, unknown> }>(
  selection: T,
): T {
  if (!selection.options || selection.options.speed === undefined) return selection;
  const { speed: _speed, ...rest } = selection.options;
  return (Object.keys(rest).length > 0
    ? { ...selection, options: rest }
    : { providerId: selection.providerId, modelId: selection.modelId }) as T;
}

export async function applyRequestedSessionConfig(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  config: NonNullable<CommandPayloadMap["createSession"]["config"]>,
): Promise<void> {
  let modelApplyError: unknown;
  try {
    await runSessionModelConfigMutation(record.app, async () => {
      const previousSelection = record.app.runtime.getSessionModelSelection();
      const previousModelSelection = previousSelection;
      const previousThought = readActualThought(record, previousSelection);
      let requestedSelection = config.modelSelection;
      const targetProvider =
        requestedSelection?.providerId ?? config.provider?.trim() ?? previousSelection?.providerId;
      const targetModel =
        requestedSelection?.modelId ?? config.model?.trim() ?? previousSelection?.modelId;
      const targetThought =
        requestedSelection?.options?.reasoningLevel ?? config.thought?.trim() ?? "";
      const modelIdentityChanged =
        targetProvider !== previousSelection?.providerId ||
        targetModel !== previousSelection?.modelId;
      const thoughtChanged =
        Boolean(targetThought) &&
        targetThought !==
          (requestedSelection ? previousSelection?.options?.reasoningLevel : previousThought);
      let speedChanged =
        requestedSelection?.options?.speed !== undefined &&
        requestedSelection.options.speed !== previousSelection?.options?.speed;
      if (targetProvider && targetModel && (modelIdentityChanged || thoughtChanged || speedChanged)) {
        await ensureProviderClientReady(host, record.app.sessionId, targetProvider);
        let actualThought = previousThought;
        if (modelIdentityChanged || speedChanged) {
          // 根因：草稿态切换到不支持 fast 速度的模型时仍可能残留 options.speed="fast"，直接抛错会导致目标模型、推理档位与协作模式全部丢失。
          // 修复依据：仅在 createSession 预热遇到 speed-not-supported 时剥离 speed 并保留目标模型选择；显式 switchModelConfig 仍维持严格校验。
          try {
            const result = await record.app.setModel(
              requestedSelection ?? `${targetProvider}/${targetModel}`,
            );
            actualThought = result.thoughtLevel ?? readActualThought(record);
          } catch (error) {
            if (!requestedSelection?.options?.speed || !isUnsupportedModelSpeedError(error)) {
              throw error;
            }
            requestedSelection = stripModelSelectionSpeed(requestedSelection);
            speedChanged = false;
            host.logger?.info?.("v4 createSession stripped unsupported model speed option", {
              event: "v4.session.create.speed_stripped",
              modelId: targetModel,
              providerId: targetProvider,
              sessionId: record.app.sessionId,
            });
            const result = await record.app.setModel(requestedSelection);
            actualThought = result.thoughtLevel ?? readActualThought(record);
          }
        }
        if (targetThought && record.app.listThoughtLevels().includes(targetThought)) {
          const result = await record.app.setThoughtLevel(targetThought);
          actualThought = result.thoughtLevel;
        } else if (requestedSelection?.options?.reasoningLevel) {
          // 正式结构化 Selection 的显式 option 必须 fail-closed；只有旧 flat config
          // 保留“目标不支持则使用默认值”的已发布兼容行为。
          await record.app.setThoughtLevel(targetThought);
        }
        if (modelIdentityChanged || actualThought !== previousThought || speedChanged) {
          await record.app.runtime.emitModelSelected({
            modelSelection: record.app.runtime.getSessionModelSelection()!,
            ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
            previousModelSelection,
            supportedThoughtLevels: record.app.listThoughtLevels(),
            traceContext: record.traceContext,
          });
        }
      }
    });
  } catch (error) {
    // 模型预热异常不能连坐跳过后续 mode / planEnabled / followupMode 的初始化。
    modelApplyError = error;
  }

  // mode：payload.config.mode 是宽 string（schema default 兼容），值域在此收口。
  const mode = config.mode;
  if ((mode && SWITCHABLE_MODES.has(mode)) || config.planEnabled !== undefined) {
    await record.app.runtime.setExecutionState(
      {
        ...(mode && SWITCHABLE_MODES.has(mode) ? { mode } : {}),
        ...(config.planEnabled !== undefined ? { planEnabled: config.planEnabled } : {}),
      },
      record.traceContext,
    );
  }

  if (config.followupMode && config.followupMode !== "queue") {
    await record.app.setFollowupMode(config.followupMode);
  }
  if (modelApplyError !== undefined) throw modelApplyError;
}

export const modelConfigHandlers = { switchModelConfig, switchCollaborationMode };
