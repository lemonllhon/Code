import WebSocket from "ws";

/** 测试注入用最小 socket 面;生产实现见 createWsTunnelSocket。 */
export interface RemoteControlTunnelSocket {
  sendText(data: string): void;
  sendBinary(data: Uint8Array): void;
  close(code: number, reason: string): void;
  onOpen(listener: () => void): void;
  onText(listener: (data: string) => void): void;
  onBinary(listener: (data: Uint8Array) => void): void;
  onClose(listener: (code: number, reason: string) => void): void;
  onError(listener: (error: Error) => void): void;
  /** 升级被 HTTP 状态码拒绝(接入 Key 错误 → 401)。 */
  onUpgradeRejected(listener: (statusCode: number) => void): void;
  /** 反压执行点(帧泵 port 流控暂停/恢复底层 WS 读)。 */
  setReadPaused?(paused: boolean): void;
}

export function createWsTunnelSocket(
  url: string,
  headers: Record<string, string>,
): RemoteControlTunnelSocket {
  const socket = new WebSocket(url, { headers });
  const openListeners: Array<() => void> = [];
  const textListeners: Array<(data: string) => void> = [];
  const binaryListeners: Array<(data: Uint8Array) => void> = [];
  const closeListeners: Array<(code: number, reason: string) => void> = [];
  const errorListeners: Array<(error: Error) => void> = [];
  const upgradeRejectedListeners: Array<(statusCode: number) => void> = [];
  socket.on("open", () => openListeners.forEach((listener) => listener()));
  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      const payload = new Uint8Array(data as Buffer);
      binaryListeners.forEach((listener) => listener(payload));
      return;
    }
    textListeners.forEach((listener) => listener((data as Buffer).toString("utf8")));
  });
  socket.on("close", (code, reason) =>
    closeListeners.forEach((listener) => listener(code, reason.toString("utf8"))),
  );
  socket.on("error", (error) =>
    errorListeners.forEach((listener) =>
      listener(error instanceof Error ? error : new Error(String(error))),
    ),
  );
  socket.on("unexpected-response", (_req, res) => {
    upgradeRejectedListeners.forEach((listener) => listener(res.statusCode ?? 0));
    res.destroy();
  });
  return {
    sendText: (data) => socket.send(data),
    sendBinary: (data) => {
      // ws 在 CLOSING/CLOSED 时可能静默丢弃；让帧泵立即停泵，避免残帧污染后续 RPC。
      if (socket.readyState !== WebSocket.OPEN) throw new Error("remote control socket not open");
      socket.send(data, { binary: true });
    },
    close: (code, reason) => socket.close(code, reason),
    onOpen: (listener) => openListeners.push(listener),
    onText: (listener) => textListeners.push(listener),
    onBinary: (listener) => binaryListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
    onError: (listener) => errorListeners.push(listener),
    onUpgradeRejected: (listener) => upgradeRejectedListeners.push(listener),
    setReadPaused: (paused) => {
      // ws 没有公开 pause API;反压直接作用于底层 TCP socket,避免帧泵缓存业务帧。
      const tcp = (socket as unknown as { _socket?: import("node:net").Socket })._socket;
      if (!tcp) return;
      if (paused) tcp.pause();
      else tcp.resume();
    },
  };
}
