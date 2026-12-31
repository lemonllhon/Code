import type { DesktopAssistantOverlayEventPayload } from "@lcode/shared/desktop-assistant";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= -32_768 && rounded <= 32_768 ? rounded : null;
}

function readPoint(args: Record<string, unknown>, key = "coordinate"): [number, number] | null {
  const tuple = args[key];
  if (Array.isArray(tuple) && tuple.length >= 2) {
    const x = readInt(tuple[0]);
    const y = readInt(tuple[1]);
    if (x !== null && y !== null) return [x, y];
  }
  if (key === "coordinate") {
    const x = readInt(args.x);
    const y = readInt(args.y);
    if (x !== null && y !== null) return [x, y];
  }
  return null;
}

function trimLabel(raw: unknown, fallback?: string): string | undefined {
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 128);
  return fallback;
}

/**
 * 将 Computer Use 原生工具调用（无论由 LCode 主会话还是灵动岛触发）映射为点击穿透屏幕视觉层事件。
 * 纯函数、零副作用，不读取任何受保护内容或用户输入密码。
 */
export function mapCuaToolCallToOverlayEvents(
  toolName: string,
  rawArgs: unknown,
): DesktopAssistantOverlayEventPayload[] {
  const args = isRecord(rawArgs) ? rawArgs : {};
  if (toolName === "left_click" || toolName === "click") {
    const pt = readPoint(args);
    if (!pt) return [];
    const buttonRaw = typeof args.mouse_button === "string" ? args.mouse_button : args.button;
    const button =
      buttonRaw === "right" || buttonRaw === "r"
        ? "right"
        : buttonRaw === "middle" || buttonRaw === "m"
          ? "middle"
          : "left";
    const label = trimLabel(
      args.label ?? args.target_name,
      button === "right" ? "右键点击" : "点击",
    );
    return [
      { kind: "cursorMove", x: pt[0], y: pt[1], ...(label ? { label } : {}) },
      { kind: "clickRipple", x: pt[0], y: pt[1], button, ...(label ? { label } : {}) },
    ];
  }
  if (toolName === "left_click_drag" || toolName === "drag") {
    const start = readPoint(args, "start_coordinate") ?? readPoint(args, "from");
    const end = readPoint(args, "coordinate") ?? readPoint(args, "to");
    if (!start || !end) return [];
    const label = trimLabel(args.label, "拖动");
    return [
      {
        kind: "dragPath",
        fromX: start[0],
        fromY: start[1],
        toX: end[0],
        toY: end[1],
        ...(label ? { label } : {}),
      },
    ];
  }
  if (toolName === "scroll") {
    const pt = readPoint(args);
    if (!pt) return [];
    const dir = typeof args.direction === "string" ? args.direction : "";
    const label = dir.startsWith("u") ? "向上滚动" : dir.startsWith("d") ? "向下滚动" : "滚动";
    return [{ kind: "cursorMove", x: pt[0], y: pt[1], label }];
  }
  if (toolName === "highlight_screen") {
    const x = readInt(args.x);
    const y = readInt(args.y);
    const w = readInt(args.width);
    const h = readInt(args.height);
    if (x === null || y === null || w === null || h === null || w < 1 || h < 1) return [];
    const id =
      typeof args.id === "string" && args.id.trim() ? args.id.trim().slice(0, 256) : "highlight-1";
    const style =
      args.style === "teach" || args.style === "warning" ? args.style : ("focus" as const);
    const label = trimLabel(args.label);
    const ttlMs =
      typeof args.ttlMs === "number" && Number.isFinite(args.ttlMs)
        ? Math.max(100, Math.min(30_000, Math.round(args.ttlMs)))
        : undefined;
    return [
      {
        kind: "highlightBox",
        id,
        x,
        y,
        width: w,
        height: h,
        style,
        ...(label ? { label } : {}),
        ...(ttlMs ? { ttlMs } : {}),
      },
    ];
  }
  if (toolName === "show_guide") {
    const fx = readInt(args.fromX);
    const fy = readInt(args.fromY);
    const tx = readInt(args.toX);
    const ty = readInt(args.toY);
    if (fx === null || fy === null || tx === null || ty === null) return [];
    const id =
      typeof args.id === "string" && args.id.trim() ? args.id.trim().slice(0, 256) : "guide-1";
    const label = trimLabel(args.label);
    const ttlMs =
      typeof args.ttlMs === "number" && Number.isFinite(args.ttlMs)
        ? Math.max(100, Math.min(30_000, Math.round(args.ttlMs)))
        : undefined;
    return [
      {
        kind: "arrowHint",
        id,
        fromX: fx,
        fromY: fy,
        toX: tx,
        toY: ty,
        ...(label ? { label } : {}),
        ...(ttlMs ? { ttlMs } : {}),
      },
    ];
  }
  if (toolName === "clear_overlay") {
    const id =
      typeof args.id === "string" && args.id.trim() ? args.id.trim().slice(0, 256) : undefined;
    return [{ kind: "clear", ...(id ? { id } : {}) }];
  }
  return [];
}
