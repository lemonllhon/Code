import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
  desktopAssistantOverlayEventPayloadSchema,
  type DesktopAssistantOverlayEventPayload,
} from "@lcode/shared/desktop-assistant";
import {
  spawnAssistantBridgeProcess,
  type AssistantBridgeTransport,
} from "./desktopAssistantProcessTransport.js";

const MAX_OVERLAY_LINE_BYTES = 32 * 1024;
const MAX_EVENTS_PER_FRAME = 16;

function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function defaultOverlaySocketPath(platform: NodeJS.Platform, nonce: string): string {
  if (platform === "win32") {
    return `\\\\.\\pipe\\lcode-dive-overlay-${process.pid}-${nonce}`;
  }
  return join(tmpdir(), `lcode-dive-overlay-${process.pid}-${nonce}.sock`);
}

export interface DesktopAssistantOverlayBridge {
  readonly socketPath: string;
  readonly token: string;
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

/**
 * Desktop Main 侧点击穿透视觉层本地鉴权管道：
 * 接收来自受信任 `node_repl`（`packages/lcode-cua`）的动作与教学标注事件，
 * 校验 256-bit 会话令牌及白名单 schema 后驱动 `lcode-dive` 覆盖层渲染。
 */
export function createDesktopAssistantOverlayBridge(options: {
  onOverlayEvent: (
    event: DesktopAssistantOverlayEventPayload,
    sessionId?: string,
    workspaceKey?: string,
    turnId?: string,
  ) => void;
  logger?: {
    warn?: (...args: unknown[]) => void;
  };
  platform?: NodeJS.Platform;
  socketPath?: string;
  token?: string;
}): DesktopAssistantOverlayBridge {
  const platform = options.platform ?? process.platform;
  const nonce = randomBytes(8).toString("hex");
  const socketPath = options.socketPath ?? defaultOverlaySocketPath(platform, nonce);
  const token = options.token ?? randomBytes(32).toString("hex");
  const activeSockets = new Set<Socket>();
  let closed = false;

  function processLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (closed || !trimmed || Buffer.byteLength(trimmed, "utf8") > MAX_OVERLAY_LINE_BYTES) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_badJson) {
      // 忽略损坏的非 JSON 帧，绝不影响主进程稳定性。
      void _badJson;
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    if (typeof record.token !== "string" || !constantTimeTokenEquals(token, record.token)) {
      return;
    }
    const { sessionId, workspaceKey, turnId } = record;
    if (
      (sessionId !== undefined &&
        (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 256)) ||
      (workspaceKey !== undefined &&
        (!sessionId ||
          typeof workspaceKey !== "string" ||
          !workspaceKey.trim() ||
          workspaceKey.length > 2048)) ||
      (turnId !== undefined &&
        (!workspaceKey || typeof turnId !== "string" || !turnId.trim() || turnId.length > 256))
    )
      return;
    const rawEvents = Array.isArray(record.events)
      ? record.events.slice(0, MAX_EVENTS_PER_FRAME)
      : record.event
        ? [record.event]
        : [];
    for (const candidate of rawEvents) {
      const validated = desktopAssistantOverlayEventPayloadSchema.safeParse(candidate);
      if (validated.success) {
        options.onOverlayEvent(validated.data, sessionId, workspaceKey, turnId);
      }
    }
  }

  const server: Server = createServer((socket) => {
    if (closed) {
      socket.destroy();
      return;
    }
    activeSockets.add(socket);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > MAX_OVERLAY_LINE_BYTES * 2) {
        socket.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        processLine(line);
        idx = buffer.indexOf("\n");
      }
    });
    socket.on("end", () => {
      if (buffer.trim()) processLine(buffer);
      buffer = "";
    });
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("close", () => {
      activeSockets.delete(socket);
    });
  });

  const ready = new Promise<void>((resolveReady) => {
    server.once("error", (err) => {
      options.logger?.warn?.("[desktop-assistant] overlay bridge listen failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      resolveReady();
    });
    server.listen(socketPath, () => {
      if (platform !== "win32") {
        void chmod(socketPath, 0o600).catch(() => undefined);
      }
      resolveReady();
    });
  });

  return {
    socketPath,
    token,
    ready,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await ready;
      for (const socket of Array.from(activeSockets)) {
        socket.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolveClose) => {
        if (!server.listening) {
          resolveClose();
          return;
        }
        server.close(() => resolveClose());
      });
      if (platform !== "win32") {
        await rm(socketPath, { force: true }).catch(() => undefined);
      }
    },
  };
}

