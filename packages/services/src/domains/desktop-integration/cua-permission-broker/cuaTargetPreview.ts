import { randomUUID } from "node:crypto";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type {
  CuaConfirmedTargetReadResult,
  CuaTargetWindowListResult,
  CuaTargetWindowSummary,
} from "@lcode/lcode-cua/broker";

import {
  isRecord,
  readOptionalPid,
  isSelfOrAssistantWindow,
  readTargetApps,
  readTargetWindows,
} from "./cuaTargetWindowInventory.js";

const PROTECTED_ROLE_RE = /password|secure|protected/iu;
const MAX_CANDIDATE_WINDOWS = 16;
const MAX_SUMMARY_ELEMENTS = 24;

export function isProtectedElementRole(role: unknown): boolean {
  return typeof role === "string" && PROTECTED_ROLE_RE.test(role);
}

function buildLocalReadContext(
  workspacePath: string,
  workspaceIdentity?: string,
): ComputerUseRuntimeContext {
  return {
    workspacePath,
    workspaceIdentity,
    workspaceKey: workspaceIdentity?.trim() || workspacePath,
    sessionId: randomUUID(),
    runtimeScope: "main",
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
  };
}

/** 仅枚举候选本机窗口元数据（应用名/标题/pid/windowId），零截屏、零读取控件值，自动排除 LCode 与小窗自身。 */
export async function listTargetWindowsWithRuntime(
  runtime: ComputerUseRuntime,
  params: {
    workspacePath: string;
    workspaceIdentity?: string;
    pointerContextAvailable: boolean;
    foregroundOnly?: boolean;
    backgroundBrowserOnly?: boolean;
    launcherPid?: number;
    assistantPid?: number;
  },
  platform: NodeJS.Platform = process.platform,
): Promise<CuaTargetWindowListResult> {
  const context = buildLocalReadContext(params.workspacePath, params.workspaceIdentity);
  try {
    const background = params.backgroundBrowserOnly === true;
    if (background && (platform !== "win32" || params.foregroundOnly !== false))
      return { ok: false, reason: "unavailable" };
    const excluded = {
      launcherPid: params.launcherPid ?? readOptionalPid(process.env.LCODE_CUA_LAUNCHER_PID),
      assistantPid: params.assistantPid ?? readOptionalPid(process.env.LCODE_DIVE_ASSISTANT_PID),
    };
    const failed = { ok: false, reason: "window-list-failed" } as const;
    const ordered = await readTargetApps(runtime, context, excluded, params);
    if (typeof ordered === "string") return { ok: false, reason: ordered };
    // 手动预览只展示前 16 个窗口。自动选窗必须验证候选集完整，部分结果不能证明唯一。
    if (background && ordered.length > MAX_CANDIDATE_WINDOWS)
      return { ok: false, reason: "ambiguous_target_window" };
    const windows: CuaTargetWindowSummary[] = [];
    for (const app of ordered.slice(0, MAX_CANDIDATE_WINDOWS)) {
      const entries = await readTargetWindows(runtime, context, app, background);
      if (!entries) {
        // 手动选窗时某个后台应用可能恰好退出，前台查询失败则不再继续。
        if (background || app.active) return failed;
        continue;
      }
      // 编辑层交还焦点时，应用活动标记可能先于窗口焦点更新。只复核一次原应用，
      // 不将工具报错、无有效身份的窗口或切换到新窗口当作临时失焦。
      if (
        params.foregroundOnly &&
        (entries.empty || entries.windows.length > 0) &&
        !entries.windows.some((win) => win.focused)
      ) {
        const checked = await readTargetApps(runtime, context, excluded, { foregroundOnly: true });
        if (typeof checked === "string") return { ok: false, reason: checked };
        const current = checked[0];
        if (
          !current ||
          current.pid !== app.pid ||
          current.appDisplayName !== app.appDisplayName ||
          current.bundleId !== app.bundleId
        ) {
          return { ok: false, reason: "window_changed" };
        }
        const refreshed = await readTargetWindows(runtime, context, current);
        if (!refreshed) return failed;
        // 原窗口已全部消失时也属于换窗，不能当作无目标继续点名派发。
        if (!entries.empty && !refreshed.windows.some((win) => entries.ids.has(win.windowId))) {
          return { ok: false, reason: "window_changed" };
        }
        for (const win of refreshed.windows) {
          if (!entries.empty && !entries.ids.has(win.windowId)) {
            if (win.focused) return { ok: false, reason: "window_changed" };
            continue;
          }
          windows.push(win);
        }
      } else {
        for (const win of entries.windows) windows.push(win);
      }
      if (background && windows.length > MAX_CANDIDATE_WINDOWS)
        return { ok: false, reason: "ambiguous_target_window" };
      if (!background && windows.length >= MAX_CANDIDATE_WINDOWS) break;
    }
    if (params.foregroundOnly && windows.filter((win) => win.focused).length > 1)
      return { ok: false, reason: "ambiguous_target_window" };
    windows.sort((a, b) => Number(b.focused) - Number(a.focused));
    return {
      ok: true,
      windows: windows.slice(0, MAX_CANDIDATE_WINDOWS),
      pointerContextAvailable: params.pointerContextAvailable,
    };
  } catch (_listFailed) {
    // 窗口列表读取失败直接 fail-closed，不猜测焦点或降级整屏截图。
    void _listFailed;
    return { ok: false, reason: "window-list-failed" };
  } finally {
    try {
      await runtime.closeSession(context);
    } finally {
      await runtime.dispose();
    }
  }
}

