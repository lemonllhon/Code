import { createHash } from "node:crypto";
import type {
  Model,
  ModelRequest,
  ModelResult,
  ModelMessageContentBlock,
  ModelToolCall,
} from "@lcode/contracts";
import type { EffectiveProviderExecutionPolicy, ExecutionPolicyObservation } from "@lcode/shared";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { UnknownPrivacyPlaceholderError } from "./privacy-restoration.js";
import { ModelPrivacyOwner, type PrivacyExecutionScope } from "./privacy-owner.js";
import { privacyBusinessValues as strings, privacyToolText } from "./privacy-business-values.js";
import { projectPrivacyMediaAsync } from "./privacy-media.js";
import {
  projectPrivacyReasoning,
  restorePrivacyReasoning,
  restorePrivacyReasoningStream,
} from "./privacy-reasoning.js";

export interface PrivacyModelOptions {
  enabled?: () => boolean;
  owner: ModelPrivacyOwner;
  scope(): PrivacyExecutionScope;
  policy(): EffectiveProviderExecutionPolicy;
}
function withoutPrivacyBoundary(request: ModelRequest): ModelRequest {
  if (!("privacyHistory" in request)) return request;
  const { privacyHistory: _local, ...payload } = request;
  return payload;
}

function project(
  request: ModelRequest,
  original: ModelRequest,
  engine: PrivacyEngine,
  omitted: { count: number },
): ModelRequest {
  const strict = engine.mask.bind(engine);
  const replay = engine.maskHistory.bind(engine);
  const checkKey = (key: string) => {
    if (!engine.ownsPlaceholders(key)) throw new UnknownPrivacyPlaceholderError("request_input");
  };
  return {
    ...withoutPrivacyBoundary(request),
    messages: request.messages
      .map((message, index) => {
        const mask =
          original.privacyHistory?.get(index) === original.messages[index] ? replay : strict;
        const source = original.messages[index]!.content;
        const projectText = (text: string, convert = mask) =>
          message.role === "tool"
            ? privacyToolText(
                text,
                convert,
                (t) => engine.assertAllowed(t),
                (value) => engine.maskArray(value),
                checkKey,
              )
            : convert(text);
        return {
          ...message,
          content:
            typeof message.content === "string"
              ? projectText(message.content)
              : message.content.flatMap<ModelMessageContentBlock>((block, blockIndex) => {
                  if (block.type === "text") {
                    // media 策略可能已把文件文本转换成 text，不能把它误判为历史模型正文。
                    const missingAllowed =
                      Array.isArray(source) && source[blockIndex]?.type === "text";
                    return [
                      { ...block, text: projectText(block.text, missingAllowed ? mask : strict) },
                    ];
                  }
                  if (block.type === "file" && block.text !== undefined)
                    return [{ ...block, text: projectText(block.text, strict) }];
                  if (block.type === "reasoning" && message.role === "assistant") {
                    const projected = projectPrivacyReasoning(block, engine);
                    if (!projected) {
                      omitted.count++;
                      return [];
                    }
                    return [projected];
                  }
                  if (block.type === "reasoning")
                    return [{ ...block, text: engine.mask(block.text) }];
                  return [block];
                }),
          ...(message.toolCalls
            ? {
                toolCalls: message.toolCalls.map((call) => ({
                  ...call,
                  input: strings(call.input, mask, (value) => engine.maskArray(value), checkKey),
                })),
              }
            : {}),
        };
      })
      .filter(
        (message) =>
          message.role !== "assistant" ||
          typeof message.content === "string" ||
          message.content.length > 0 ||
          (message.toolCalls?.length ?? 0) > 0,
      ),
    tools: request.tools?.map((tool) => ({
      ...tool,
      ...(tool.description ? { description: engine.mask(tool.description) } : {}),
    })),
  };
}

function restoreToolInput(input: unknown, engine: PrivacyEngine) {
  return strings(
    input,
    (t) => engine.restoreValue(t, true),
    undefined,
    (key) => {
      engine.restore(key, true);
    },
  );
}

