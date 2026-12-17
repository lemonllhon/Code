/* 自建远控网关单房间内存套接字标签、二进制帧缓冲与定时闹钟调度器。 */
import type { RawData, WebSocket as WsWebSocket } from "ws";
import { MAX_BUFFERED_BYTES_TO_PHONE, MAX_BUFFERED_FRAMES_TO_PHONE } from "./relayTypes.js";

const WS_OPEN = 1;

export function normalizeWsBinaryPayload(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data);
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  }
  return new Uint8Array(data);
}

export class RelayRoomSocketSet {
  private readonly sockets = new Map<WsWebSocket, string[]>();
  private readonly preBridgeBuffers = new Map<string, { frames: Uint8Array[]; bytes: number }>();
  private alarmTimer: NodeJS.Timeout | null = null;
  private alarmDeadlineAt: number | null = null;

  accept(ws: WsWebSocket, tags: string[]): void {
    this.sockets.set(ws, tags);
  }

  remove(ws: WsWebSocket): string[] {
    const tags = this.sockets.get(ws) ?? [];
    this.sockets.delete(ws);
    return tags;
  }

  getTags(ws: WsWebSocket): string[] {
    return this.sockets.get(ws) ?? [];
  }

  getTagValue(ws: WsWebSocket, prefix: string): string | undefined {
    return this.getTags(ws)
      .find((item) => item.startsWith(prefix))
      ?.slice(prefix.length);
  }

  getSockets(tag?: string): WsWebSocket[] {
    const result: WsWebSocket[] = [];
    for (const [ws, tags] of this.sockets) {
      if (ws.readyState === WS_OPEN && (!tag || tags.includes(tag))) {
        result.push(ws);
      }
    }
    return result;
  }

  getAllTrackedSockets(): WsWebSocket[] {
    return [...this.sockets.keys()];
  }

  countActiveClientSockets(): number {
    let count = 0;
    for (const [ws, tags] of this.sockets) {
      if (ws.readyState === WS_OPEN && (tags.includes("data") || tags.includes("pair"))) {
        count += 1;
      }
    }
    return count;
  }

  sendJson(ws: WsWebSocket | undefined, payload: Record<string, unknown>): void {
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (sendErr) {
      // 对端瞬时断连由 close 事件和代数宽限收口。
      void sendErr;
    }
  }

  sendBinary(ws: WsWebSocket | undefined, bytes: Uint8Array): void {
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(bytes, { binary: true });
    } catch (sendErr) {
      // 对端瞬时断连由 close 事件和代数宽限收口。
      void sendErr;
    }
  }

  closeQuietly(ws: WsWebSocket | undefined, code: number, reason: string): void {
    if (!ws) return;
    try {
      const normalizedCode =
        code === 1000 || code === 1012 || code === 1013 || (code >= 3000 && code <= 4999)
          ? code
          : 1000;
      ws.close(normalizedCode, reason);
    } catch (closeErr) {
      // 套接字已关闭时重复 close 可安全忽略。
      void closeErr;
    }
  }

  bufferPreBridgeFrame(deviceId: string, payload: Uint8Array): void {
    const bucket = this.preBridgeBuffers.get(deviceId) ?? { frames: [], bytes: 0 };
    if (
      bucket.frames.length < MAX_BUFFERED_FRAMES_TO_PHONE &&
      bucket.bytes + payload.byteLength <= MAX_BUFFERED_BYTES_TO_PHONE
    ) {
      const copy = new Uint8Array(payload.byteLength);
      copy.set(payload);
      bucket.frames.push(copy);
      bucket.bytes += copy.byteLength;
      this.preBridgeBuffers.set(deviceId, bucket);
    }
  }

  drainPreBridgeFrames(deviceId: string): Uint8Array[] {
    const bucket = this.preBridgeBuffers.get(deviceId);
    this.preBridgeBuffers.delete(deviceId);
    return bucket?.frames ?? [];
  }

  deletePreBridgeBuffer(deviceId: string): void {
    this.preBridgeBuffers.delete(deviceId);
  }

  clearAllPreBridgeBuffers(): void {
    this.preBridgeBuffers.clear();
  }

  setAlarm(deadlineAt: number, onFire: () => void, now = Date.now()): void {
    if (
      this.alarmTimer !== null &&
      this.alarmDeadlineAt !== null &&
      Math.abs(this.alarmDeadlineAt - deadlineAt) < 20
    ) {
      return;
    }
    this.clearAlarm();
    this.alarmDeadlineAt = deadlineAt;
    const delayMs = Math.max(10, deadlineAt - now);
    this.alarmTimer = setTimeout(() => {
      this.alarmTimer = null;
      this.alarmDeadlineAt = null;
      onFire();
    }, delayMs);
    this.alarmTimer.unref?.();
  }

  clearAlarm(): void {
    if (this.alarmTimer !== null) {
      clearTimeout(this.alarmTimer);
      this.alarmTimer = null;
      this.alarmDeadlineAt = null;
    }
  }
}
