import { randomUUID } from "node:crypto";
import { CuaHelperError } from "../broker/broker-protocol.js";

function denied() {
  return new CuaHelperError("Rich paste requires a connected desktop and a restorable clipboard.", {
    code: "action_unavailable",
    possiblySent: false,
  });
}

// 只使用已认证且明确启用桌面能力的当前 PiP 连接。旧写者的回执不能确认下一代的借用。
export function createDesktopChannel() {
  let writer, pending, preview;
  function emit(command, id = randomUUID()) {
    if (!writer || writer.destroyed) return false;
    try {
      writer.write(JSON.stringify({ kind: "desktop", id, command }) + "\n");
      return true;
    } catch {
      return false;
    }
  }
  function query(command, signal) {
    if (!writer || pending || signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const id = randomUUID();
      const finish = (ok) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pending = undefined;
        resolve(ok);
      };
      const abort = () => finish(false);
      const timer = setTimeout(abort, 1500);
      pending = { id, finish };
      signal?.addEventListener("abort", abort, { once: true });
      if (!emit(command, id)) abort();
    });
  }
  return {
    get connected() {
      return Boolean(writer && !writer.destroyed);
    },
    attach(socket) {
      if (writer === socket) return;
      pending?.finish(false);
      writer = socket;
      if (preview) emit(preview);
    },
    detach(socket) {
      if (writer !== socket) return;
      writer = undefined;
      pending?.finish(false);
    },
    ack(socket, id, ok) {
      if (socket !== writer || pending?.id !== id || !pending) return false;
      pending.finish(ok === true);
      return true;
    },
    presenter: {
      async show({ sessionId, turnId, data }) {
        // 大帧只影响预览，不改变给模型的原始截图和坐标映射。
        if (data.length > 12 * 1024 * 1024) {
          preview = undefined;
          emit({ kind: "hide" });
          return;
        }
        preview = { kind: "preview", sessionId, turnId, data };
        emit(preview);
      },
      async hide() {
        preview = undefined;
        emit({ kind: "hide" });
      },
      async dispose() {
        preview = undefined;
        emit({ kind: "hide" });
      },
    },
    async acquire({ context, text, format, signal }) {
      if (!writer || !context?.sessionId || !context.turnId || Buffer.byteLength(text) > 256 * 1024)
        throw denied();
      const owner = writer;
      const ref = { sessionId: context.sessionId, turnId: context.turnId, leaseId: randomUUID() };
      const release = () => {
        if (owner === writer) emit({ kind: "release", ...ref });
      };
      if (!(await query({ kind: "prepare", ...ref, text, format }, signal)) || owner !== writer) {
        release();
        throw denied();
      }
      return {
        release,
        verify: async () =>
          owner === writer && (await query({ kind: "verify", ...ref }, signal)) && owner === writer,
      };
    },
  };
}
