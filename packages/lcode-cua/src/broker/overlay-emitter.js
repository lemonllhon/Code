// V2 阶段 2 点击穿透屏幕视觉层实时发射器（零外部依赖、非阻塞、fail-open）。
// 仅消费已完成的非敏感观察边界用于屏幕坐标估算与视觉反馈，绝不缓存权限或参与安全裁决。
import { createConnection } from "node:net";

const CONNECT_TIMEOUT_MS = 500;
const MAX_CACHED_SESSIONS = 16;
const SENSITIVE_ROLE_RE = /password|secure|protected/iu;
const CONTROL_LABELS = new Map([
  ["perform_action", "操作控件"],
  ["set_value", "设置值"],
  ["select_text", "选择文字"],
  ["type", "输入文字"],
  ["paste", "粘贴"],
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= -32_768 && rounded <= 32_768 ? rounded : null;
}

function isValidBounds(bounds) {
  return (
    Array.isArray(bounds) &&
    bounds.length === 4 &&
    bounds.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    bounds[2] > 0 &&
    bounds[3] > 0
  );
}

function trimLabel(raw, fallback) {
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 128);
  return fallback;
}

function workspaceKey(context) {
  return (
    context?.workspaceIdentity?.trim?.() ||
    context?.workspaceKey?.trim?.() ||
    context?.workspacePath
  );
}

function sessionCacheKey(context) {
  return `${workspaceKey(context) ?? ""}\0${context?.sessionId?.trim?.() ?? ""}`;
}

function ttlFor(value) {
  return Number.isFinite(value) ? Math.max(100, Math.min(30_000, Math.round(value))) : undefined;
}

function resolvePointFromObject(source, key = "coordinate") {
  if (!isPlainObject(source)) return null;
  const tuple = source[key];
  if (Array.isArray(tuple) && tuple.length >= 2) {
    const x = readInt(tuple[0]);
    const y = readInt(tuple[1]);
    if (x !== null && y !== null) return [x, y];
  }
  if (key === "coordinate") {
    const x = readInt(source.x);
    const y = readInt(source.y);
    if (x !== null && y !== null) return [x, y];
  }
  return null;
}

