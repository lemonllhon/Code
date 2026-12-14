import { CoreErrorType, isCoreError, type Model } from "@lcode/contracts";
import { withModelInvocationContext } from "../model-invocation-context.js";
import { isModelContextExceededError, isTurnCancellationError } from "../runtime/helpers/index.js";
import { isUnsupportedReasoningEffort } from "../runtime/methods/connectivity-reasoning.js";

const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 500;
const TRANSIENT_ERROR_PATTERN =
  /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|502|503|504)\b|timeout:\s*(?:connect|resolve|recv)|unexpected end of file|socket hang up|fetch failed|peer disconnected|connection reset|network error/i;

export interface CreateMemoryReviewModelOptions {
  transientRetryDelayMs?: number;
}

export function createMemoryReviewModel(
  snapshot: Model,
  onRequest?: () => void,
  onFallback?: () => void,
  options: CreateMemoryReviewModelOptions = {},
): Model {
  // 生成与核验继承触发轮的模型和档位；兼容重试只作用于本次整理。
  const selected = snapshot.options.reasoningLevel;
  const retryDelayMs =
    typeof options.transientRetryDelayMs === "number" &&
    Number.isFinite(options.transientRetryDelayMs) &&
    options.transientRetryDelayMs >= 0
      ? Math.floor(options.transientRetryDelayMs)
      : DEFAULT_TRANSIENT_RETRY_DELAY_MS;
  let useProviderDefault = false;
  const model = withModelInvocationContext(snapshot, () => {
    onRequest?.();
    return useProviderDefault ? { omitReasoningOptionMap: true } : {};
  });
  return {
    ...model,
    async generateText(request) {
      const effective = selected
        ? { ...request, options: { ...request.options, reasoningLevel: selected } }
        : request;
      let reasoningFallbackUsed = false;
      let transientRetried = false;
      while (true) {
        try {
          return await model.generateText(effective);
        } catch (error) {
          if (
            !useProviderDefault &&
            !reasoningFallbackUsed &&
            isUnsupportedReasoningEffort(error)
          ) {
            request.abortSignal?.throwIfAborted();
            useProviderDefault = true;
            reasoningFallbackUsed = true;
            onFallback?.();
            continue;
          }
          // 原因：日志显示后台记忆提取因偶发 502 / timeout: connect（maxRetries=0）丢失整轮提取。
          // 修复依据：仅对收包前瞬态传输或 HTTP 5xx 错误做最多 1 次可取消退避重试；
          // 4xx、context_exceeded、AbortError、length 截断与 CAS 冲突均严禁重试。
          if (!transientRetried && isRetryableMemoryTransportError(error, request.abortSignal)) {
            transientRetried = true;
            await sleepWithAbort(retryDelayMs, request.abortSignal);
            continue;
          }
          throw error;
        }
      }
    },
  };
}

function isRetryableMemoryTransportError(error: unknown, signal?: AbortSignal): boolean {
  if (!error || signal?.aborted) return false;
  if (isTurnCancellationError(error, signal)) return false;
  if (isModelContextExceededError(error) || isUnsupportedReasoningEffort(error)) return false;
  if (isCoreError(error)) {
    if (error.type === CoreErrorType.ModelContextExceeded || error.retryable === false) {
      return false;
    }
  }
  const status = extractHttpStatus(error);
  if (status !== undefined) {
    return status >= 500 && status <= 599;
  }
  return hasTransientTransportMarker(error);
}

function extractHttpStatus(error: unknown): number | undefined {
  let current: unknown = error;
  const seen = new WeakSet<object>();
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const rec = current as Record<string, unknown>;
    for (const key of ["statusCode", "status", "httpStatus"]) {
      const val = rec[key];
      if (typeof val === "number" && Number.isFinite(val) && val >= 100 && val <= 599) {
        return val;
      }
    }
    const ctx = rec.context;
    if (ctx && typeof ctx === "object") {
      const ctxStatus = extractHttpStatus(ctx);
      if (ctxStatus !== undefined) return ctxStatus;
    }
    current = rec.cause ?? rec.lastError ?? rec.error;
  }
  return undefined;
}

function hasTransientTransportMarker(error: unknown): boolean {
  let current: unknown = error;
  const seen = new WeakSet<object>();
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "string") {
      if (TRANSIENT_ERROR_PATTERN.test(current)) return true;
      break;
    }
    if (typeof current !== "object" || seen.has(current)) break;
    seen.add(current);
    const rec = current as Record<string, unknown>;
    for (const key of ["code", "message"]) {
      const val = rec[key];
      if (typeof val === "string" && TRANSIENT_ERROR_PATTERN.test(val)) return true;
    }
    current = rec.cause ?? rec.lastError ?? rec.error;
  }
  return false;
}

function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  if (delayMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