function restoreToolCall(
  call: ModelToolCall,
  engine: PrivacyEngine,
  executionObserved: boolean,
): ModelToolCall {
  try {
    return { ...call, input: restoreToolInput(call.input, engine) };
  } catch (error) {
    // 直接抛出会把单次参数错误当作整条流中断，连带丢失兄弟调用的结果。
    // 仅对尚未执行的本地调用丢弃全部参数，沿用执行器的拒绝回执。已执行的调用不可建议重做。
    if (
      call.providerExecuted ||
      executionObserved ||
      !(error instanceof UnknownPrivacyPlaceholderError) ||
      error.stage !== "tool_input"
    )
      throw error;
    return { id: call.id, name: call.name, input: {}, inputError: { code: error.code } };
  }
}

function restoreResult(
  result: ModelResult,
  engine: PrivacyEngine,
  observation: ExecutionPolicyObservation,
): ModelResult {
  const resultIds = new Set(result.toolResults?.map(({ id }) => id));
  return {
    ...result,
    text: engine.restore(result.text),
    reasoning: result.reasoning?.map((block) => restorePrivacyReasoning(block, engine)),
    toolCalls: result.toolCalls?.map((call) =>
      restoreToolCall(call, engine, resultIds.has(call.id)),
    ),
    toolResults: result.toolResults?.map((call) => ({
      ...call,
      input: restoreToolInput(call.input, engine),
      output: strings(call.output, (t) => engine.restoreValue(t)),
    })),
    providerMetadata: { ...result.providerMetadata, executionPolicy: observation },
  };
}

