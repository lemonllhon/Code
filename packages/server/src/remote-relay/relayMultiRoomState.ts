/* 自建远控网关多设备房间状态读写、升级准入与桥接生命周期核心（与控制帧/超时处理解耦以保持模块精简）。 */
import { randomUUID } from "node:crypto";
import type { WebSocket as WsWebSocket } from "ws";
import {
  constantTimeEqual,
  deriveClientKind,
  deriveDeviceName,
  sanitizeDesktopName,
  sanitizeText,
  sha256Base64url,
  validateDeviceSeed,
  verifyDeviceCredential,
} from "./relayCrypto.js";
import type { RelayRoomSocketSet } from "./relaySocketManager.js";
import type { RelaySqliteStore } from "./relaySqliteStore.js";
import {
  BASE64URL_256_PATTERN,
  CLOSE_AUTH_FAILED,
  CLOSE_DISCONNECTED_BY_DESKTOP,
  CLOSE_PROTOCOL_VIOLATION,
  CLOSE_ROOM_BUSY,
  CLOSE_ROOM_EXPIRED,
  CLOSE_ROOM_INVALIDATED,
  CLOSE_ROOM_MISSING,
  CLOSE_STOPPED_OR_REVOKED,
  CLOSE_TRY_AGAIN_LATER,
  DEFAULT_PAIRING_TTL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_DEVICES_PER_ROOM,
  MAX_PAIRING_FAILURES,
  PAIRING_DECISION_DEADLINE_MS,
  PROTO_VERSION,
  type RelayBridgeRecord,
  type RelayDeviceRecord,
  type RelayMultiRoomRecord,
  type RelayPendingPairing,
} from "./relayTypes.js";

export function sanitizeRelayTtl(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1000
    ? value
    : DEFAULT_PAIRING_TTL_MS;
}

export class RelayMultiRoomState {
  constructor(
    readonly roomId: string,
    readonly store: RelaySqliteStore,
    readonly sockets: RelayRoomSocketSet,
    private readonly scheduleAlarm: () => void,
    readonly now: () => number,
  ) {}

  loadRoom(): RelayMultiRoomRecord | null {
    const record = this.store.loadRoom(this.roomId);
    return record?.mode === "multi" ? record : null;
  }

  hostSocket(room: RelayMultiRoomRecord): WsWebSocket | undefined {
    return this.sockets.getSockets(`hostGen:${room.hostGen}`)[0];
  }

  dataSocket(bridge: RelayBridgeRecord): WsWebSocket | undefined {
    return this.sockets
      .getSockets(`device:${bridge.deviceId}`)
      .find((ws) => this.sockets.getTagValue(ws, "dataGen:") === String(bridge.dataGen));
  }

  saveAndArm(room: RelayMultiRoomRecord): void {
    const currentNow = this.now();
    this.store.saveRoom(room, currentNow);
    const deadlines: number[] = [
      ...(room.hostGraceUntil !== null ? [room.hostGraceUntil] : []),
      ...(room.hostLastSeen !== null ? [room.hostLastSeen + HEARTBEAT_TIMEOUT_MS] : []),
      ...room.pendingRequests.map((item) => item.deadlineAt),
      ...room.bridges.flatMap((bridge) => [
        ...(bridge.graceUntil !== null ? [bridge.graceUntil] : []),
        ...(bridge.lastSeen !== null ? [bridge.lastSeen + HEARTBEAT_TIMEOUT_MS] : []),
      ]),
    ];
    if (deadlines.length > 0) {
      this.sockets.setAlarm(Math.min(...deadlines), this.scheduleAlarm, currentNow);
    } else {
      this.sockets.clearAlarm();
    }
  }

  stopAll(code: number, reason: string, keepHost?: WsWebSocket): void {
    this.store.clearRoomSnapshot(this.roomId, this.now());
    this.sockets.clearAlarm();
    this.sockets.clearAllPreBridgeBuffers();
    for (const ws of this.sockets.getAllTrackedSockets()) {
      if (ws !== keepHost) {
        this.sockets.closeQuietly(ws, code, reason);
      }
    }
  }

  recordFailedAuth(room: RelayMultiRoomRecord): void {
    room.failCount += 1;
    if (room.failCount >= MAX_PAIRING_FAILURES) {
      this.sockets.sendJson(this.hostSocket(room), {
        type: "room.invalidated",
        roomId: room.roomId,
        failCount: room.failCount,
        reason: "authentication failures",
      });
      this.stopAll(CLOSE_ROOM_INVALIDATED, "room invalidated");
    } else {
      this.saveAndArm(room);
    }
  }

  sendReady(ws: WsWebSocket, room: RelayMultiRoomRecord): void {
    this.sockets.sendJson(ws, {
      type: "room.ready",
      proto: PROTO_VERSION,
      roomId: room.roomId,
      expiresAt: room.expiresAt,
      multiDevice: true,
      ...(room.persistentRoom ? { persistentRoom: true } : {}),
    });
  }

