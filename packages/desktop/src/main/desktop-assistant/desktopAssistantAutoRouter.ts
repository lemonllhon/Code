import type { ICuaPermissionService } from "@lcode/services";
import type { DesktopAssistantMode } from "@lcode/shared/desktop-assistant";

const POINTER_QUERY_RE =
  /指针|鼠标指|这里|这个按钮|这个选项|这个图标|这个输入框|这个文本框|输入框里|这是什么|写了什么|什么意思|explain this|what is this|under (?:my )?(?:cursor|pointer)|this button|this input/iu;
const LOOK_QUERY_RE =
  /看一下|看看|帮我看|屏幕上|界面上|窗口里|报错|错误提示|what(?:'s| is) on (?:my )?screen|look at|read this/iu;
const ACT_INTENT_RE =
  /打开|启动|帮我(?!看)|点击|点一下|按下|输入(?!框)|填入|填到|搜索|查一下|切到|切换|滚动|往下翻|往上翻|关闭|最小化|最大化|整理|创建|新建|删除|清空|发送|提交|计算|画一|open |launch |click |press |type |fill |search |scroll |switch to |close |help me /iu;

export interface AutoIntentDecision {
  effectiveMode: "ask" | "look" | "act";
  preferPointer: boolean;
  allowAppLaunchWithoutWindow: boolean;
  keepFullSessionTools: boolean;
}

/**
 * V2 阶段 1 智能路由：仅在 `mode === "auto"` 时按语句与当前能力判别观察、操作或普通对话；
 * 显式 `ask` / `look` / `act` 仍严格遵守原有模式隔离边界。
 */
export function classifyAutoAssistantIntent(
  text: string,
  caps: { look: boolean; act: boolean },
  pointerRequested?: boolean,
): AutoIntentDecision {
  const trimmed = text.trim();
  const isPointer = pointerRequested === true || POINTER_QUERY_RE.test(trimmed);
  const isLook = isPointer || LOOK_QUERY_RE.test(trimmed);
  const isAct = ACT_INTENT_RE.test(trimmed);

  // 同时提及“打开/帮我点击”等动作与视觉词时优先走 act；纯“这是什么/看看报错”优先走只读 look。
  if (isLook && !isAct && caps.look) {
    return {
      effectiveMode: "look",
      preferPointer: isPointer,
      allowAppLaunchWithoutWindow: false,
      keepFullSessionTools: false,
    };
  }
  if (isAct && caps.act) {
    return {
      effectiveMode: "act",
      preferPointer: false,
      allowAppLaunchWithoutWindow: true,
      keepFullSessionTools: true,
    };
  }
  return {
    effectiveMode: "ask",
    preferPointer: false,
    allowAppLaunchWithoutWindow: false,
    // 智能模式下的普通问答保留当前 LCode 会话正常工具能力（显式 ask 模式才锁死 "*"）。
    keepFullSessionTools: true,
  };
}

export async function resolveSmoothTargetContext(params: {
  cuaPermissionService: ICuaPermissionService;
  workspacePath: string;
  workspaceIdentity?: string;
  effectiveMode: "look" | "act";
  preferPointer: boolean;
  allowAppLaunchWithoutWindow: boolean;
}): Promise<
  | { ok: true; contextAppendix?: string; forceReadOnlyTools: boolean }
  | { ok: false; reasonCode: string }
> {
  if (typeof params.cuaPermissionService.listTargetWindows !== "function") {
    if (params.effectiveMode === "act" && params.allowAppLaunchWithoutWindow) {
      return {
        ok: true,
        contextAppendix:
          "[Desktop Assistant Smooth Act Mode: obey LCode approvals, protect password/payment/delete actions, and never act on LCode Dive itself]",
        forceReadOnlyTools: false,
      };
    }
    return { ok: false, reasonCode: "cua_target_preview_unsupported" };
  }
  const listed = await params.cuaPermissionService
    .listTargetWindows(params.workspacePath, params.workspaceIdentity)
    .catch(() => ({ ok: false as const, reason: "window-list-failed" as const }));

  if (!listed.ok) {
    if (
      params.effectiveMode === "act" &&
      params.allowAppLaunchWithoutWindow &&
      listed.reason !== "permission-required" &&
      listed.reason !== "helper-incompatible"
    ) {
      return {
        ok: true,
        contextAppendix:
          "[Desktop Assistant Smooth Act Mode: no external foreground window detected; you may launch the requested app under LCode approval policy]",
        forceReadOnlyTools: false,
      };
    }
    return { ok: false, reasonCode: listed.reason };
  }

  const chosen = listed.windows[0];
  if (!chosen) {
    if (params.effectiveMode === "act" && params.allowAppLaunchWithoutWindow) {
      return {
        ok: true,
        contextAppendix:
          "[Desktop Assistant Smooth Act Mode: no external foreground window detected; you may launch the requested app under LCode approval policy]",
        forceReadOnlyTools: false,
      };
    }
    return { ok: false, reasonCode: "no_target_window" };
  }

  if (params.effectiveMode === "look") {
    if (typeof params.cuaPermissionService.readConfirmedTargetScope !== "function") {
      return { ok: false, reasonCode: "cua_read_unavailable" };
    }
    // 指哪问哪：优先读取物理指针下控件；仅在指针上下文不可用时才降级到窗口摘要，命中密码框必须 fail-closed。
    if (params.preferPointer && listed.pointerContextAvailable) {
      const pointerRead = await params.cuaPermissionService
        .readConfirmedTargetScope(params.workspacePath, params.workspaceIdentity, {
          pid: chosen.pid,
          windowId: chosen.windowId,
          scope: "pointer",
        })
        .catch(() => ({ ok: false as const, reason: "pointer_unavailable" as const }));
      if (pointerRead.ok) {
        return {
          ok: true,
          contextAppendix: [
            "[Desktop Assistant Pointer-Aware Read-Only Context (Zero Writes Permitted)]",
            pointerRead.contextText,
          ].join("\n"),
          forceReadOnlyTools: true,
        };
      }
      if (pointerRead.reason === "protected_field") {
        return { ok: false, reasonCode: "protected_field" };
      }
    }
    const summaryRead = await params.cuaPermissionService
      .readConfirmedTargetScope(params.workspacePath, params.workspaceIdentity, {
        pid: chosen.pid,
        windowId: chosen.windowId,
        scope: "windowSummary",
      })
      .catch(() => ({ ok: false as const, reason: "window_changed" as const }));
    if (!summaryRead.ok) {
      return {
        ok: false,
        reasonCode: summaryRead.reason === "protected_field" ? "protected_field" : "target_changed",
      };
    }
    return {
      ok: true,
      contextAppendix: [
        "[Desktop Assistant Smooth Read-Only Target Context (Zero Writes Permitted)]",
        summaryRead.contextText,
      ].join("\n"),
      forceReadOnlyTools: true,
    };
  }

  return {
    ok: true,
    contextAppendix: `[Desktop Assistant Smooth Target Window: ${chosen.appDisplayName} — ${chosen.windowTitle} (pid=${chosen.pid}, window_id=${chosen.windowId}); obey all LCode L2 high-risk approvals (send/delete/payment/password) and never act on LCode Dive]`,
    forceReadOnlyTools: false,
  };
}

export function shouldAutoResolveSubmission(params: {
  mode: DesktopAssistantMode;
  targetRefId?: string;
  autoResolveTarget?: boolean;
}): boolean {
  if (params.mode === "auto") return true;
  if (params.mode === "ask") return false;
  return !params.targetRefId && params.autoResolveTarget === true;
}