function errorTextOf(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? result.content : [];
  return content
    .map((block) => (isRecord(block) && typeof block.text === "string" ? block.text : ""))
    .join(" ");
}

/** 仅在用户显式确认目标与范围后执行单次只读观察；命中密码框/保护字段或窗口变更时立即拒绝且零整屏回退。 */
export async function readConfirmedTargetScopeWithRuntime(
  runtime: ComputerUseRuntime,
  params: {
    workspacePath: string;
    workspaceIdentity?: string;
    pid: number;
    windowId: number;
    scope: "windowSummary" | "pointer";
    launcherPid?: number;
    assistantPid?: number;
  },
): Promise<CuaConfirmedTargetReadResult> {
  const excluded = {
    launcherPid: params.launcherPid ?? readOptionalPid(process.env.LCODE_CUA_LAUNCHER_PID),
    assistantPid: params.assistantPid ?? readOptionalPid(process.env.LCODE_DIVE_ASSISTANT_PID),
  };
  if (
    !Number.isSafeInteger(params.pid) ||
    params.pid <= 0 ||
    !Number.isSafeInteger(params.windowId) ||
    params.windowId < 0 ||
    isSelfOrAssistantWindow({ pid: params.pid, appDisplayName: "" }, excluded)
  ) {
    return { ok: false, reason: "unavailable" };
  }

  const context = buildLocalReadContext(params.workspacePath, params.workspaceIdentity);
  try {
    if (params.scope === "pointer") {
      const result = await runtime.execute({
        toolName: "get_app_state",
        arguments: {
          app_ref: { pid: params.pid, window_id: params.windowId },
          pointer_only: true,
          include_screenshot: false,
          tree_shown_to_model: false,
        },
        context,
      });
      if (!isRecord(result)) return { ok: false, reason: "pointer_unavailable" };
      if (result.isError === true) {
        const text = errorTextOf(result);
        if (PROTECTED_ROLE_RE.test(text)) return { ok: false, reason: "protected_field" };
        if (/window|app_not_found|stale/iu.test(text))
          return { ok: false, reason: "window_changed" };
        return { ok: false, reason: "pointer_unavailable" };
      }
      const state = isRecord(result.structuredContent) ? result.structuredContent : null;
      const app = state && isRecord(state.app) ? state.app : null;
      const win = state && isRecord(state.window) ? state.window : null;
      const pointer = state && isRecord(state.pointer) ? state.pointer : null;
      if (!app || app.pid !== params.pid || !win || win.window_id !== params.windowId) {
        return { ok: false, reason: "window_changed" };
      }
      if (!pointer || typeof pointer.role !== "string" || !pointer.role.trim()) {
        return { ok: false, reason: "pointer_unavailable" };
      }
      if (pointer.sensitive === true || isProtectedElementRole(pointer.role)) {
        return { ok: false, reason: "protected_field" };
      }
      const appDisplayName =
        (typeof app.name === "string" && app.name.trim()) || `PID ${params.pid}`;
      const windowTitle = (typeof win.title === "string" && win.title.trim()) || appDisplayName;
      const name =
        typeof pointer.name === "string" && pointer.name.trim() ? pointer.name.trim() : "";
      const desc =
        typeof pointer.description === "string" && pointer.description.trim()
          ? pointer.description.trim()
          : "";
      const label = name ? `${pointer.role} "${name}"` : pointer.role;
      const contextText = [
        `Target window: ${appDisplayName} — ${windowTitle} (pid=${params.pid}, window_id=${params.windowId})`,
        `Pointer control (read-only): role=${pointer.role}${name ? `, name=${JSON.stringify(name)}` : ""}${desc ? `, description=${JSON.stringify(desc)}` : ""}`,
      ].join("\n");
      return {
        ok: true,
        appDisplayName,
        windowTitle,
        scope: "pointer",
        scopeSummary: `${appDisplayName} · ${label}`,
        contextText,
      };
    }

    const result = await runtime.execute({
      toolName: "get_app_state",
      arguments: {
        app_ref: { pid: params.pid, window_id: params.windowId },
        include_screenshot: false,
        tree_shown_to_model: false,
      },
      context,
    });
    if (!isRecord(result) || result.isError === true) {
      return { ok: false, reason: "window_changed" };
    }
    const state = isRecord(result.structuredContent) ? result.structuredContent : null;
    const app = state && isRecord(state.app) ? state.app : null;
    const win = state && isRecord(state.window) ? state.window : null;
    const elements = state && Array.isArray(state.elements) ? state.elements : null;
    if (
      !app ||
      app.pid !== params.pid ||
      !win ||
      win.window_id !== params.windowId ||
      win.window_id_fallback === true ||
      !elements
    ) {
      return { ok: false, reason: "window_changed" };
    }
    // 若当前焦点落在密码框或受保护控件，直接拒绝整次只读观察且零值外发、零整屏回退。
    const focusedProtected = elements.some(
      (row) =>
        isRecord(row) &&
        row.focused === true &&
        (row.sensitive === true || isProtectedElementRole(row.role)),
    );
    if (focusedProtected) {
      return { ok: false, reason: "protected_field" };
    }
    const appDisplayName = (typeof app.name === "string" && app.name.trim()) || `PID ${params.pid}`;
    const windowTitle = (typeof win.title === "string" && win.title.trim()) || appDisplayName;
    const safeItems: string[] = [];
    for (const row of elements) {
      if (!isRecord(row) || row.visible === false) continue;
      if (row.sensitive === true || isProtectedElementRole(row.role)) continue;
      const role = typeof row.role === "string" ? row.role.trim() : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      if (!role || !name) continue;
      safeItems.push(`- [${role}] ${name.slice(0, 120)}`);
      if (safeItems.length >= MAX_SUMMARY_ELEMENTS) break;
    }
    const contextText = [
      `Target window: ${appDisplayName} — ${windowTitle} (pid=${params.pid}, window_id=${params.windowId})`,
      `Visible controls (read-only metadata only, sensitive fields excluded, no screenshot):`,
      ...(safeItems.length > 0 ? safeItems : ["- (no named non-sensitive controls)"]),
    ].join("\n");
    return {
      ok: true,
      appDisplayName,
      windowTitle,
      scope: "windowSummary",
      scopeSummary: `${appDisplayName} · ${windowTitle} (${safeItems.length} controls)`,
      contextText,
    };
  } catch (_readFailed) {
    // 观察失败 fail-closed，禁止静默降级整屏截图。
    void _readFailed;
    return { ok: false, reason: "window_changed" };
  } finally {
    try {
      await runtime.closeSession(context);
    } finally {
      await runtime.dispose();
    }
  }
}