  sendRequested(room: RelayMultiRoomRecord, pending: RelayPendingPairing): void {
    this.sockets.sendJson(this.hostSocket(room), {
      type: "pairing.requested",
      proto: PROTO_VERSION,
      roomId: room.roomId,
      requestId: pending.requestId,
      deviceName: pending.deviceName,
      ua: pending.ua,
      ...(pending.clientKind ? { clientKind: pending.clientKind } : {}),
    });
  }

  sendCancelled(room: RelayMultiRoomRecord, pending: RelayPendingPairing): void {
    this.sockets.sendJson(this.hostSocket(room), {
      type: "pairing.cancelled",
      roomId: room.roomId,
      requestId: pending.requestId,
    });
  }

  notifyHostBridgeOpen(
    room: RelayMultiRoomRecord,
    bridge: RelayBridgeRecord,
    resumed: boolean,
  ): void {
    const device = room.devices.find((item) => item.deviceId === bridge.deviceId);
    this.sockets.sendJson(this.hostSocket(room), {
      type: "bridge.open",
      proto: PROTO_VERSION,
      deviceId: bridge.deviceId,
      resumed,
      connected: Boolean(this.dataSocket(bridge)),
      deviceName: device?.deviceName ?? "",
      ...(device?.clientKind ? { clientKind: device.clientKind } : {}),
    });
  }

  detachBridge(room: RelayMultiRoomRecord, deviceId: string, code: number): void {
    const bridge = room.bridges.find((item) => item.deviceId === deviceId);
    if (!bridge) return;
    const reason =
      code === CLOSE_STOPPED_OR_REVOKED
        ? "device revoked"
        : code === CLOSE_DISCONNECTED_BY_DESKTOP
          ? "disconnected by desktop"
          : "bridge closed";
    this.sockets.closeQuietly(this.dataSocket(bridge), code, reason);
    room.bridges = room.bridges.filter((item) => item !== bridge);
    this.sockets.deletePreBridgeBuffer(deviceId);
    this.sockets.sendJson(this.hostSocket(room), { type: "bridge.detached", deviceId });
  }

  isHostOnline(): boolean {
    const currentNow = this.now();
    const room = this.loadRoom();
    if (!room || room.roomId !== this.roomId) return false;
    if (room.hostGraceUntil !== null) {
      return currentNow < room.hostGraceUntil;
    }
    const hostWs = this.hostSocket(room);
    if (!hostWs) return false;
    if (room.hostLastSeen !== null && currentNow >= room.hostLastSeen + HEARTBEAT_TIMEOUT_MS) {
      return false;
    }
    return true;
  }

  handleCreate(ws: WsWebSocket, frame: Record<string, unknown>): void {
    if (ws.readyState !== 1) return;
    if (
      frame.proto !== PROTO_VERSION ||
      typeof frame.capHash !== "string" ||
      !BASE64URL_256_PATTERN.test(frame.capHash) ||
      frame.roomId !== this.roomId
    ) {
      this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "invalid room.create");
      return;
    }
    const gen = Number(this.sockets.getTagValue(ws, "hostGen:"));
    if (gen !== this.store.getHostGen(this.roomId)) return;

