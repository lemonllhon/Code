/* 自建远控网关多设备房间消息路由、裁决、断连宽限与心跳超时处理器。 */
import { randomUUID } from "node:crypto";
import { decodeRemoteControlBridgeFrame, encodeRemoteControlBridgeFrame } from "@lcode/shared";
import type { WebSocket as WsWebSocket } from "ws";
import { generateToken, sanitizeText, sha256Base64url } from "./relayCrypto.js";
import { RelayMultiRoomState, sanitizeRelayTtl } from "./relayMultiRoomState.js";
import type { RelayRoomSocketSet } from "./relaySocketManager.js";
import type { RelaySqliteStore } from "./relaySqliteStore.js";
import {
  BASE64URL_256_PATTERN,
  CLOSE_AUTH_FAILED,
  CLOSE_DISCONNECTED_BY_DESKTOP,
  CLOSE_HEARTBEAT_TIMEOUT,
  CLOSE_NORMAL,
  CLOSE_PROTOCOL_VIOLATION,
  CLOSE_ROOM_BUSY,
  CLOSE_ROOM_MISSING,
  CLOSE_STOPPED_OR_REVOKED,
  CLOSE_TRY_AGAIN_LATER,
  DATA_GRACE_MS,
  HEARTBEAT_TIMEOUT_MS,
  HOST_GRACE_MS,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_DEVICES_PER_ROOM,
  PING_PERSIST_MIN_INTERVAL_MS,
  PROTO_VERSION,
  type RelayBridgeRecord,
  type RelayDeviceRecord,
  type RelayMultiRoomRecord,
} from "./relayTypes.js";

export class RelayMultiDeviceRoomHandler {
  private readonly state: RelayMultiRoomState;

  constructor(
    roomId: string,
    store: RelaySqliteStore,
    private readonly sockets: RelayRoomSocketSet,
    scheduleAlarm: () => void,
    private readonly now: () => number,
  ) {
    this.state = new RelayMultiRoomState(roomId, store, sockets, scheduleAlarm, now);
  }

  isHostOnline(): boolean {
    return this.state.isHostOnline();
  }

  handleCreate(ws: WsWebSocket, frame: Record<string, unknown>): void {
    this.state.handleCreate(ws, frame);
  }

  handlePairUpgrade(
    ws: WsWebSocket,
    token: string | null,
    userAgent: string,
    requestedDeviceName?: string,
  ): void {
    this.state.handlePairUpgrade(ws, token, userAgent, requestedDeviceName);
  }

  handleDataUpgrade(ws: WsWebSocket, token: string | null): void {
    this.state.handleDataUpgrade(ws, token);
  }

