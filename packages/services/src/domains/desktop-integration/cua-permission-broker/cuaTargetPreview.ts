import { randomUUID } from "node:crypto";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type {
  CuaConfirmedTargetReadResult,
  CuaTargetWindowListResult,
  CuaTargetWindowSummary,
} from "@lcode/lcode-cua/broker";

const PROTECTED_ROLE_RE = /password|secure|protected/iu;
const ASSISTANT_SELF_NAME_RE = /^lcode[ _-]?(?:dive|desktop[ _-]?assistant)(?:\.exe|\.app)?$/iu;
const MAX_CANDIDATE_WINDOWS = 16;
const MAX_SUMMARY_ELEMENTS = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isProtectedElementRole(role: unknown): boolean {
  return typeof role === "string" && PROTECTED_ROLE_RE.test(role);
}

function readOptionalPid(raw: unknown): number | undefined {
  const num =
    typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

export function isSelfOrAssistantWindow(
  win: { pid: number; appDisplayName: string; bundleId?: string },
  excludedPids: { launcherPid?: number; assistantPid?: number },
): boolean {
  if (excludedPids.launcherPid !== undefined && win.pid === excludedPids.launcherPid) return true;
  if (excludedPids.assistantPid !== undefined && win.pid === excludedPids.assistantPid) return true;
  if (win.bundleId && win.bundleId.trim().toLowerCase() === "dev.lcode.dive") return true;
  return ASSISTANT_SELF_NAME_RE.test(win.appDisplayName.trim());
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

function extractRawWindows(result: unknown): unknown[] {
  if (!isRecord(result)) return [];
  const structured = result.structuredContent;
  if (isRecord(structured) && Array.isArray(structured.windows)) return structured.windows;
  if (Array.isArray(structured)) return structured;
  const content = Array.isArray(result.content) ? result.content : [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
    try {
      const parsed: unknown = JSON.parse(block.text);
      if (isRecord(parsed) && Array.isArray(parsed.windows)) return parsed.windows;
      if (Array.isArray(parsed)) return parsed;
    } catch (_nonJsonBlock) {
      // 忽略非 JSON 文本块，只接受结构化窗口列表。
      void _nonJsonBlock;
    }
  }
  return [];
}

function normalizeWindowEntry(
  raw: unknown,
): (CuaTargetWindowSummary & { bundleId?: string }) | null {
  if (!isRecord(raw)) return null;
  const app = isRecord(raw.app) ? raw.app : undefined;
  const pid = readOptionalPid(raw.pid ?? app?.pid);
  const rawWindowId = raw.window_id ?? raw.windowId;
  const windowId =
    typeof rawWindowId === "number" && Number.isSafeInteger(rawWindowId) && rawWindowId >= 0
      ? rawWindowId
      : null;
  if (pid === undefined || windowId === null) return null;
  const rawAppName =
    (typeof raw.app_name === "string" && raw.app_name.trim()) ||
    (typeof raw.appName === "string" && raw.appName.trim()) ||
    (typeof app?.name === "string" && app.name.trim()) ||
    `PID ${pid}`;
  const rawTitle =
    (typeof raw.title === "string" && raw.title.trim()) ||
    (typeof raw.window_title === "string" && raw.window_title.trim()) ||
    rawAppName;
  const bundleId =
    typeof raw.bundle_id === "string"
      ? raw.bundle_id
      : typeof app?.bundle_id === "string"
        ? app.bundle_id
        : undefined;
  return {
    pid,
    windowId,
    appDisplayName: rawAppName.slice(0, 256),
    windowTitle: rawTitle.slice(0, 256),
    focused: raw.focused === true || raw.is_focused === true,
    ...(bundleId ? { bundleId } : {}),
  };
}

/** 仅枚举候选本机窗口元数据（应用名/标题/pid/windowId），零截屏、零读取控件值，自动排除 LCode 与小窗自身。 */
export async function listTargetWindowsWithRuntime(
  runtime: ComputerUseRuntime,
  params: {
    workspacePath: string;
    workspaceIdentity?: string;
    pointerContextAvailable: boolean;
    launcherPid?: number;
    assistantPid?: number;
  },
): Promise<CuaTargetWindowListResult> {
  const context = buildLocalReadContext(params.workspacePath, params.workspaceIdentity);
  try {
    const result = await runtime.execute({
      toolName: "list_windows",
      arguments: {},
      context,
    });
    if (!isRecord(result) || result.isError === true) {
      return { ok: false, reason: "window-list-failed" };
    }
    const excluded = {
      launcherPid: params.launcherPid ?? readOptionalPid(process.env.LCODE_CUA_LAUNCHER_PID),
      assistantPid: params.assistantPid ?? readOptionalPid(process.env.LCODE_DIVE_ASSISTANT_PID),
    };
    const seen = new Set<string>();
    const windows: CuaTargetWindowSummary[] = [];
    for (const raw of extractRawWindows(result)) {
      const normalized = normalizeWindowEntry(raw);
      if (!normalized) continue;
      if (isSelfOrAssistantWindow(normalized, excluded)) continue;
      const key = `${normalized.pid}:${normalized.windowId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      windows.push({
        pid: normalized.pid,
        windowId: normalized.windowId,
        appDisplayName: normalized.appDisplayName,
        windowTitle: normalized.windowTitle,
        focused: normalized.focused,
      });
    }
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
