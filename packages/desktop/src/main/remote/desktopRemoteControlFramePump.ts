/* 帧泵:Worker WS(SocketProtocol 13B 帧)↔ 窗口 Host attachment port(MessagePortProtocol)的唯一翻译点。
 * 契约:cfworker-remote/PROTOCOL.md §6.4 —— 手机→Host 校验 13B 头后剥出 payload postMessage;
 * Host→手机把每条 Uint8Array 编码一次 Regular 帧后连续切片写入 WS;port 流控对象仅用于反压;
 * 非法帧丢弃并计数,连续违规断开。本模块保持纯函数化(不 import electron/ws),便于单元测试。 */
import { PROTOCOL_V4_LIMITS } from "@lcode/shared/lcode-protocol-v4";

/** SocketProtocol 13 字节帧头(type:u8 + id:u32BE + ack:u32BE + length:u32BE)。 */
export const REMOTE_CONTROL_WS_HEADER_SIZE = 13;
/** 单个 Host→设备 RPC payload 的逻辑上限；物理传输仍按 1 MiB 分段。 */
const REMOTE_CONTROL_MAX_LOGICAL_FRAME_BYTES = 8 * 1024 * 1024;
/** 帧泵在 WS 侧只接受 Regular 数据帧;其他帧类型视为协议违规(PROTOCOL.md §6.4)。 */
const REGULAR_FRAME_TYPE = 1;

/** port 内部流控对象(connection-flow-v1);与 packages/rpc MessagePortProtocol 的判定同构。 */
interface RemoteControlFlowControlMessage {
  __lcodeRpcControl: "connection-flow-v1";
  state: "saturated" | "drained";
}

function isFlowControlMessage(value: unknown): value is RemoteControlFlowControlMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.__lcodeRpcControl === "connection-flow-v1" &&
    (record.state === "saturated" || record.state === "drained") &&
    Object.keys(record).length === 2
  );
}

export interface RemoteControlFramePumpWsSide {
  /** Host→手机方向:有序写入 Regular 帧的连续字节段;传输不可用时抛错。 */
  sendBinary(data: Uint8Array): void;
  /** 协议违规或出站失败的断开入口;1013 关闭可恢复的设备桥。 */
  close(code: number, reason: string): void;
}

interface RemoteControlFramePumpPortSide {
  /** 手机→Host 方向:已剥头的 Channel payload。 */
  postMessage(data: Uint8Array): void;
}

export interface RemoteControlFramePump {
  /** WS 侧 BINARY 帧入口(Worker 桥透传的手机帧)。 */
  handleWsBinary(data: Uint8Array): void;
  /** port 侧消息入口(Host attachment 发出的消息,含流控对象)。 */
  handlePortMessage(data: unknown): void;
  /**
   * 反压执行点:port 流控对象到达时由上层暂停/恢复底层 WS 读(§6.4 暂停读 WS);
   * 帧泵自身不缓存业务帧,暂停期间到达的帧由传输层停读保证不丢。
   */
  setSuspended(suspended: boolean): void;
  /** 幂等停泵;detach-service-port 必须在 stop 之后(PROTOCOL.md §6.4 顺序不可倒置)。 */
  stop(): void;
  isStopped(): boolean;
}

export interface RemoteControlFramePumpOptions {
  ws: RemoteControlFramePumpWsSide;
  port: RemoteControlFramePumpPortSide;
  /** 出站字节段与入站 payload 的上限(PROTOCOL.md §2.1:1 MiB),必须为正整数。 */
  maxFrameBytes?: number;
  /** 连续违规断开阈值;契约未固定数值,取与房间失败计数一致的 5。 */
  maxConsecutiveViolations?: number;
  /** 每次违规(丢弃帧)时回调;consecutiveCount 达到阈值后回调 onViolationLimit。 */
  onViolation?(info: { reason: string; consecutiveCount: number }): void;
  onViolationLimit?(): void;
  /** 反压执行点(暂停/恢复底层 WS 读)。缺省时反压降级为 no-op(不缓存、不丢弃)。 */
  setTransportPaused?(paused: boolean): void;
}

