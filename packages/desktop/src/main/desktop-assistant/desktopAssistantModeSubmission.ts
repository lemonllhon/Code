import { randomUUID } from "node:crypto";
import type { CommandAck } from "@lcode/shared/lcode-protocol-v4";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import type { ModelSelection } from "@lcode/shared";
import type {
  DesktopAssistantMode,
  DesktopAssistantModeCapabilities,
  DesktopAssistantTargetScope,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import {
  asksToCloseOtherTabs,
  classifyAutoAssistantIntent,
  managedInputHint,
  resolveSmoothTargetContext,
  shouldAutoResolveSubmission,
  uniqueFocusedWindow,
} from "./desktopAssistantAutoRouter.js";
import {
  classifyLocalDesktopReflex,
  resolveAssistantRequestedDelivery,
} from "./desktopAssistantLocalReflex.js";
import type { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";

export type TargetPreviewResponsePayload = Omit<
  Extract<HostToAssistantMessage, { type: "host.targetPreview" }>,
  "type" | "requestId" | "bindingId" | "bindingGeneration"
>;

export async function handleAssistantTargetPreviewRequest(params: {
  cuaPermissionService: ICuaPermissionService;
  targetStore: ReturnType<typeof createDesktopAssistantTargetPreviewStore>;
  workspacePath: string;
  workspaceIdentity?: string;
  bindingId: string;
  bindingGeneration: number;
  mode: "look" | "act";
  locale: "zh-CN" | "en-US";
  requestedScope?: DesktopAssistantTargetScope;
  selectedWindow?: { pid: number; windowId: number };
}): Promise<TargetPreviewResponsePayload> {
  if (typeof params.cuaPermissionService.listTargetWindows !== "function") {
    return {
      mode: params.mode,
      status: "capability_unavailable",
      reasonCode: "cua_target_preview_unsupported",
      candidates: [],
    };
  }
  const listed = await params.cuaPermissionService
    .listTargetWindows(params.workspacePath, params.workspaceIdentity)
    .catch(() => ({ ok: false as const, reason: "window-list-failed" as const }));
  if (!listed.ok) {
    return {
      mode: params.mode,
      status:
        listed.reason === "permission-required" || listed.reason === "helper-incompatible"
          ? "capability_unavailable"
          : "window_unavailable",
      reasonCode: listed.reason,
      candidates: [],
    };
  }
  if (listed.windows.length === 0) {
    return {
      mode: params.mode,
      status: "window_unavailable",
      reasonCode: "no_target_window",
      candidates: [],
    };
  }
  const chosen = params.selectedWindow
    ? listed.windows.find(
        (w) =>
          w.pid === params.selectedWindow!.pid && w.windowId === params.selectedWindow!.windowId,
      )
    : uniqueFocusedWindow(listed.windows);
  if (!chosen) {
    return {
      mode: params.mode,
      status: "target_changed",
      reasonCode: params.selectedWindow ? "selected_window_missing" : "no_target_window",
      candidates: listed.windows,
    };
  }
  const scope: DesktopAssistantTargetScope =
    params.mode === "look" && params.requestedScope === "pointer" ? "pointer" : "windowSummary";
  if (scope === "pointer" && !listed.pointerContextAvailable) {
    return {
      mode: params.mode,
      status: "capability_unavailable",
      reasonCode: "pointer_unavailable",
      candidates: listed.windows,
    };
  }
  const zh = params.locale === "zh-CN";
  const scopeSummary =
    scope === "pointer"
      ? zh
        ? `${chosen.appDisplayName} · 指针下控件（只读）`
        : `${chosen.appDisplayName} · Pointer control (read-only)`
      : zh
        ? `${chosen.appDisplayName} · ${chosen.windowTitle}`
        : `${chosen.appDisplayName} · ${chosen.windowTitle}`;
  const dataSentToModelSummary =
    params.mode === "look"
      ? scope === "pointer"
        ? zh
          ? "确认后仅读取该窗口指针下控件的角色、名称与说明；拒绝密码框且不截整屏、不点击不输入"
          : "After confirmation, reads only the pointer control's role/name/description; refuses password fields, no full-screen capture, zero writes"
        : zh
          ? "确认后仅读取该窗口非敏感控件标题概要；排除密码框、不截整屏、禁止点击与输入"
          : "After confirmation, reads non-sensitive visible control labels only; excludes password fields, no screenshot, zero writes"
      : zh
        ? "确认后针对该窗口执行，并严格走 LCode 原审批链、弹窗拦截与随时接管保护"
        : "After confirmation, acts only on this window under LCode approval, popup guard, and takeover protection";

  const selectedTarget = params.targetStore.issue({
    bindingId: params.bindingId,
    bindingGeneration: params.bindingGeneration,
    mode: params.mode,
    pid: chosen.pid,
    windowId: chosen.windowId,
    appDisplayName: chosen.appDisplayName,
    windowTitle: chosen.windowTitle,
    scope,
    scopeSummary,
    dataSentToModelSummary,
    protectedField: false,
  });

  return {
    mode: params.mode,
    status: "ready",
    candidates: listed.windows,
    selectedTarget,
  };
}

export async function dispatchAssistantModeSubmission(params: {
  agentService: ILCodeAgentService;
  cuaPermissionService: ICuaPermissionService;
  targetStore: ReturnType<typeof createDesktopAssistantTargetPreviewStore>;
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  bindingId: string;
  bindingGeneration: number;
  requestId: string;
  clientId?: string;
  ensureReady?: () => Promise<void | string>;
  isCurrent?: () => boolean;
  onDispatch?: (sessionId: string, commandId: string) => void;
  createDraftSession?: (create: () => Promise<CommandAck>) => Promise<CommandAck>;
  onSessionCreated?: (sessionId: string) => boolean | void;
  text: string;
  mode: DesktopAssistantMode;
  targetRefId?: string;
  autoResolveTarget?: boolean;
  pointerRequested?: boolean;
  modeCapabilities?: DesktopAssistantModeCapabilities;
  sessionRunning?: boolean;
  modelSelection?: ModelSelection;
}): Promise<{
  status: "accepted" | "duplicate" | "rejected" | "unknown";
  commandId?: string;
  reasonCode?: string;
}> {
  let finalText = params.text;
  let toolDisallowlist: string[] | undefined;
  let acting = false;
  const closeOtherTabs = asksToCloseOtherTabs(params.text);
  const caps = params.modeCapabilities ?? { ask: true, look: true, act: true };
  const intent = classifyAutoAssistantIntent(params.text, caps, params.pointerRequested);
  if (params.mode !== "auto" && !caps[params.mode]) {
    return { status: "rejected", reasonCode: "mode_not_allowed" };
  }
  if ((params.mode === "auto" || params.mode === "act") && intent.blockedReason) {
    return { status: "rejected", reasonCode: intent.blockedReason };
  }

  if (params.mode === "ask") {
    // 问一问：零工具（覆盖子代理与写工具）、不附屏幕或剪贴板。
    toolDisallowlist = ["*"];
  } else if (
    shouldAutoResolveSubmission({
      mode: params.mode,
      targetRefId: params.targetRefId,
      autoResolveTarget: params.autoResolveTarget,
    })
  ) {
    // V2 阶段 1 顺滑模式 / 智能路由：自动解析当前前台或指针下非敏感目标（密码框仍硬拒绝）。
    const decision =
      params.mode === "auto" || (params.mode === "act" && !intent.keepFullSessionTools)
        ? intent
        : {
            effectiveMode: params.mode,
            preferPointer:
              params.mode === "look" ? params.pointerRequested === true : intent.preferPointer,
            targetPolicy: params.mode === "act" ? intent.targetPolicy : ("foreground" as const),
            keepFullSessionTools: params.mode === "act",
          };
    if (decision.effectiveMode === "ask") {
      if (!decision.keepFullSessionTools) toolDisallowlist = ["*"];
    } else {
      const resolved = await resolveSmoothTargetContext({
        cuaPermissionService: params.cuaPermissionService,
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        closeOtherTabs: closeOtherTabs && decision.effectiveMode === "act",
        effectiveMode: decision.effectiveMode,
        preferPointer: decision.preferPointer,
        targetPolicy: decision.targetPolicy,
      });
      if (!resolved.ok) {
        return { status: "rejected", reasonCode: resolved.reasonCode };
      }
      finalText = `${params.text}\n\n${resolved.contextAppendix}`;
      if (resolved.forceReadOnlyTools) {
        toolDisallowlist = ["*"];
      } else {
        acting = true;
      }
    }
  } else if (params.mode === "look" || params.mode === "act") {
    const validated = params.targetStore.validateAndConsume({
      refId: params.targetRefId,
      bindingId: params.bindingId,
      bindingGeneration: params.bindingGeneration,
      mode: params.mode,
    });
    if (!validated.ok) {
      return { status: "rejected", reasonCode: validated.reasonCode };
    }
    const target = validated.record;
    if (params.mode === "look") {
      if (typeof params.cuaPermissionService.readConfirmedTargetScope !== "function") {
        return { status: "rejected", reasonCode: "cua_read_unavailable" };
      }
      const read = await params.cuaPermissionService
        .readConfirmedTargetScope(params.workspacePath, params.workspaceIdentity, {
          pid: target.pid,
          windowId: target.windowId,
          scope: target.scope,
        })
        .catch(() => ({ ok: false as const, reason: "window_changed" as const }));
      if (!read.ok) {
        return {
          status: "rejected",
          reasonCode: read.reason === "window_changed" ? "target_changed" : read.reason,
        };
      }
      // 看一看：仅向模型提供经用户确认且已脱敏的只读观察，并用 "*" 锁死全部写/点击/子代理工具。
      finalText = [
        params.text,
        "",
        "[Desktop Assistant Read-Only Target Context (User Confirmed; Zero Writes Permitted)]",
        read.contextText,
      ].join("\n");
      toolDisallowlist = ["*"];
    } else if (!intent.keepFullSessionTools) {
      toolDisallowlist = ["*"];
    } else {
      // 帮我做：派发前再次核实目标窗口存活，窗口消失或替换即阻断并要求重选，绝不误点。
      const resolved = await resolveSmoothTargetContext({
        cuaPermissionService: params.cuaPermissionService,
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        effectiveMode: "act",
        preferPointer: intent.preferPointer,
        targetPolicy: intent.targetPolicy === "background" ? "background" : "foreground",
        confirmedTarget: target,
        closeOtherTabs,
      });
      if (!resolved.ok) return { status: "rejected", reasonCode: resolved.reasonCode };
      finalText = [params.text, "", resolved.contextAppendix].join("\n");
      acting = true;
    }
  }

  // 原因：Local Host 对 terminal-client attachment 强校验 V4 握手与 boundClientId 一致性；
  // 必须先完成握手并使用与 initializeConversationV4 绑定的同一 clientId，否则全部命令报 handshakeRequired/clientMismatch。
  const stale = { status: "rejected", reasonCode: "stale_generation" } as const;
  if (params.isCurrent?.() === false) return stale;
  if (params.ensureReady) {
    const refusal = await params.ensureReady();
    if (refusal) return { status: "rejected", reasonCode: refusal };
    if (params.isCurrent?.() === false) return stale;
  }
  const envelopeClientId = params.clientId?.trim() || `desktop-assistant-${params.requestId}`;
  let targetSessionId = params.sessionId.trim();

  // 原因：主窗口尚处于未发过消息的新草稿态时没有真实 sessionId（占位 draft-local-session），
  // 必须先发 V4 createSession 拿到真实 sessionId 再发送 sendText，否则 CLI 无法路由该会话。
  if (!targetSessionId || targetSessionId === "draft-local-session") {
    const create = () =>
      params.agentService.sendConversationCommandV4({
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(),
          clientId: envelopeClientId,
          sessionId: null,
          type: "createSession",
          payload: {
            workspaceId: params.workspaceIdentity?.trim() || params.workspacePath,
            // 桌面助手默认以完全访问（yolo）运行，避免每步 mcp__node_repl__js 都弹常规高危确认；
            // alwaysAsk / 显式交互 / 密码框拦截等关键安全边界仍按核心权限表强校验。
            config: {
              mode: "yolo",
              ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
            },
          },
          issuedAt: Date.now(),
        },
      });
    const createAck = await (params.createDraftSession?.(create) ?? create());
    const createdId =
      createAck.result?.type === "createSession" ? createAck.result.sessionId : undefined;
    if ((createAck.status !== "accepted" && createAck.status !== "duplicate") || !createdId) {
      return {
        status: "rejected",
        reasonCode: createAck.reasonCode ?? "session_create_failed",
        commandId: createAck.commandId,
      };
    }
    targetSessionId = createdId;
    // createSession 在途时可能已换绑。原草稿失效后不再向创建出的会话发送指令。
    if (params.isCurrent?.() === false || params.onSessionCreated?.(createdId) === false)
      return stale;
  }

  // 后台操作不能同时附带需要前台焦点的点击、粘贴或快捷键提示。
  const foregroundAction = acting && intent.targetPolicy !== "background";
  const reflex = foregroundAction ? classifyLocalDesktopReflex(params.text) : null;
  const inputHint = foregroundAction ? managedInputHint(params.text) : undefined;
  if (inputHint) finalText = [finalText, "", inputHint].join("\n");
  // 所有非只读桌面助手轮次（包括「继续」等简短追问）统一保持轻量直达纪律，避免刷 TodoWrite 或写临时脚本。
  if (!toolDisallowlist) {
    finalText = [
      finalText,
      "",
      "[Desktop Assistant Execution Discipline: keep actions direct and minimal. Do not call TodoWrite for quick desktop or browser tasks. Never write PowerShell/shell/user32 input scripts as a workaround for Computer Use. Keep external browser windows separate from the embedded browser. Never close the current tab as a substitute for closing other tabs.]",
    ].join("\n");
  }
  if (reflex?.kind === "launchHint") {
    finalText = `${finalText}\n\n[Desktop Fast-Path Reflex Hint: launch/focus "${reflex.appDisplayName}" directly via Computer Use without unnecessary extra planning turns]`;
  } else if (reflex?.kind === "scroll") {
    finalText = `${finalText}\n\n[Desktop Fast-Path Reflex Hint: perform a single ${reflex.direction} scroll (${reflex.amount} ticks) on the active target window]`;
  }

  const requestedDelivery = resolveAssistantRequestedDelivery({
    sessionRunning: params.sessionRunning === true,
  });

  // 草稿晋升会同步开启新订阅并推进代次。上面已在异步边界复核，晋升后不能用旧代次拒绝首条消息。
  const commandId = randomUUID();
  params.onDispatch?.(targetSessionId, commandId);
  const ack = await params.agentService.sendConversationCommandV4({
    workspacePath: params.workspacePath,
    ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
    clientMode: "desktop-continuous",
    envelope: {
      commandId,
      clientId: envelopeClientId,
      sessionId: targetSessionId,
      type: "sendText",
      // 忙时以独立新轮取代旧轮。问答和只读即使抢占也不能继承原有工具权限。
      payload: {
        text: finalText,
        requestedDelivery,
        mode: "yolo",
        ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
        ...(toolDisallowlist ? { toolDisallowlist } : {}),
      },
      issuedAt: Date.now(),
    },
  });
  if (ack.status === "accepted")
    return {
      status: "accepted",
      commandId: ack.commandId,
      ...(requestedDelivery === "startNow" ? { reasonCode: "previous_task_interrupted" } : {}),
    };
  if (ack.status === "duplicate") return { status: "duplicate", commandId: ack.commandId };
  // V4 的 failed 同时涵盖明确未准入和执行状态未知。确定未启动的轮次不会再有终态投影，
  // 必须在此结算，否则它会一直占用停止凭据并阻止新建会话。
  if (
    ack.status === "rejected" ||
    (ack.status === "failed" &&
      (ack.reasonCode === "fault.command.sessionIdleTimeout" ||
        ack.reasonCode === "fault.command.inputRejected" ||
        ack.reasonCode === "heldQueueDispositionRequired"))
  ) {
    return { status: "rejected", reasonCode: ack.reasonCode, commandId: ack.commandId };
  }
  return { status: "unknown", reasonCode: ack.reasonCode, commandId: ack.commandId };
}
