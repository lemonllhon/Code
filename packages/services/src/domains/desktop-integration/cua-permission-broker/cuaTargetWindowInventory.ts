import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type { CuaTargetWindowSummary } from "@lcode/lcode-cua/broker";

const ASSISTANT_SELF_NAME_RE =
  /^lcode(?:[ _-]?(?:dev|preview|dive|desktop[ _-]?assistant))?(?:\.exe|\.app)?$/iu;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readOptionalPid(raw: unknown): number | undefined {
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

function extractList(result: unknown, key: "apps" | "windows"): unknown[] | undefined {
  if (!isRecord(result) || result.isError === true) return undefined;
  const structured = result.structuredContent;
  if (isRecord(structured) && Array.isArray(structured[key])) return structured[key];
  if (Array.isArray(structured)) return structured;
  const content = Array.isArray(result.content) ? result.content : [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
    try {
      const parsed: unknown = JSON.parse(block.text);
      if (isRecord(parsed) && Array.isArray(parsed[key])) return parsed[key];
      if (Array.isArray(parsed)) return parsed;
    } catch (_nonJsonBlock) {
      // 忽略非 JSON 文本块，只接受结构化窗口列表。
      void _nonJsonBlock;
    }
  }
  return undefined;
}

type TargetApp = { pid: number; appDisplayName: string; active: boolean; bundleId?: string };

function normalizeWindowEntry(raw: unknown, app: TargetApp): CuaTargetWindowSummary | null {
  if (!isRecord(raw) || raw.onscreen === false || raw.window_id_fallback === true) return null;
  const taggedPid = raw.pid ?? (isRecord(raw.app) ? raw.app.pid : undefined);
  if (taggedPid !== undefined && readOptionalPid(taggedPid) !== app.pid) return null;
  const rawWindowId = raw.window_id ?? raw.windowId;
  const windowId =
    typeof rawWindowId === "number" && Number.isSafeInteger(rawWindowId) && rawWindowId >= 0
      ? rawWindowId
      : null;
  if (windowId === null) return null;
  const rawTitle =
    (typeof raw.title === "string" && raw.title.trim()) ||
    (typeof raw.window_title === "string" && raw.window_title.trim()) ||
    app.appDisplayName;
  return {
    pid: app.pid,
    windowId,
    appDisplayName: app.appDisplayName,
    windowTitle: rawTitle.slice(0, 256),
    focused: app.active && (raw.focused === true || raw.is_focused === true),
  };
}

export async function readTargetApps(
  runtime: ComputerUseRuntime,
  context: ComputerUseRuntimeContext,
  excluded: { launcherPid?: number; assistantPid?: number },
  foregroundOnly = false,
): Promise<TargetApp[] | "ambiguous_target_window" | "window-list-failed"> {
  const apps = extractList(
    await runtime.execute({ toolName: "list_apps", arguments: {}, context }),
    "apps",
  );
  if (!apps) return "window-list-failed";
  const candidates = new Map<number, TargetApp>();
  let activeSeen = false;
  for (const raw of apps) {
    if (!isRecord(raw)) continue;
    const pid = readOptionalPid(raw.pid);
    if (foregroundOnly) {
      if (raw.active !== true) continue;
      // 排除自身之前先核对活动应用，避免把小窗与外部应用同时报告活动误判成唯一前台。
      if (activeSeen) return "ambiguous_target_window";
      if (pid === undefined) return "window-list-failed";
      activeSeen = true;
    }
    if (pid === undefined) continue;
    const app = {
      pid,
      active: raw.active === true,
      appDisplayName:
        (typeof raw.name === "string" && raw.name.trim().slice(0, 256)) || "PID " + pid,
      bundleId: typeof raw.bundle_id === "string" ? raw.bundle_id : undefined,
    };
    if (!isSelfOrAssistantWindow(app, excluded)) candidates.set(pid, app);
  }
  return Array.from(candidates.values()).sort((a, b) => Number(b.active) - Number(a.active));
}

export async function readTargetWindows(
  runtime: ComputerUseRuntime,
  context: ComputerUseRuntimeContext,
  app: TargetApp,
) {
  // Helper 的 list_windows 必须带 app_ref，返回的每个窗口只含窗口属性，身份来自 list_apps。
  const entries = extractList(
    await runtime.execute({
      toolName: "list_windows",
      arguments: { app_ref: { pid: app.pid } },
      context,
    }),
    "windows",
  );
  if (!entries) return undefined;
  const windows: CuaTargetWindowSummary[] = [];
  const ids = new Set<number>();
  for (const raw of entries) {
    const win = normalizeWindowEntry(raw, app);
    if (!win || ids.has(win.windowId)) continue;
    ids.add(win.windowId);
    windows.push(win);
  }
  return { windows, ids, empty: entries.length === 0 };
}
