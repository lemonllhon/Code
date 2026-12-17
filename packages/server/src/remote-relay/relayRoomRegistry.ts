/* 自建远控网关房间注册表：维护每房间串行队列、WebSocket 生命周期与全局活跃客户端连接计数。 */
import type { IncomingMessage } from "node:http";
import type { RawData, WebSocket as WsWebSocket } from "ws";
import { RelayMultiDeviceRoomHandler } from "./relayMultiRoomHandler.js";
import { normalizeWsBinaryPayload, RelayRoomSocketSet } from "./relaySocketManager.js";
import type { RelaySqliteStore } from "./relaySqliteStore.js";
import {
  CLOSE_NORMAL,
  CLOSE_PROTOCOL_VIOLATION,
  CLOSE_ROOM_MISSING,
  CLOSE_SERVICE_RESTART,
  MAX_CONTROL_FRAME_BYTES,
  ROOM_ID_PATTERN,
} from "./relayTypes.js";

interface ManagedRoomEntry {
  readonly roomId: string;
  readonly sockets: RelayRoomSocketSet;
  readonly multi: RelayMultiDeviceRoomHandler;
  queueTail: Promise<void>;
}

export class RelayRoomRegistry {
  private readonly rooms = new Map<string, ManagedRoomEntry>();
  private readonly usageListeners = new Set<(activeClientCount: number) => void>();
  private shuttingDown = false;

  constructor(
    private readonly store: RelaySqliteStore,
    private readonly now: () => number = () => Date.now(),
  ) {
    const bootRooms = this.store.reconcileLiveRoomsOnBoot(this.now());
    for (const roomId of bootRooms) {
      const entry = this.getOrCreateEntry(roomId);
      this.enqueue(entry, () => this.runRoomAlarm(entry));
    }
  }

  onUsageChange(listener: (activeClientCount: number) => void): () => void {
    this.usageListeners.add(listener);
    return () => this.usageListeners.delete(listener);
  }

  getActiveClientUsageCount(): number {
    let total = 0;
    for (const entry of this.rooms.values()) {
      total += entry.sockets.countActiveClientSockets();
    }
    return total;
  }

  private notifyUsageChanged(): void {
    const count = this.getActiveClientUsageCount();
    for (const listener of this.usageListeners) {
      listener(count);
    }
  }

  private getOrCreateEntry(roomId: string): ManagedRoomEntry {
    let existing = this.rooms.get(roomId);
    if (existing) return existing;
    const sockets = new RelayRoomSocketSet();
    const entry: ManagedRoomEntry = {
      roomId,
      sockets,
      multi: new RelayMultiDeviceRoomHandler(
        roomId,
        this.store,
        sockets,
        () => this.enqueue(entry, () => this.runRoomAlarm(entry)),
        this.now,
      ),
      queueTail: Promise.resolve(),
    };
    this.rooms.set(roomId, entry);
    return entry;
  }

  private enqueue(entry: ManagedRoomEntry, task: () => void | Promise<void>): Promise<void> {
    const next = entry.queueTail.then(async () => {
      await task();
      this.notifyUsageChanged();
    });
    entry.queueTail = next.catch((err) => {
      void err;
    });
    return next;
  }

  private runRoomAlarm(entry: ManagedRoomEntry): void {
    const uncreatedDeadline = this.store.getUncreatedDeadline(entry.roomId);
    if (uncreatedDeadline !== null && this.now() >= uncreatedDeadline) {
      if (entry.sockets.getSockets("host").length === 0) {
        this.store.clearRoomSnapshot(entry.roomId, this.now());
        entry.sockets.clearAlarm();
      }
      return;
    }
    entry.multi.handleAlarm();
  }

  /** 零机密只读在线查询（契约 §13）：绝不为未创建房间写入 SQLite 或注册内存实例。 */
  queryRoomStatuses(roomIds: string[]): Record<string, { online: boolean }> {
    const out: Record<string, { online: boolean }> = {};
    for (const roomId of roomIds) {
      if (!ROOM_ID_PATTERN.test(roomId)) continue;
      const inMemory = this.rooms.get(roomId);
      if (inMemory) {
        out[roomId] = { online: inMemory.multi.isHostOnline() };
        continue;
      }
      const persisted = this.store.loadRoom(roomId);
      if (
        persisted?.mode === "multi" &&
        persisted.hostGraceUntil !== null &&
        this.now() < persisted.hostGraceUntil
      ) {
        out[roomId] = { online: true };
      } else {
        out[roomId] = { online: false };
      }
    }
    return out;
  }

