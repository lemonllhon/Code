import { randomUUID } from "node:crypto";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import type {
  DesktopAssistantMode,
  DesktopAssistantTargetScope,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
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
    : listed.windows[0];
  if (!chosen) {
    return {
      mode: params.mode,
      status: "target_changed",
      reasonCode: "selected_window_missing",
      candidates: listed.windows,
    };
  }
  const scope: DesktopAssistantTargetScope =
    params.mode === "look" && params.requestedScope === "pointer" && listed.pointerContextAvailable
      ? "pointer"
      : "windowSummary";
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
  text: string;
  mode: DesktopAssistantMode;
  targetRefId?: string;
}): Promise<{
  status: "accepted" | "duplicate" | "rejected" | "unknown";
  commandId?: string;
  reasonCode?: string;
}> {
  let finalText = params.text;
  let toolDisallowlist: string[] | undefined;

  if (params.mode === "ask") {
    // 问一问：零工具（覆盖子代理与写工具）、不附屏幕或剪贴板。
    toolDisallowlist = ["*"];
  } else {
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
          reasonCode: read.reason === "protected_field" ? "protected_field" : "target_changed",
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
    } else {
      // 帮我做：派发前再次核实目标窗口存活，窗口消失或替换即阻断并要求重选，绝不误点。
      if (typeof params.cuaPermissionService.listTargetWindows !== "function") {
        return { status: "rejected", reasonCode: "cua_target_preview_unsupported" };
      }
      const liveList = await params.cuaPermissionService
        .listTargetWindows(params.workspacePath, params.workspaceIdentity)
        .catch(() => ({ ok: false as const, reason: "window-list-failed" as const }));
      if (
        !liveList.ok ||
        !liveList.windows.some((w) => w.pid === target.pid && w.windowId === target.windowId)
      ) {
        return { status: "rejected", reasonCode: "target_changed" };
      }
      finalText = [
        params.text,
        "",
        `[Desktop Assistant Confirmed Target Window: ${target.appDisplayName} — ${target.windowTitle} (pid=${target.pid}, window_id=${target.windowId}); obey all LCode approvals and do not act on other windows]`,
      ].join("\n");
    }
  }

  const ack = await params.agentService.sendConversationCommandV4({
    workspacePath: params.workspacePath,
    ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
    clientMode: "desktop-continuous",
    envelope: {
      commandId: randomUUID(),
      clientId: `desktop-assistant-${params.requestId}`,
      sessionId: params.sessionId,
      type: "sendText",
      // 统一 requestedDelivery: "queue"：会话空闲立即执行；运行中排入下一轮，绝不扩大当前轮次权限。
      payload: {
        text: finalText,
        requestedDelivery: "queue",
        ...(toolDisallowlist ? { toolDisallowlist } : {}),
      },
      issuedAt: Date.now(),
    },
  });
  if (ack.status === "accepted") return { status: "accepted", commandId: ack.commandId };
  if (ack.status === "duplicate") return { status: "duplicate", commandId: ack.commandId };
  if (ack.status === "rejected") {
    return { status: "rejected", reasonCode: ack.reasonCode, commandId: ack.commandId };
  }
  return { status: "unknown", reasonCode: ack.reasonCode, commandId: ack.commandId };
}
