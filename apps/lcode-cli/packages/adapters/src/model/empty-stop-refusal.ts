import { wrapLanguageModel, type LanguageModel } from "ai";
import { isExpectedRawStop, isToolOrArtifact } from "./runner-diagnostic-summary.js";
import { asRecord } from "./runner-record.js";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";

function refusedMessage(value: unknown): boolean {
  const message = asRecord(value);
  return (
    (typeof message.refusal === "string" && message.refusal.length > 0) ||
    (Array.isArray(message.content) &&
      message.content.some((part) => asRecord(part).type === "refusal"))
  );
}

// 只读取 Chat / Responses 协议的拒答字段，不扫描正文、工具输出或任意错误文案。
function hasStructuredRefusal(value: unknown): boolean {
  const body = asRecord(value);
  if (body.type === "response.refusal.delta" || body.type === "response.refusal.done") return true;
  if (asRecord(body.part).type === "refusal") return true;
  if (asRecord(body.item).type === "message" && refusedMessage(body.item)) return true;
  if (
    Array.isArray(body.choices) &&
    body.choices.some((choice) =>
      refusedMessage(asRecord(choice).message ?? asRecord(choice).delta),
    )
  )
    return true;
  const output = body.output ?? asRecord(body.response).output;
  return (
    Array.isArray(output) &&
    output.some((item) => asRecord(item).type === "message" && refusedMessage(item))
  );
}

// SDK 会把只有 refusal 的 200 错认成空白 stop，导致自动续写。每次调用仅保留是否拒答及是否已有交付，
// 在 SDK 丢弃原始字段前校正该终态，保持已请求的原始事件可见性及真实 raw 停止原因。
export function withEmptyStopRefusal(
  { model, providerKind }: ResolvedAiSdkModel,
  request: AiSdkModelTextRequest,
): LanguageModel {
  if (
    (!request.allowBlankStopContinuation && !request.allowReasoningOnlyContinuation) ||
    (providerKind !== "openai" && providerKind !== "openai-compatible") ||
    request.preserveProviderStreamBoundaries ||
    request.streamRecovery ||
    request.responseJsonSchema ||
    typeof model !== "object" ||
    model.specificationVersion !== "v3"
  )
    return model;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      async wrapGenerate({ doGenerate }) {
        const result = await doGenerate();
        if (
          result.finishReason.unified !== "stop" ||
          !isExpectedRawStop(result.finishReason.raw) ||
          result.content.some(
            (part) => isToolOrArtifact(part.type) || (part.type === "text" && part.text.trim()),
          ) ||
          !hasStructuredRefusal(result.response?.body)
        )
          return result;
        return { ...result, finishReason: { ...result.finishReason, unified: "content-filter" } };
      },
      async wrapStream({ params, model: source }) {
        const result = await source.doStream({ ...params, includeRawChunks: true });
        let refusal = false;
        let delivered = false;
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(chunk, controller) {
                if (chunk.type === "raw") {
                  if (!delivered && !refusal) refusal = hasStructuredRefusal(chunk.rawValue);
                  if (!params.includeRawChunks) return;
                } else if (
                  isToolOrArtifact(chunk.type) ||
                  (chunk.type === "text-delta" && chunk.delta.trim())
                ) {
                  delivered = true;
                }
                if (
                  chunk.type === "finish" &&
                  refusal &&
                  !delivered &&
                  chunk.finishReason.unified === "stop" &&
                  isExpectedRawStop(chunk.finishReason.raw)
                ) {
                  controller.enqueue({
                    ...chunk,
                    finishReason: { ...chunk.finishReason, unified: "content-filter" },
                  });
                  return;
                }
                controller.enqueue(chunk);
              },
            }),
          ),
        };
      },
    },
  });
}