/** 包装原模型而不发送请求；所有实际 IO、重试与结算仍在原 Runner 内。 */
export function withModelPrivacy(model: Model, options: PrivacyModelOptions): Model {
  const key = () =>
    options.owner.scopeKey(options.scope(), String(model.providerId), options.policy());
  const prepare = async (request: ModelRequest) => {
    const scope = options.scope(),
      policy = options.policy();
    const scopeKey = options.owner.scopeKey(scope, String(model.providerId), policy);
    if (request.nativeContext && request.nativeContext.window.privacyScope !== scopeKey)
      throw new Error("Native privacy scope changed; portable recovery required");
    const engine = await options.owner.get(scope, scopeKey, policy);
    request.abortSignal?.throwIfAborted();
    const start = performance.now();
    const omitted = { count: 0 };
    const mediaResult = await projectPrivacyMediaAsync(request, policy.privacy, engine, {
      signal: request.abortSignal,
    });
    const projected = project(mediaResult.request, request, engine, omitted);
    const sent = JSON.stringify({ messages: projected.messages, tools: projected.tools });
    const issuedText =
      sent.match(/\{\{(?:LCODE_[A-Z]+_[a-f0-9]{32}|L_[A-Z]{2,6}_[a-z0-9]{8})\}\}/gu) ?? [];
    const issued = [...issuedText, ...mediaResult.issuedTokens];
    const kindCounts: Record<string, number> = {};
    for (const token of issued) {
      const kindMatch = /^\{\{(?:LCODE|L)_([A-Z]{2,16})_/u.exec(token);
      const kind = kindMatch?.[1];
      if (!kind) continue;
      if (kind in kindCounts) kindCounts[kind] = kindCounts[kind]! + 1;
      else if (Object.keys(kindCounts).length < 20) kindCounts[kind] = 1;
    }
    // 映射先落盘再发送：模型返回不透明原生窗口后，重启仍能还原它引用的占位符。
    await options.owner.persist(scope, scopeKey, engine, request.abortSignal);
    const observation: ExecutionPolicyObservation = {
      revision: createHash("sha256").update(JSON.stringify(policy)).digest("hex"),
      maskedValues: new Set(issued).size,
      maskedPlaces: issued.length,
      maskingMs: performance.now() - start,
      inputBytes: Buffer.byteLength(
        JSON.stringify({ messages: request.messages, tools: request.tools }),
      ),
      sentBytes: Buffer.byteLength(sent),
      ...(omitted.count ? { portableReasoningBlocks: omitted.count } : {}),
      ...(mediaResult.redactedImages ? { redactedImages: mediaResult.redactedImages } : {}),
      ...(mediaResult.unreadImages ? { unreadImages: mediaResult.unreadImages } : {}),
      ...(mediaResult.ocrEngine ? { ocrEngine: mediaResult.ocrEngine } : {}),
      ...(Object.keys(kindCounts).length ? { kindCounts } : {}),
    };
    return { projected, engine, observation, scopeKey };
  };
  return {
    ...model,
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    properties: model.properties,
    optionSpecs: model.optionSpecs,
    options: model.options,
    get executionPolicy() {
      return options.policy();
    },
    get privacyScope() {
      return options.enabled?.() === false ? undefined : key();
    },
    get nativeCompactionCapability() {
      if (options.scope().lifetime === "request")
        return { status: "unsupported" as const, reason: "request_scoped_privacy" };
      return options.policy().context.native === "generic"
        ? { status: "unsupported" as const, reason: "user_generic_policy" }
        : model.nativeCompactionCapability;
    },
    bind(values) {
      return withModelPrivacy(model.bind(values), options);
    },
    async generateText(request) {
      if (options.enabled?.() === false) return model.generateText(withoutPrivacyBoundary(request));
      const { projected, engine, observation } = await prepare(request);
      return restoreResult(await model.generateText(projected), engine, observation);
    },
    async *streamText(request) {
      if (options.enabled?.() === false) {
        yield* model.streamText(withoutPrivacyBoundary(request));
        return;
      }
      const { projected, engine, observation } = await prepare(request);
      const text = new Map<string, PrivacyTextRestorer>(),
        tools = new Map<string, PrivacyTextRestorer>();
      const providerExecuted = new Set<string>();
      const stream = (id: string, map: Map<string, PrivacyTextRestorer>, json = false) => {
        let r = map.get(id);
        if (!r) {
          r = new PrivacyTextRestorer(engine, json);
          map.set(id, r);
        }
        return r;
      };
      for await (const event of restorePrivacyReasoningStream(
        model.streamText(projected),
        engine,
        projected.abortSignal,
        text,
      )) {
        // error 是失败终态，不能继续按正常 EOF 还原并补发尚未确认的占位符前缀。
        if (event.type === "error") {
          yield event;
          return;
        }
        // 部分供应商只在参数开始时标注已执行，结束事件不能抹掉这一事实。
        if (event.type === "tool_input_start" && event.providerExecuted)
          providerExecuted.add(event.id);
        if (event.type === "text_delta") {
          const restored = stream(event.id ?? "", text).push(event.text);
          if (restored) yield { ...event, text: restored };
        } else if (event.type === "text_end") {
          // 各文本块可以交错；结束一个块不能提前清空另一个块尚未拼全的占位符。
          for (const [id, r] of text) {
            if (event.id !== undefined && event.id !== id) continue;
            const tail = r.finish();
            if (tail) yield { type: "text_delta", ...(id ? { id } : {}), text: tail };
            text.delete(id);
          }
          yield event;
        } else if (event.type === "tool_input_delta") {
          const delta = stream(event.id, tools, true).push(event.delta);
          if (delta) yield { ...event, delta };
        } else if (event.type === "tool_input_end") {
          const tail = tools.get(event.id)?.finish();
          if (tail) yield { type: "tool_input_delta", id: event.id, delta: tail };
          tools.delete(event.id);
          yield event;
        } else if (event.type === "tool_call")
          yield {
            ...event,
            toolCall: restoreToolCall(
              event.toolCall,
              engine,
              providerExecuted.has(event.toolCall.id),
            ),
          };
        else if (event.type === "finish") {
          for (const [id, r] of text) {
            const tail = r.finish();
            if (tail) yield { type: "text_delta", ...(id ? { id } : {}), text: tail };
          }
          text.clear();
          yield {
            ...event,
            providerMetadata: { ...event.providerMetadata, executionPolicy: observation },
          };
        } else yield event;
      }
      // 原因：部分 SDK 正常 EOF 没有 finish/text_end，不能丢弃有界恢复缓冲区中的正文。
      projected.abortSignal?.throwIfAborted();
      for (const [id, r] of text) {
        const tail = r.finish();
        if (tail) yield { type: "text_delta", ...(id ? { id } : {}), text: tail };
      }
    },
    ...(model.compact
      ? {
          async compact(request: ModelRequest) {
            if (options.scope().lifetime === "request")
              throw new Error("Request-scoped privacy cannot produce a reusable native window");
            if (options.enabled?.() === false)
              return model.compact!(withoutPrivacyBoundary(request));
            const { projected, scopeKey } = await prepare(request);
            const result = await model.compact!(projected);
            return result.status === "compacted"
              ? { ...result, window: { ...result.window, privacyScope: scopeKey } }
              : result;
          },
        }
      : {}),
  };
}
