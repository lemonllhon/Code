import { ModelErrorCode } from "@lcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";

export const MODEL_REQUEST_MAX_BYTES = 32 * 1024 * 1024;

function oversized(limit: number): AiSdkModelAdapterError {
  return new AiSdkModelAdapterError(
    ModelErrorCode.InvalidModelRequest,
    `Model request exceeds the local ${Math.floor(limit / 1024)} KiB body limit. Reduce attachments or compact the conversation before retrying.`,
    {
      context: {
        reason: "request_body_too_large",
        limitBytes: limit,
        retryable: false,
        source: "runtime",
      },
    },
  );
}

export function assertModelRequestBytes(body: string, limit = MODEL_REQUEST_MAX_BYTES): void {
  // 原因：token 容量无法覆盖图片、工具定义和原生密文；直接检查已有 JSON，避免再造整份序列化副本。
  if (body.length > limit || Buffer.byteLength(body, "utf8") > limit) throw oversized(limit);
}

/** Shared final transport guard for API and OAuth, including summary/native requests. */
export function createRequestByteBudgetFetch(
  fetch: typeof globalThis.fetch,
  limit = MODEL_REQUEST_MAX_BYTES,
): typeof globalThis.fetch {
  return async (input, init) => {
    init?.signal?.throwIfAborted();
    if (typeof init?.body === "string") {
      assertModelRequestBytes(init.body, limit);
      return fetch(input, init);
    }
    const request = new Request(input, init);
    if (!request.body) return fetch(request);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const cancel = () => {
      void reader.cancel(request.signal.reason).catch(() => undefined);
    };
    request.signal.addEventListener("abort", cancel, { once: true });
    try {
      while (true) {
        request.signal.throwIfAborted();
        const next = await reader.read();
        request.signal.throwIfAborted();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > limit) throw oversized(limit);
        chunks.push(next.value);
      }
    } catch (error) {
      void reader.cancel(error).catch(() => undefined);
      throw error;
    } finally {
      request.signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
    return fetch(
      new Request(request, { method: request.method, body: Buffer.concat(chunks, size) }),
    );
  };
}