    const currentNow = this.now();
    const existingRecord = this.store.loadRoom(this.roomId);
    if (existingRecord && existingRecord.mode !== "multi") {
      this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "room mode mismatch");
      return;
    }
    let room = existingRecord?.mode === "multi" ? existingRecord : null;
    if (
      room?.hostGraceUntil !== null &&
      room?.hostGraceUntil !== undefined &&
      currentNow >= room.hostGraceUntil
    ) {
      const persistent =
        room.persistentRoom === true && this.store.isPersistentHostAuth(this.roomId);
      this.stopAll(CLOSE_ROOM_MISSING, "room closed", persistent ? ws : undefined);
      if (!persistent) return;
      room = null;
    }
    if (!room) {
      room = {
        mode: "multi",
        multiDevice: true,
        ...(frame.persistentRoom === true ? { persistentRoom: true as const } : {}),
        roomId: this.roomId,
        capHash: frame.capHash,
        expiresAt: currentNow + sanitizeRelayTtl(frame.ttlMs),
        devices: [],
        pendingRequests: [],
        bridges: [],
        hostGen: gen,
        hostLastSeen: currentNow,
        hostGraceUntil: null,
        failCount: 0,
      };
    } else if (room.capHash !== frame.capHash) {
      room.capHash = frame.capHash;
      room.expiresAt = currentNow + sanitizeRelayTtl(frame.ttlMs);
    }

    const pinned = new Set(room.bridges.map((item) => item.deviceId));
    const seeds = Array.isArray(frame.devices)
      ? frame.devices
          .slice(0, MAX_DEVICES_PER_ROOM)
          .map((entry) => validateDeviceSeed(entry, currentNow))
          .filter((entry): entry is RelayDeviceRecord => entry !== null)
      : [];
    const merged = new Map(
      room.devices.filter((item) => pinned.has(item.deviceId)).map((item) => [item.deviceId, item]),
    );
    for (const seed of seeds) {
      const active = merged.get(seed.deviceId);
      if (active) {
        active.deviceName = seed.deviceName;
        if (seed.clientKind) active.clientKind = seed.clientKind;
        continue;
      }
      if (merged.size < MAX_DEVICES_PER_ROOM) merged.set(seed.deviceId, seed);
    }
    room.devices = [...merged.values()];
    room.desktopName = sanitizeDesktopName(frame.desktopName);
    room.hostGen = gen;
    room.hostLastSeen = currentNow;
    room.hostGraceUntil = null;
    this.saveAndArm(room);
    this.sendReady(ws, room);
    for (const pending of room.pendingRequests) {
      if (pending.deadlineAt > currentNow) this.sendRequested(room, pending);
    }
    for (const bridge of room.bridges) {
      this.notifyHostBridgeOpen(room, bridge, true);
    }
  }

  handlePairUpgrade(
    ws: WsWebSocket,
    token: string | null,
    userAgent: string,
    requestedDeviceName?: string,
  ): void {
    const room = this.loadRoom();
    const reject = (code: number, reason: string) => {
      this.sockets.accept(ws, ["closing"]);
      this.sockets.closeQuietly(ws, code, reason);
    };
    const currentNow = this.now();
    if (!room) {
      reject(CLOSE_ROOM_MISSING, "room not found");
      return;
    }
    if (currentNow >= room.expiresAt) {
      reject(CLOSE_ROOM_EXPIRED, "pairing expired");
      return;
    }
    if (!token || !constantTimeEqual(sha256Base64url(token), room.capHash)) {
      reject(CLOSE_AUTH_FAILED, "pairing unavailable");
      this.recordFailedAuth(room);
      return;
    }
    if (room.pendingRequests.length >= MAX_DEVICES_PER_ROOM) {
      reject(CLOSE_ROOM_BUSY, "too many pending requests");
      return;
    }
    const ua = sanitizeText(userAgent, 256);
    const customName = sanitizeDesktopName(requestedDeviceName);
    const pending: RelayPendingPairing = {
      requestId: randomUUID(),
      deviceName: customName ?? deriveDeviceName(ua),
      ua,
      clientKind: deriveClientKind(ua),
      deadlineAt: currentNow + PAIRING_DECISION_DEADLINE_MS,
    };
    this.sockets.accept(ws, ["pair", `request:${pending.requestId}`]);
    room.pendingRequests.push(pending);
    this.saveAndArm(room);
    this.sendRequested(room, pending);
  }

  handleDataUpgrade(ws: WsWebSocket, token: string | null): void {
    const room = this.loadRoom();
    const reject = (code: number, reason: string) => {
      this.sockets.accept(ws, ["closing"]);
      this.sockets.closeQuietly(ws, code, reason);
    };
    const currentNow = this.now();
    if (!room) {
      reject(CLOSE_ROOM_MISSING, "room not found");
      return;
    }
    if (room.hostGraceUntil !== null) {
      if (currentNow >= room.hostGraceUntil) {
        this.stopAll(CLOSE_ROOM_MISSING, "room closed");
      }
      reject(CLOSE_TRY_AGAIN_LATER, "host reconnecting");
      return;
    }
    const verified = verifyDeviceCredential(room.devices, token, currentNow);
    if (!verified.ok) {
      reject(CLOSE_AUTH_FAILED, "invalid device credential");
      this.recordFailedAuth(room);
      return;
    }
    const deviceId = verified.device.deviceId;
    let bridge = room.bridges.find((item) => item.deviceId === deviceId);
    if (
      bridge?.graceUntil !== null &&
      bridge?.graceUntil !== undefined &&
      currentNow >= bridge.graceUntil
    ) {
      this.detachBridge(room, deviceId, CLOSE_PROTOCOL_VIOLATION);
      bridge = undefined;
    }
    const replacedSocket = bridge ? this.dataSocket(bridge) : undefined;
    if (replacedSocket) {
      this.sockets.closeQuietly(replacedSocket, CLOSE_ROOM_BUSY, "replaced by newer connection");
    }
    const resumed = Boolean(bridge);
    if (!bridge) {
      bridge = { deviceId, dataGen: 0, lastSeen: null, graceUntil: null };
      room.bridges.push(bridge);
    }
    bridge.dataGen = this.store.nextDataGen(this.roomId, currentNow);
    bridge.lastSeen = currentNow;
    bridge.graceUntil = null;
    this.sockets.accept(ws, ["data", `device:${deviceId}`, `dataGen:${bridge.dataGen}`]);
    this.saveAndArm(room);
    this.sockets.sendJson(ws, {
      type: "bridge.open",
      proto: PROTO_VERSION,
      deviceId,
      resumed,
      desktopName: room.desktopName,
      deviceName: verified.device.deviceName,
    });
    for (const buffered of this.sockets.drainPreBridgeFrames(deviceId)) {
      this.sockets.sendBinary(ws, buffered);
    }
    this.notifyHostBridgeOpen(room, bridge, resumed);
  }
}
