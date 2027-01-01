import { VoiceError, type VoiceOpenOptions, type VoiceRecognizer } from "./ports.js";

const LAN_CONNECT_MS = 3000;
const WSS_CONNECT_MS = 8000;
const FINAL_MS = 8000;

export async function openFunAsr(url: string, options: VoiceOpenOptions): Promise<VoiceRecognizer> {
  const { signal, onInterim, onFailure } = options;
  signal.throwIfAborted();
  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    // 部分实现的构造异常会包含完整握手地址，不能将令牌带到错误信息中。
    throw new VoiceError("network_error");
  }
  const ready = Promise.withResolvers<void>();
  let done: ReturnType<typeof Promise.withResolvers<string>> | undefined;
  let joined = "",
    partial = "";
  let opened = false;
  let stopped = false;
  // 公网 WSS 的 TLS 握手耗时可能接近局域网建连上限，独立设置预算。
  const connectMs = url.startsWith("wss:") ? WSS_CONNECT_MS : LAN_CONNECT_MS;
  let timer = setTimeout(() => fail(new VoiceError("timeout")), connectMs);

  function cleanup() {
    stopped = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    ws.onopen = ws.onmessage = ws.onclose = null;
    // Node 的 WebSocket 在 connect 中止时也会派发 error，保留空处理器。
    ws.onerror = () => {};
    ws.close();
  }
  function fail(error: Error, cancelled = false) {
    if (stopped) return;
    cleanup();
    if (!opened) ready.reject(error);
    else if (done) done.reject(error);
    else if (!cancelled) onFailure(error);
  }
  function cancel() {
    fail(new VoiceError("aborted"), true);
  }
  signal.addEventListener("abort", cancel, { once: true });
  ws.onerror = ws.onclose = () => fail(new VoiceError("network_error"));
  ws.onopen = () => {
    if (stopped) return;
    try {
      ws.send(
        JSON.stringify({
          mode: "2pass",
          wav_name: "dictation",
          is_speaking: true,
          wav_format: "pcm",
          audio_fs: 16000,
          chunk_size: [5, 10, 5],
          chunk_interval: 10,
          itn: true,
        }),
      );
      clearTimeout(timer);
      opened = true;
      ready.resolve();
    } catch {
      fail(new VoiceError("network_error"));
    }
  };
  ws.onmessage = ({ data }) => {
    if (stopped) return;
    try {
      if (typeof data !== "string" || data.length > 262144) throw new Error();
      const packet = JSON.parse(data);
      const text = packet.text ?? "";
      if (
        typeof text !== "string" ||
        packet.error ||
        joined.length + partial.length + text.length > 32768
      )
        throw new Error();
      if (packet.mode === "2pass-online") {
        partial += text;
      } else if (packet.mode === "2pass-offline") {
        // 修订包包含当前句的完整结果，不能再拼接对应的在线片段。
        joined += text;
        partial = "";
      } else if (!(packet.is_final === true && !text)) throw new Error();
      if (done && packet.is_final === true) {
        // 服务可能单独发空尾包。仅返回已修订句子，不把未完成的预览当作成功。
        cleanup();
        done.resolve(joined.trim());
      } else if (text) onInterim(joined + partial);
    } catch {
      fail(new VoiceError("backend_unavailable", true));
    }
  };
  await ready.promise;
  return {
    async push(pcm) {
      if (stopped || done || ws.readyState !== WebSocket.OPEN)
        throw new VoiceError("network_error");
      if (ws.bufferedAmount > 4 * 1024 * 1024) throw new VoiceError("network_error");
      ws.send(pcm);
    },
    finish() {
      if (done) return done.promise;
      if (stopped) return Promise.reject(new VoiceError("network_error"));
      done = Promise.withResolvers<string>();
      timer = setTimeout(() => fail(new VoiceError("timeout")), FINAL_MS);
      try {
        ws.send(JSON.stringify({ is_speaking: false }));
      } catch {
        fail(new VoiceError("network_error"));
      }
      return done.promise;
    },
    close: cancel,
  };
}