  /** 在 WebSocket HTTP Upgrade 阶段同步校验 hostToken，避免无效 token 完成 101 升级。 */
  verifyHostUpgrade(roomId: string, request: IncomingMessage): boolean {
    if (!ROOM_ID_PATTERN.test(roomId)) return false;
    const rawHeader = request.headers["x-lcode-host-token"];
    const hostToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!hostToken) {
      // 兼容未携带 x-lcode-host-token 的旧版自建 access-key 桌面客户端（契约 §1.1）。
      return true;
    }
    return this.store.verifyOrBindHostToken(roomId, hostToken, this.now());
  }

  attachUpgradedSocket(
    pathname: "/connect/host" | "/ws/pair" | "/ws",
    roomId: string,
    url: URL,
    request: IncomingMessage,
    ws: WsWebSocket,
  ): Promise<void> {
    const entry = this.getOrCreateEntry(roomId);
    ws.on("message", (rawData: RawData, isBinary: boolean) => {
      if (this.shuttingDown) return;
      void this.enqueue(entry, () => this.handleMessage(entry, ws, rawData, isBinary));
    });
    ws.on("close", () => {
      if (this.shuttingDown) return;
      void this.enqueue(entry, () => {
        if (this.shuttingDown) return;
        const removedTags = entry.sockets.remove(ws);
        if (!removedTags.includes("closing") && removedTags.length > 0) {
          entry.multi.handleSocketDown(removedTags);
        }
      });
    });
    ws.on("error", (wsErr) => {
      // 网络异常随后会触发 close 事件统一收口。
      void wsErr;
    });

    return this.enqueue(entry, () => {
      if (pathname === "/connect/host") {
        const gen = this.store.nextHostGen(roomId, this.now());
        for (const oldHost of entry.sockets.getSockets("host")) {
          entry.sockets.closeQuietly(oldHost, CLOSE_NORMAL, "replaced by new host connection");
        }
        entry.sockets.accept(ws, ["host", `room:${roomId}`, `hostGen:${gen}`]);
        const currentRoom = this.store.loadRoom(roomId);
        if (currentRoom && currentRoom.hostGen !== gen) {
          currentRoom.hostGen = gen;
          this.store.saveRoom(currentRoom, this.now());
        }
        const uncreatedDeadline = this.store.getUncreatedDeadline(roomId);
        if (uncreatedDeadline !== null) {
          entry.sockets.setAlarm(
            uncreatedDeadline,
            () => this.enqueue(entry, () => this.runRoomAlarm(entry)),
            this.now(),
          );
        }
        return;
      }
      if (pathname === "/ws/pair") {
        const uaHeader = request.headers["user-agent"];
        const ua = Array.isArray(uaHeader) ? (uaHeader[0] ?? "") : (uaHeader ?? "");
        entry.multi.handlePairUpgrade(
          ws,
          url.searchParams.get("auth"),
          ua,
          url.searchParams.get("deviceName") ?? undefined,
        );
        return;
      }
      entry.multi.handleDataUpgrade(ws, url.searchParams.get("auth"));
    });
  }

  private handleMessage(
    entry: ManagedRoomEntry,
    ws: WsWebSocket,
    rawData: RawData,
    isBinary: boolean,
  ): void {
    const tags = entry.sockets.getTags(ws);
    if (tags.length === 0 || tags.includes("closing")) return;

    if (isBinary) {
      entry.multi.handleBinaryMessage(ws, normalizeWsBinaryPayload(rawData));
      return;
    }

    const bytes = normalizeWsBinaryPayload(rawData);
    if (bytes.byteLength > MAX_CONTROL_FRAME_BYTES) {
      entry.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "control frame too large");
      return;
    }
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
    let frame: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not object");
      }
      frame = parsed as Record<string, unknown>;
      if (typeof frame.type !== "string" || frame.type.length === 0) {
        throw new Error("missing type");
      }
    } catch (parseErr) {
      void parseErr;
      entry.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "invalid control frame");
      return;
    }

    if (tags.includes("host") && frame.type === "room.create") {
      // 自建网关默认且统一走多设备协商房间（向下兼容未显式传 multiDevice 的 room.create，统一享受多设备与持久恢复语义）。
      entry.multi.handleCreate(ws, { ...frame, multiDevice: true });
      return;
    }

    if (!this.store.loadRoom(entry.roomId)) {
      if (tags.includes("host")) {
        entry.sockets.sendJson(ws, {
          type: "error",
          code: "room_not_created",
          message: "send room.create before other control frames",
        });
      } else {
        entry.sockets.closeQuietly(ws, CLOSE_ROOM_MISSING, "room not found");
      }
      return;
    }

    entry.multi.handleControlFrame(ws, frame);
  }

  async closeAllForShutdown(isReload: boolean): Promise<void> {
    this.shuttingDown = true;
    const closeCode = isReload ? CLOSE_SERVICE_RESTART : CLOSE_NORMAL;
    const reason = isReload ? "relay reloading" : "relay shutting down";
    const pendingQueues: Promise<void>[] = [];
    for (const entry of this.rooms.values()) {
      entry.sockets.clearAlarm();
      pendingQueues.push(entry.queueTail);
      for (const ws of entry.sockets.getAllTrackedSockets()) {
        entry.sockets.closeQuietly(ws, closeCode, reason);
      }
    }
    await Promise.allSettled(pendingQueues);
  }
}