/**
 * 主会话没有灵动岛绑定，单独复用私有 stdio 协议，仅允许无交互权限的绘制进程。
 * 不创建 Local Host、窗口或会话绑定，不接收提交、导航、快捷键及采音请求。
 */
export function createPassiveOverlayRenderer(spawnProcess = spawnAssistantBridgeProcess) {
  type Renderer = {
    transport: AssistantBridgeTransport;
    bindingId: string;
    pending: DesktopAssistantOverlayEventPayload[];
    ready: boolean;
    seq: number;
  };
  let active: Renderer | null = null;
  let idle: NodeJS.Timeout | undefined;
  const closing = new Set<Promise<void>>();
  function forget() {
    clearTimeout(idle);
    active = null;
  }
  async function stop(reason: "owner_closed" | "app_quit" | "protocol_error" = "owner_closed") {
    const renderer = active;
    forget();
    if (renderer) {
      const done = renderer.transport.shutdown(reason).catch(() => renderer.transport.kill());
      closing.add(done);
      void done.then(() => closing.delete(done));
    }
    // 先关窗口再退应用时，前一次异步 shutdown 仍可能在等待子进程退出。
    if (reason === "app_quit") await Promise.all(closing);
  }
  function send(renderer: Renderer, event: DesktopAssistantOverlayEventPayload) {
    if (!renderer.ready) {
      if (renderer.pending.length >= 64) renderer.pending.shift();
      renderer.pending.push(event);
      return;
    }
    if (
      !renderer.transport.send({
        type: "host.overlayEvent",
        bindingId: renderer.bindingId,
        bindingGeneration: 1,
        seq: ++renderer.seq,
        event,
      })
    )
      void stop("protocol_error");
  }
  function start(binaryPath: string): Renderer {
    const nonce = randomUUID();
    const bindingId = randomUUID();
    const transport = spawnProcess({
      binaryPath,
      nonce,
      extraArgs: ["--overlay-only"],
      onMessage(message) {
        const renderer = active;
        if (renderer?.bindingId !== bindingId) return;
        if (
          renderer.ready ||
          message.type !== "assistant.hello" ||
          message.nonce !== nonce ||
          message.capabilities.length !== 0 ||
          !transport.send({
            type: "host.helloAck",
            protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
            protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
            accepted: true,
            capabilities: [],
            binding: {
              bindingId,
              bindingGeneration: 1,
              modeCapabilities: { ask: false, look: false, act: false },
            },
          })
        ) {
          void stop("protocol_error");
          return;
        }
        renderer.ready = true;
        for (const event of renderer.pending.splice(0)) {
          if (active !== renderer) break;
          send(renderer, event);
        }
      },
      onProtocolError() {
        if (active?.bindingId === bindingId) void stop("protocol_error");
      },
      onExit() {
        if (active?.bindingId === bindingId) forget();
      },
    });
    return { transport, bindingId, pending: [], ready: false, seq: 0 };
  }
  return {
    stop,
    show(binaryPath: string, event: DesktopAssistantOverlayEventPayload) {
      if (!active && event.kind === "clear") return;
      active ??= start(binaryPath);
      clearTimeout(idle);
      // 所有标注最长显示 30 秒，空闲后释放进程。实际消隐由 Rust 动画时钟驱动。
      idle = setTimeout(() => void stop(), 31_000);
      idle.unref();
      send(active, event);
    },
  };
}

/** 解析随包或本地构建的阶段 4 原生 Rust CUA 底座（`lcode-cua-native`）路径。 */
export function resolveBundledCuaNativeBinaryPath(options: {
  isPackaged: boolean;
  resourcesPath?: string;
  mainDirname: string;
  platform?: NodeJS.Platform;
  arch?: string;
}): string | undefined {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const exe = platform === "win32" ? "lcode-cua-native.exe" : "lcode-cua-native";
  const candidates: string[] = [];
  if (options.isPackaged && options.resourcesPath) {
    candidates.push(join(options.resourcesPath, "tools", "lcode-cua-native", exe));
  } else {
    const workspaceRoot = resolve(options.mainDirname, "../../../..");
    candidates.push(
      join(
        workspaceRoot,
        "packages",
        "desktop",
        "bundled-tools",
        `${platform}-${arch}`,
        "lcode-cua-native",
        exe,
      ),
      join(workspaceRoot, "crates", "lcode-cua-native", "target", "release", exe),
      join(workspaceRoot, "crates", "lcode-cua-native", "target", "debug", exe),
    );
  }
  return candidates.find((candidate) => existsSync(candidate));
}