  handleBinaryMessage(ws: WsWebSocket, bytes: Uint8Array): void {
    const room = this.state.loadRoom();
    if (!room) return;
    const tags = this.sockets.getTags(ws);
    if (tags.includes("host")) {
      if (this.sockets.getTagValue(ws, "hostGen:") !== String(room.hostGen)) return;
      let decoded: ReturnType<typeof decodeRemoteControlBridgeFrame>;
      try {
        decoded = decodeRemoteControlBridgeFrame(bytes);
      } catch (decodeErr) {
        void decodeErr;
        this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "invalid bridge envelope");
        return;
      }
      const target = room.bridges.find((item) => item.deviceId === decoded.deviceId);
      if (!target) return;
      const clientSocket = this.state.dataSocket(target);
      if (clientSocket) {
        this.sockets.sendBinary(clientSocket, decoded.payload);
      } else if (target.dataGen === 0) {
        this.sockets.bufferPreBridgeFrame(target.deviceId, decoded.payload);
      }
      return;
    }
    if (tags.includes("data")) {
      const bridge = room.bridges.find(
        (item) =>
          item.deviceId === this.sockets.getTagValue(ws, "device:") &&
          String(item.dataGen) === this.sockets.getTagValue(ws, "dataGen:"),
      );
      if (!bridge) return;
      if (bytes.byteLength > MAX_BRIDGE_FRAME_BYTES) {
        this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "bridge frame too large");
        return;
      }
      this.sockets.sendBinary(
        this.state.hostSocket(room),
        encodeRemoteControlBridgeFrame(bridge.deviceId, bytes),
      );
      return;
    }
    this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "binary on pairing socket");
  }

  handleControlFrame(ws: WsWebSocket, frame: Record<string, unknown>): void {
    const room = this.state.loadRoom();
    if (!room) return;
    const tags = this.sockets.getTags(ws);
    const isHost = tags.includes("host");
    const bridge = tags.includes("data")
      ? room.bridges.find(
          (item) =>
            item.deviceId === this.sockets.getTagValue(ws, "device:") &&
            String(item.dataGen) === this.sockets.getTagValue(ws, "dataGen:"),
        )
      : undefined;
    if (isHost && this.sockets.getTagValue(ws, "hostGen:") !== String(room.hostGen)) return;
    if (tags.includes("data") && !bridge) return;

    const currentNow = this.now();
    if (frame.type === "ping" && (isHost || bridge)) {
      let shouldPersist = false;
      if (isHost) {
        if (
          room.hostLastSeen === null ||
          currentNow - room.hostLastSeen >= PING_PERSIST_MIN_INTERVAL_MS
        ) {
          room.hostLastSeen = currentNow;
          shouldPersist = true;
        }
      } else if (bridge) {
        if (
          bridge.lastSeen === null ||
          currentNow - bridge.lastSeen >= PING_PERSIST_MIN_INTERVAL_MS
        ) {
          bridge.lastSeen = currentNow;
          shouldPersist = true;
        }
      }
      if (shouldPersist) this.state.saveAndArm(room);
      this.sockets.sendJson(ws, { type: "pong" });
      return;
    }
    if (!isHost) {
      this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "unexpected client control frame");
      return;
    }
    if (frame.type === "room.stop") {
      this.state.stopAll(CLOSE_STOPPED_OR_REVOKED, "room stopped");
      return;
    }
    if (frame.type === "pairing.refresh") {
      if (typeof frame.capHash !== "string" || !BASE64URL_256_PATTERN.test(frame.capHash)) {
        this.sockets.closeQuietly(ws, CLOSE_PROTOCOL_VIOLATION, "invalid capability hash");
        return;
      }
      if (frame.capHash !== room.capHash) {
        room.capHash = frame.capHash;
        room.expiresAt = currentNow + sanitizeRelayTtl(frame.ttlMs);
      }
      this.state.saveAndArm(room);
      this.state.sendReady(ws, room);
      return;
    }
    if (frame.type === "device.rename") {
      if (typeof frame.deviceId !== "string" || typeof frame.deviceName !== "string") return;
      const renamed = sanitizeText(frame.deviceName, 64);
      if (!renamed) return;
      const target = room.devices.find((item) => item.deviceId === frame.deviceId);
      if (!target) return;
      target.deviceName = renamed;
      this.state.saveAndArm(room);
      return;
    }
    if (frame.type === "device.revoke" || frame.type === "bridge.close") {
      if (typeof frame.deviceId !== "string") return;
      if (frame.type === "device.revoke") {
        room.devices = room.devices.filter((item) => item.deviceId !== frame.deviceId);
      }
      this.state.detachBridge(
        room,
        frame.deviceId,
        frame.type === "device.revoke"
          ? CLOSE_STOPPED_OR_REVOKED
          : frame.code === CLOSE_TRY_AGAIN_LATER
            ? CLOSE_TRY_AGAIN_LATER
            : frame.code === CLOSE_DISCONNECTED_BY_DESKTOP
              ? CLOSE_DISCONNECTED_BY_DESKTOP
              : CLOSE_PROTOCOL_VIOLATION,
      );
      this.state.saveAndArm(room);
      return;
    }
    if (frame.type === "pairing.accept" || frame.type === "pairing.reject") {
      this.handlePairingDecision(ws, room, frame, currentNow);
      return;
    }
    this.sockets.sendJson(ws, {
      type: "error",
      code: "unknown_control_frame",
      message: "unsupported control frame",
    });
  }

  private handlePairingDecision(
    ws: WsWebSocket,
    room: RelayMultiRoomRecord,
    frame: Record<string, unknown>,
    currentNow: number,
  ): void {
    const pending = room.pendingRequests.find((item) => item.requestId === frame.requestId);
    if (!pending) return;
    room.pendingRequests = room.pendingRequests.filter((item) => item !== pending);
    const pairWs = this.sockets.getSockets(`request:${pending.requestId}`)[0];
    if (frame.type === "pairing.reject" || !pairWs || pending.deadlineAt <= currentNow) {
      this.state.sendCancelled(room, pending);
      this.sockets.sendJson(pairWs, {
        type: "pairing.rejected",
        requestId: pending.requestId,
        reason: "rejected by desktop",
      });
      this.sockets.closeQuietly(pairWs, CLOSE_AUTH_FAILED, "pairing rejected");
      this.state.saveAndArm(room);
      return;
    }
    if (room.devices.length >= MAX_DEVICES_PER_ROOM) {
      const activeIds = new Set(room.bridges.map((item) => item.deviceId));
      const candidate = [...room.devices]
        .filter((item) => !activeIds.has(item.deviceId))
        .sort((a, b) => a.grantedAt - b.grantedAt)[0];
      if (!candidate) {
        this.sockets.closeQuietly(pairWs, CLOSE_ROOM_BUSY, "device limit");
        this.state.sendCancelled(room, pending);
        this.state.saveAndArm(room);
        return;
      }
      room.devices = room.devices.filter((item) => item !== candidate);
    }
    const credential = generateToken();
    const customName =
      typeof frame.deviceName === "string" ? sanitizeText(frame.deviceName, 64) : "";
    const device: RelayDeviceRecord = {
      deviceId: randomUUID(),
      deviceName: customName || pending.deviceName,
      credHash: sha256Base64url(credential),
      grantedAt: currentNow,
      lastSeenAt: currentNow,
      ...(pending.clientKind ? { clientKind: pending.clientKind } : {}),
    };
    room.devices.push(device);
    const bridge: RelayBridgeRecord = {
      deviceId: device.deviceId,
      dataGen: 0,
      lastSeen: null,
      graceUntil: currentNow + DATA_GRACE_MS,
    };
    room.bridges.push(bridge);
    this.state.saveAndArm(room);
    this.sockets.sendJson(pairWs, {
      type: "pairing.accepted",
      proto: PROTO_VERSION,
      requestId: pending.requestId,
      deviceId: device.deviceId,
      deviceCredential: credential,
    });
    this.sockets.closeQuietly(pairWs, CLOSE_NORMAL, "pairing accepted");
    this.sockets.sendJson(ws, {
      type: "pairing.accepted",
      requestId: pending.requestId,
      roomId: room.roomId,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      ...(device.clientKind ? { clientKind: device.clientKind } : {}),
      credHash: device.credHash,
      grantedAt: currentNow,
    });
    this.state.notifyHostBridgeOpen(room, bridge, false);
  }

  handleSocketDown(tags: string[]): void {
    const room = this.state.loadRoom();
    if (!room) return;
    const currentNow = this.now();
    const getTag = (prefix: string) =>
      tags.find((item) => item.startsWith(prefix))?.slice(prefix.length);

    if (tags.includes("host") && getTag("hostGen:") === String(room.hostGen)) {
      room.hostLastSeen = null;
      room.hostGraceUntil ??= currentNow + HOST_GRACE_MS;
      this.sockets.clearAllPreBridgeBuffers();
      for (const bridge of room.bridges) {
        this.sockets.closeQuietly(
          this.state.dataSocket(bridge),
          CLOSE_TRY_AGAIN_LATER,
          "host reconnecting",
        );
        bridge.lastSeen = null;
        bridge.graceUntil ??= currentNow + DATA_GRACE_MS;
      }
    } else if (tags.includes("data")) {
      const bridge = room.bridges.find(
        (item) =>
          item.deviceId === getTag("device:") && String(item.dataGen) === getTag("dataGen:"),
      );
      if (!bridge || bridge.graceUntil !== null) return;
      bridge.lastSeen = null;
      bridge.graceUntil = currentNow + DATA_GRACE_MS;
      this.sockets.deletePreBridgeBuffer(bridge.deviceId);
      this.sockets.sendJson(this.state.hostSocket(room), {
        type: "peer.disconnected",
        side: "client",
        deviceId: bridge.deviceId,
      });
    } else if (tags.includes("pair")) {
      const requestId = getTag("request:");
      const pending = room.pendingRequests.find((item) => item.requestId === requestId);
      if (pending) this.state.sendCancelled(room, pending);
      room.pendingRequests = room.pendingRequests.filter((item) => item.requestId !== requestId);
    }
    this.state.saveAndArm(room);
  }

  handleAlarm(): void {
    const room = this.state.loadRoom();
    if (!room) return;
    const currentNow = this.now();
    if (room.hostGraceUntil !== null && currentNow >= room.hostGraceUntil) {
      this.state.stopAll(CLOSE_ROOM_MISSING, "room closed");
      return;
    }
    if (room.hostLastSeen !== null && currentNow >= room.hostLastSeen + HEARTBEAT_TIMEOUT_MS) {
      this.sockets.closeQuietly(
        this.state.hostSocket(room),
        CLOSE_HEARTBEAT_TIMEOUT,
        "heartbeat timeout",
      );
      room.hostLastSeen = null;
      room.hostGraceUntil = currentNow + HOST_GRACE_MS;
      for (const bridge of room.bridges) {
        this.sockets.closeQuietly(
          this.state.dataSocket(bridge),
          CLOSE_TRY_AGAIN_LATER,
          "host reconnecting",
        );
        bridge.lastSeen = null;
        bridge.graceUntil ??= currentNow + DATA_GRACE_MS;
      }
    }
    for (const pending of room.pendingRequests.filter((item) => item.deadlineAt <= currentNow)) {
      this.sockets.closeQuietly(
        this.sockets.getSockets(`request:${pending.requestId}`)[0],
        CLOSE_AUTH_FAILED,
        "pairing timeout",
      );
      this.state.sendCancelled(room, pending);
    }
    room.pendingRequests = room.pendingRequests.filter((item) => item.deadlineAt > currentNow);
    for (const bridge of room.bridges.slice()) {
      if (bridge.graceUntil !== null && bridge.graceUntil <= currentNow) {
        this.state.detachBridge(room, bridge.deviceId, CLOSE_PROTOCOL_VIOLATION);
      } else if (bridge.lastSeen !== null && currentNow >= bridge.lastSeen + HEARTBEAT_TIMEOUT_MS) {
        this.sockets.closeQuietly(
          this.state.dataSocket(bridge),
          CLOSE_HEARTBEAT_TIMEOUT,
          "heartbeat timeout",
        );
        bridge.lastSeen = null;
        bridge.graceUntil = currentNow + DATA_GRACE_MS;
        this.sockets.deletePreBridgeBuffer(bridge.deviceId);
        this.sockets.sendJson(this.state.hostSocket(room), {
          type: "peer.disconnected",
          side: "client",
          deviceId: bridge.deviceId,
        });
      }
    }
    this.state.saveAndArm(room);
  }
}
