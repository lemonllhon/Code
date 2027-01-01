import type { ModelStreamingPayload } from "../deps.js";
import { RawToolMarkupGuard } from "../helpers/index.js";
import type { RunModelTextRequestOptions } from "../types.js";

// 不能只过滤 UI delta。取消、断流恢复也会从快照读取尚未完成的文本。
// 原文留给模型步骤判定，快照和实时写入均从同一段已经过检查的前缀产生。
export function createModelTextStreamWriter(
  options: RunModelTextRequestOptions,
  enqueue: (event: ModelStreamingPayload) => Promise<void>,
  onVisible: (delta: string) => void,
) {
  const guard = options.suppressRawToolMarkupLead
    ? new RawToolMarkupGuard(options.tools.length)
    : undefined;
  let pendingStart = false;
  let pendingEnd = false;
  let finished = false;

  async function emit(kind: "text_start" | "text_delta" | "text_end", delta = "") {
    if (!options.deferTextEvents) {
      await enqueue({ assistantMessageId: options.assistantMessageId, kind, delta, done: false });
    }
  }

  async function publish(delta: string) {
    if (!delta) return;
    onVisible(delta);
    if (pendingStart) {
      pendingStart = false;
      await emit("text_start");
    }
    await emit("text_delta", delta);
    if (pendingEnd) {
      pendingEnd = false;
      await emit("text_end");
    }
  }

  return {
    async start() {
      if (guard) pendingStart = true;
      else await emit("text_start");
    },
    async delta(chunk: string) {
      await publish(guard ? guard.push(chunk) : chunk);
    },
    async end() {
      if (guard?.holding) pendingEnd = true;
      else {
        if (pendingStart) await emit("text_start");
        pendingStart = false;
        await emit("text_end");
      }
    },
    async finish(text: string, toolCallCount: number) {
      if (!guard || finished) return;
      finished = true;
      // 真实工具、普通 HTML 或讨论标记时原样放行未决片段，纯泄漏不生成空的正文块。
      await publish(guard.finish(text, toolCallCount));
    },
  };
}