export function createOverlayEmitter(options = {}) {
  const socketPath = typeof options.socketPath === "string" ? options.socketPath.trim() : "";
  const token = typeof options.token === "string" ? options.token.trim() : "";
  const configured = Boolean(socketPath && token);
  const observations = new Map();
  let disposed = false;

  function sendEvents(events, context) {
    if (disposed || !configured || !Array.isArray(events) || events.length === 0) return false;
    let payload;
    try {
      // 仅凭会话 ID 无法区分同名工作区与旧轮次迟到的点击或清除帧。
      const { sessionId, turnId } = context;
      const source = { sessionId, workspaceKey: workspaceKey(context), turnId };
      payload = `${JSON.stringify({ token, ...source, events })}\n`;
    } catch (_serializeErr) {
      // 视觉事件序列化失败直接丢弃，绝不阻断 CUA。
      void _serializeErr;
      return false;
    }
    let socket;
    try {
      socket = createConnection(socketPath);
    } catch {
      return false;
    }
    socket.unref?.();
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy());
    socket.once("error", () => socket.destroy());
    socket.once("connect", () => {
      socket.end(payload);
    });
    return true;
  }

  function recordObservation(context, result) {
    const state = result?.structuredContent?.state ?? result?.structuredContent;
    const key = sessionCacheKey(context);
    const prev = observations.get(key);
    observations.delete(key);
    if (!isValidBounds(state?.window?.bounds) || disposed) return;
    const windowBounds = state.window.bounds.map(Math.round);
    const pid = state.app?.pid;
    const windowId = state.window.window_id;
    // Helper 在 structuredContent 中剥离原图。只读配套 image_ref 尺寸，不保留像素或可读文本。
    const frameId = state.frame_id;
    const sameWindow =
      prev &&
      prev.turnId === context?.turnId &&
      pid === prev.pid &&
      windowId === prev.windowId &&
      windowBounds.every((n, index) => n === prev.windowBounds[index]);
    let frame = sameWindow && frameId && prev.frame?.id === frameId ? prev.frame : undefined;
    if (frameId && !state.non_actionable_reason && Array.isArray(result.content)) {
      for (const block of result.content) {
        if (
          block?.type !== "text" ||
          typeof block.text !== "string" ||
          block.text.length > 1024 ||
          !block.text.includes("image_ref")
        )
          continue;
        try {
          const ref = JSON.parse(block.text)?.image_ref;
          if (
            ref?.frame_id === frameId &&
            Number.isSafeInteger(ref.width) &&
            Number.isSafeInteger(ref.height) &&
            ref.width > 0 &&
            ref.height > 0
          ) {
            frame = { id: frameId, width: ref.width, height: ref.height };
            break;
          }
        } catch {
          // 非协议文本块不参与坐标映射。
          continue;
        }
      }
    }
    const elements = new Map();
    for (const row of Array.isArray(state.elements) ? state.elements : []) {
      if (
        !Number.isInteger(row?.index) ||
        !isValidBounds(row.bounds) ||
        row.sensitive === true ||
        SENSITIVE_ROLE_RE.test(row.role ?? "")
      )
        continue;
      elements.set(row.index, row.bounds.map(Math.round));
    }
    // 空树、敏感项和焦点变化均替换旧观察，避免把后台控件的坐标画在用户当前窗口上。
    observations.set(key, {
      pid,
      background: state.app?.active === false || state.window.focused === false,
      turnId: context?.turnId,
      windowId,
      windowBounds,
      elements,
      frame: state.non_actionable_reason ? undefined : frame,
    });
    if (observations.size > MAX_CACHED_SESSIONS)
      observations.delete(observations.keys().next().value);
  }

  function resolveScreenTarget(context, target, fallbackArgs, fallbackKey = "coordinate") {
    // 底层 computer.* 允许直接传控件编号或截图像素元组，语义与 SDK 绑定后的对象一致。
    if (Number.isSafeInteger(target)) target = { type: "element", index: target };
    if (Array.isArray(target) && target.length === 2)
      target = { type: "coordinate", x: target[0], y: target[1] };
    const obs = observations.get(sessionCacheKey(context));
    const ref = fallbackArgs?.app_ref;
    if (
      (obs && obs.turnId !== context?.turnId) ||
      (ref?.pid != null && ref.pid !== obs?.pid) ||
      (ref?.window_id != null && ref.window_id !== obs?.windowId)
    )
      return null;
    if (isPlainObject(target)) {
      if (target.type === "element" && Number.isInteger(target.index)) {
        const box = obs?.elements.get(target.index);
        if (!box) return null;
        const [x, y, w, h] = box;
        return { point: [Math.round(x + w / 2), Math.round(y + h / 2)], box };
      }
      // SDK 的坐标始终是最近截图像素，包括跨 cell 省略 frame_id 的情况。
      if (target.type === "coordinate") {
        const frame = obs?.frame;
        const tx = readInt(target.x);
        const ty = readInt(target.y);
        if (
          !frame ||
          (target.frame_id !== undefined && target.frame_id !== frame.id) ||
          tx === null ||
          ty === null ||
          tx < 0 ||
          ty < 0 ||
          tx >= frame.width ||
          ty >= frame.height
        )
          return null;
        const [x, y, w, h] = obs.windowBounds;
        return {
          point: [
            x + Math.min(w - 1, Math.round((tx * w) / frame.width)),
            y + Math.min(h - 1, Math.round((ty * h) / frame.height)),
          ],
        };
      }
      return null;
    }
    const direct = resolvePointFromObject(fallbackArgs, fallbackKey);
    return direct ? { point: direct } : null;
  }

  function buildEventsForToolCall(toolName, rawArgs, context) {
    const args = isPlainObject(rawArgs) ? rawArgs : {};
    const controlLabel = CONTROL_LABELS.get(toolName);
    if (controlLabel || toolName === "scroll") {
      // 键入、粘贴和辅助功能动作不一定挪动鼠标。只有显式目标才可定位，不能猜焦点、
      // 把语义操作画成一次点击，或将输入值、选区、控件名称带入屏幕标签。
      if (controlLabel && args.target == null) return [];
      const resolved = resolveScreenTarget(context, args.target, args);
      if (!resolved) return [];
      const [x, y] = resolved.point;
      const dir = args.scroll_direction ?? args.direction;
      const scroll = { u: "向上滚动", d: "向下滚动", l: "向左滚动", r: "向右滚动" };
      const label = controlLabel ?? (typeof dir === "string" ? scroll[dir[0]] : null) ?? "滚动";
      return [{ kind: "cursorMove", x, y, label }];
    }
    if (toolName === "left_click" || toolName === "click") {
      const resolved = resolveScreenTarget(context, args.target, args);
      if (!resolved) return [];
      const [x, y] = resolved.point;
      const buttonRaw = typeof args.mouse_button === "string" ? args.mouse_button : args.button;
      const button =
        buttonRaw === "right" || buttonRaw === "r"
          ? "right"
          : buttonRaw === "middle" || buttonRaw === "m"
            ? "middle"
            : "left";
      const label = button === "right" ? "右键点击" : args.click_count === 2 ? "双击" : "点击";
      const events = [
        { kind: "cursorMove", x, y, label },
        { kind: "clickRipple", x, y, button, label },
      ];
      if (resolved.box) {
        events.push({
          kind: "highlightBox",
          id: "cua-active-target",
          x: resolved.box[0],
          y: resolved.box[1],
          width: Math.max(1, resolved.box[2]),
          height: Math.max(1, resolved.box[3]),
          style: "focus",
          label,
          ttlMs: 1_200,
        });
      }
      return events;
    }
    if (toolName === "left_click_drag" || toolName === "drag") {
      // SDK 的 to 元组是截图坐标。帧失效或控件被屏蔽时，不能把原值当成屏幕点。
      const from =
        args.from_target === undefined
          ? (resolveScreenTarget(context, undefined, args, "start_coordinate") ??
            resolveScreenTarget(context, undefined, args, "from"))
          : resolveScreenTarget(context, args.from_target, args);
      const to = resolveScreenTarget(context, args.to, args);
      if (!from || !to) return [];
      return [
        {
          kind: "dragPath",
          fromX: from.point[0],
          fromY: from.point[1],
          toX: to.point[0],
          toY: to.point[1],
          label: "拖动",
        },
      ];
    }
    if (toolName === "highlight_screen") {
      const x = readInt(args.x);
      const y = readInt(args.y);
      const width = readInt(args.width);
      const height = readInt(args.height);
      if ([x, y, width, height].includes(null) || width < 1 || height < 1) return [];
      const id =
        typeof args.id === "string" && args.id.trim()
          ? args.id.trim().slice(0, 256)
          : "highlight-1";
      const style = args.style === "teach" || args.style === "warning" ? args.style : "focus";
      const label = trimLabel(args.label);
      const ttlMs = ttlFor(args.ttlMs);
      return [
        {
          kind: "highlightBox",
          id,
          x,
          y,
          width,
          height,
          style,
          ...(label ? { label } : {}),
          ...(ttlMs ? { ttlMs } : {}),
        },
      ];
    }
    if (toolName === "show_guide") {
      const fromX = readInt(args.fromX);
      const fromY = readInt(args.fromY);
      const toX = readInt(args.toX);
      const toY = readInt(args.toY);
      if (fromX === null || fromY === null || toX === null || toY === null) return [];
      const id =
        typeof args.id === "string" && args.id.trim() ? args.id.trim().slice(0, 256) : "guide-1";
      const label = trimLabel(args.label);
      const ttlMs = ttlFor(args.ttlMs);
      return [
        {
          kind: "arrowHint",
          id,
          fromX,
          fromY,
          toX,
          toY,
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

  return {
    get enabled() {
      return configured && !disposed;
    },
    recordObservation,
    resolveScreenPoint(context, target, fallbackArgs) {
      return resolveScreenTarget(context, target, fallbackArgs)?.point ?? null;
    },
    prepareFeedback(toolName, rawArgs, context) {
      const events = buildEventsForToolCall(toolName, rawArgs, context);
      const end = events[0];
      const point = !end ? null : end.kind === "dragPath" ? [end.toX, end.toY] : [end.x, end.y];
      const hidden =
        rawArgs?.strategy === "a11y" &&
        (rawArgs.target?.type === "element" || Number.isSafeInteger(rawArgs.target)) &&
        observations.get(sessionCacheKey(context))?.background;
      return { point, emit: () => !hidden && sendEvents(events, context) };
    },
    handleVisualOnlyTool(toolName, rawArgs, context, onVisualAction) {
      if (!["highlight_screen", "show_guide", "clear_overlay"].includes(toolName)) return null;
      if (
        context?.remoteSessionId ||
        context?.clientMode !== "desktop-continuous" ||
        context.deliveryKind !== "desktop-continuous"
      )
        return { blockedRemote: true };
      const args = isPlainObject(rawArgs) ? rawArgs : {};
      const emitted = sendEvents(buildEventsForToolCall(toolName, args, context), context);
      if (onVisualAction) {
        try {
          onVisualAction({ toolName, arguments: args, context });
        } catch (_visualBroadcastError) {
          // 视觉广播回调异常不得阻断纯视觉标注回执。
          void _visualBroadcastError;
        }
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, visualOnly: true, emitted }) }],
      };
    },
    clearSession(context) {
      observations.delete(sessionCacheKey(context));
    },
    dispose() {
      disposed = true;
      observations.clear();
    },
  };
}