function writeUInt32BE(target: Uint8Array, value: number, offset: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

export function createRemoteControlFramePump(
  options: RemoteControlFramePumpOptions,
): RemoteControlFramePump {
  const maxFrameBytes = options.maxFrameBytes ?? PROTOCOL_V4_LIMITS.maxFrameBytes;
  if (!Number.isInteger(maxFrameBytes) || maxFrameBytes <= 0) {
    throw new RangeError("maxFrameBytes must be a positive integer");
  }
  const maxConsecutiveViolations = options.maxConsecutiveViolations ?? 5;
  let consecutiveViolations = 0;
  let violationLimitReported = false;
  let transportPaused = false;
  let suspended = false;
  let stopped = false;

  function stop(): void {
    stopped = true;
    if (transportPaused) {
      transportPaused = false;
      options.setTransportPaused?.(false);
    }
  }

  function failOutbound(reason: string): void {
    // 接收端可能已有残帧，必须先停泵再重建 transport，不能让后续响应补进旧帧。
    stop();
    try {
      options.ws.close(1013, reason);
    } catch {
      // 停泵已生效，socket 生命周期由上层清理。
    }
  }

  function recordViolation(reason: string): void {
    consecutiveViolations += 1;
    options.onViolation?.({ reason, consecutiveCount: consecutiveViolations });
    if (consecutiveViolations >= maxConsecutiveViolations && !violationLimitReported) {
      // 连续违规断开:通知上层先停泵再 detach,同时关闭 WS(§6.4)。
      violationLimitReported = true;
      options.onViolationLimit?.();
      try {
        options.ws.close(4003, "frame-pump protocol violation");
      } catch {
        // close 失败不影响停泵语义;socket 生命周期由上层兜底。
      }
    }
  }

  return {
    handleWsBinary(data: Uint8Array): void {
      if (stopped) return;
      // 停泵/反压/违规断开后到达的迟到帧一律忽略;不缓存业务帧。
      if (suspended) return;
      if (data.byteLength < REMOTE_CONTROL_WS_HEADER_SIZE) {
        recordViolation("frame-shorter-than-header");
        return;
      }
      const frameType = data[0];
      if (frameType !== REGULAR_FRAME_TYPE) {
        recordViolation(`unsupported-frame-type-${frameType}`);
        return;
      }
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const length = view.getUint32(9);
      if (length > maxFrameBytes) {
        recordViolation("frame-exceeds-limit");
        return;
      }
      if (REMOTE_CONTROL_WS_HEADER_SIZE + length !== data.byteLength) {
        // 单条 WS message 必须是一个完整帧,不做跨 message 拼接(§2.1)。
        recordViolation("frame-length-mismatch");
        return;
      }
      consecutiveViolations = 0;
      // 剥头后复制 payload,避免依赖 ws 底层 Buffer 的复用时序。
      const payload = new Uint8Array(length);
      payload.set(
        new Uint8Array(data.buffer, data.byteOffset + REMOTE_CONTROL_WS_HEADER_SIZE, length),
      );
      try {
        options.port.postMessage(payload);
      } catch {
        // postMessage 失败(端口已关闭)按违规处理,让连续失败走断开路径。
        recordViolation("port-post-message-failed");
      }
    },

    handlePortMessage(data: unknown): void {
      if (stopped) return;
      if (isFlowControlMessage(data)) {
        // 流控对象不转发:port saturated → 暂停读 WS;drained → 恢复(§6.4)。
        const paused = data.state === "saturated";
        if (transportPaused !== paused) {
          transportPaused = paused;
          options.setTransportPaused?.(paused);
        }
        return;
      }
      if (suspended) return;
      if (!(data instanceof Uint8Array)) {
        // 未知 port 消息不穿越 WS;只有真实 Uint8Array 才是 RPC binary。
        recordViolation("port-non-binary-message");
        return;
      }
      if (data.byteLength > REMOTE_CONTROL_MAX_LOGICAL_FRAME_BYTES) {
        failOutbound("outbound frame exceeds logical limit");
        return;
      }
      // 中转限制单条消息，SocketProtocol 可跨消息重组；只编码一次头，切片计入头字节。
      const frame = encodeRemoteControlRegularFrame(data);
      try {
        for (let offset = 0; offset < frame.byteLength && !stopped; offset += maxFrameBytes) {
          options.ws.sendBinary(frame.subarray(offset, offset + maxFrameBytes));
        }
      } catch {
        failOutbound("outbound frame send failed");
      }
    },

    setSuspended(next: boolean): void {
      suspended = next;
    },

    stop,

    isStopped(): boolean {
      return stopped;
    },
  };
}

/** 组装一个 SocketProtocol Regular 帧(帧泵与测试共用;与 packages/rpc writeProtocolMessage 同构)。 */
export function encodeRemoteControlRegularFrame(payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(REMOTE_CONTROL_WS_HEADER_SIZE + payload.byteLength);
  frame[0] = REGULAR_FRAME_TYPE;
  writeUInt32BE(frame, 0, 1);
  writeUInt32BE(frame, 0, 5);
  writeUInt32BE(frame, payload.byteLength, 9);
  frame.set(payload, REMOTE_CONTROL_WS_HEADER_SIZE);
  return frame;
}
