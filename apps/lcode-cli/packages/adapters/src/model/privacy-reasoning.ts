import {
  getCurrentModelInvocationContext,
  type ModelEvent,
  type ModelReasoningContentBlock,
} from "@lcode/contracts";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { PrivacyReasoningBuffer } from "./privacy-reasoning-buffer.js";
import { isRetrySafePreludeStreamEvent } from "./stream-retry-boundary.js";

/** 空签名是现有 serializer 的 unsigned 契约；其余不可解释的非空 metadata 保守视为不透明。 */
function opaqueReasoning(metadata: unknown, depth = 0): boolean {
  if (depth > 64) throw new Error("Privacy value depth exceeded");
  if (!metadata || typeof metadata !== "object") return false;
  return Object.entries(metadata).some(([key, value]) => {
    if (key === "signature" && value === "") return false;
    if (key === "redactedData" && typeof value === "string") return true;
    if (value && typeof value === "object") return opaqueReasoning(value, depth + 1);
    return value !== undefined && value !== null && value !== "";
  });
}

export function projectPrivacyReasoning(
  block: ModelReasoningContentBlock,
  engine: PrivacyEngine,
): ModelReasoningContentBlock | undefined {
  // 旧 reasoning 是模型私有回放材料；不读其他作用域映射，也不把未知 token 发到新供应商。
  if (!engine.ownsPlaceholders(block.text)) {
    engine.assertAllowed(block.text);
    return undefined;
  }
  if (opaqueReasoning(block.providerOptions))
    return engine.preview(block.text) === block.text ? block : undefined;
  return { ...block, text: engine.mask(block.text) };
}

export function restorePrivacyReasoning(
  block: ModelReasoningContentBlock,
  engine: PrivacyEngine,
): ModelReasoningContentBlock {
  return opaqueReasoning(block.providerOptions)
    ? block
    : { ...block, text: engine.restore(block.text) };
}

interface Block {
  index: number;
  id: string;
  opaque: boolean;
  complete: boolean;
  restorer: PrivacyTextRestorer;
}

/** metadata 可能在 end 才给签名；只缓冲本次响应，原顺序和原 Runner 的 IO/取消所有权不变。 */
export async function* restorePrivacyReasoningStream(
  source: AsyncIterable<ModelEvent>,
  engine: PrivacyEngine,
  signal: AbortSignal | undefined,
  textRestorers: ReadonlyMap<string, PrivacyTextRestorer>,
): AsyncIterable<ModelEvent> {
  const active = new Map<string, Block>();
  const blocks = new Map<number, Block>();
  const pending = new PrivacyReasoningBuffer();
  let onDiscard = getCurrentModelInvocationContext()?.onStreamOutputDiscarded;
  let providerExecutionObserved = false;
  function reportDiscardedOutput() {
    if (!onDiscard) return;
    const report = onDiscard;
    onDiscard = undefined;
    // 立即换模只中止当前请求。保留未决的远端执行风险，不能把中止变成恢复资格。
    if (signal?.aborted) {
      if (providerExecutionObserved)
        report({ reasoningBytes: 0, textBytes: 0, providerExecutionObserved });
      return;
    }
    // 签名可能最后才到。断流时只统计尚未交付的内容，不能通过 flush 泄露原文，
    // 也不能把序列化开销、纯签名或工具参数冒充有效输出。
    let reasoningBytes = 0;
    let textBytes = 0;
    for (const restorer of textRestorers.values()) textBytes += restorer.pendingBytes;
    let crossedBoundary = textBytes > 0;
    for (const [event] of pending.entries()) {
      if (event.type !== "reasoning_delta" && event.type !== "text_delta") continue;
      crossedBoundary ||= !isRetrySafePreludeStreamEvent(event);
      if (event.type === "reasoning_delta") reasoningBytes += Buffer.byteLength(event.text);
      else textBytes += Buffer.byteLength(event.text);
    }
    if (crossedBoundary || (pending.hasEntries && providerExecutionObserved))
      report({ reasoningBytes, textBytes, providerExecutionObserved });
  }
  let nextBlockIndex = 0;
  function* drain(): Iterable<ModelEvent> {
    for (const [event, index] of pending.entries()) {
      const block = index === null ? undefined : blocks.get(index);
      signal?.throwIfAborted();
      if (!block || block.opaque || !block.complete) {
        yield event;
        continue;
      }
      if (event.type === "reasoning_delta") {
        const text = block.restorer.push(event.text);
        if (text) yield { ...event, text };
      } else if (event.type === "reasoning_end") {
        const text = block.restorer.finish();
        if (text) yield { type: "reasoning_delta", ...(block.id ? { id: block.id } : {}), text };
        yield event;
      } else yield event;
    }
    for (const block of active.values())
      if (block.complete && !block.opaque) {
        const text = block.restorer.finish();
        if (text) yield { type: "reasoning_delta", ...(block.id ? { id: block.id } : {}), text };
      }
    pending.clear();
    blocks.clear();
  }
  function* flush(): Iterable<ModelEvent> {
    for (const event of drain()) {
      signal?.throwIfAborted();
      yield event;
    }
  }
  try {
    for await (const event of source) {
      // 工具事件可能也被前面的推理块压住，Core 账本尚不可见其远端副作用。
      providerExecutionObserved ||=
        event.type === "provider_image_result" ||
        (event.type === "tool_input_start" && event.providerExecuted === true) ||
        (event.type === "tool_call" && event.toolCall.providerExecuted === true);
      signal?.throwIfAborted();
      if (event.type === "error") {
        reportDiscardedOutput();
        pending.clear();
        active.clear();
        blocks.clear();
        yield event;
        return;
      }
      let block: Block | undefined;
      if (
        event.type === "reasoning_start" ||
        event.type === "reasoning_delta" ||
        event.type === "reasoning_end"
      ) {
        const id = event.id ?? "";
        block = active.get(id);
        if (!block && event.type !== "reasoning_end") {
          block = {
            index: nextBlockIndex++,
            id,
            opaque: false,
            complete: false,
            restorer: new PrivacyTextRestorer(engine),
          };
          active.set(id, block);
          blocks.set(block.index, block);
        }
        if (block) {
          block.opaque ||= opaqueReasoning(event.providerMetadata);
          if (event.type === "reasoning_end") {
            block.complete = true;
            active.delete(id);
          }
        }
      }
      if (pending.hasEntries || block) {
        if (event.type === "finish") {
          for (const value of active.values()) value.complete = true;
          // 无显式 end 的 delta 在真实 finish 前还原；不能在 finish 事件之后补发内容。
          yield* flush();
          active.clear();
          signal?.throwIfAborted();
          yield event;
        } else {
          pending.push(event, block?.index);
          if (active.size === 0) yield* flush();
        }
      } else yield event;
    }
    yield* flush();
  } catch (error) {
    reportDiscardedOutput();
    throw error;
  } finally {
    pending.clear();
    active.clear();
    blocks.clear();
  }
}
