import { AsyncLocalStorage } from "node:async_hooks";
import type {
  CompiledModelOptionMaps,
  JsonObject,
  JsonValue,
  ModelOptionValues,
} from "@lcode/model-option-map";
import { getCurrentModelInvocationContext, type OutputTokenProbeAttempt } from "@lcode/contracts";
import { applyProviderRequestCompat } from "./provider-request-compat.js";

type ProviderFetch = typeof globalThis.fetch;

const anthropicToolChoiceNoneStorage = new AsyncLocalStorage<boolean>();

/**
 * 根因：`@ai-sdk/anthropic` 在收到 `toolChoice: "none"` 时会返回 `{ tools: undefined, toolChoice: undefined }`，
 * 既破坏 Anthropic 提示词缓存前缀，又会在含历史 `tool_use`/`tool_result` 的收口步触发 HTTP 400。
 * 修复依据：绕开 SDK 删 tools 逻辑，由请求体 fetch 边界保留原 `tools` 并按 Anthropic 原生协议注入 `tool_choice: { type: "none" }`。
 */
export function runWithAnthropicToolChoiceNone<T>(enabled: boolean, fn: () => T): T {
  return enabled ? anthropicToolChoiceNoneStorage.run(true, fn) : fn();
}

export interface RawRequestBodyCapture {
  body?: JsonObject;
}

export function createModelRequestBodyFetch(input: {
  readonly capture?: RawRequestBodyCapture;
  readonly fetch: ProviderFetch;
  readonly optionMap?: { maps: CompiledModelOptionMaps; values: ModelOptionValues };
  readonly explicitResponsesMessageType: boolean;
  readonly preserveAnthropicToolChoiceNone?: boolean;
  readonly providerId?: string;
  readonly providerKind?: string;
  readonly outputTokenFields?: readonly NonNullable<OutputTokenProbeAttempt["field"]>[];
}): ProviderFetch {
  return async (request, init) => {
    const invocation = getCurrentModelInvocationContext();
    const probe = invocation?.outputTokenProbe;
    const requiresJsonBody = Boolean(
      probe ||
        input.optionMap ||
        input.explicitResponsesMessageType ||
        input.preserveAnthropicToolChoiceNone,
    );
    const bodyText = await readRequestBody(request, init, requiresJsonBody);
    if (bodyText === undefined || (!requiresJsonBody && !bodyText.trim().startsWith("{"))) {
      if (probe) throw new Error("Output token probe requires a mapped request body");
      return input.fetch(request, init);
    }
    const body = parseJsonObject(bodyText);
    const mapped =
      input.optionMap?.maps.apply(body, input.optionMap.values, {
        omitReasoning: invocation?.omitReasoningOptionMap,
      }) ?? body;
    const withResponsesTypes = input.explicitResponsesMessageType
      ? addResponsesMessageTypes(mapped)
      : mapped;
    const withAnthropicChoice: JsonObject =
      input.preserveAnthropicToolChoiceNone &&
      anthropicToolChoiceNoneStorage.getStore() === true &&
      Array.isArray(withResponsesTypes.tools) &&
      withResponsesTypes.tools.length > 0
        ? { ...withResponsesTypes, tool_choice: { type: "none" } }
        : withResponsesTypes;
    const requestUrl =
      typeof request === "string"
        ? request
        : request instanceof URL
          ? request.toString()
          : request.url;
    const outgoing = applyProviderRequestCompat(withAnthropicChoice, {
      providerId: input.providerId,
      providerKind: input.providerKind,
      url: requestUrl,
    });
    if (probe) {
      const fields = input.outputTokenFields?.filter((key) => Object.hasOwn(outgoing, key));
      const field = fields?.[0];
      // 配置映射可以删字段或改写上限，只有实际出站值才是本候选的证据。
      if (fields?.length !== 1 || !field || outgoing[field] !== probe.candidate)
        throw new Error("Output token probe candidate does not match the mapped request body");
      probe.field = field;
    }
    if (input.capture) input.capture.body = outgoing;
    const outgoingBody = JSON.stringify(outgoing);
    if (request instanceof Request) {
      return input.fetch(new Request(request, { ...init, body: outgoingBody }));
    }
    return input.fetch(request, { ...init, body: outgoingBody });
  };
}

function addResponsesMessageTypes(body: JsonObject): JsonObject {
  if (!Array.isArray(body.input)) return body;
  // SDK 省略普通消息的 type，部分网关按 type 分派时会把缺省值判为 None 并拒绝请求。
  // 仅补齐普通消息的判别字段，保留已有类型（包括工具和引用项）及其顺序。
  return {
    ...body,
    input: body.input.map((item: JsonValue) =>
      isImplicitResponsesMessage(item) ? { ...item, type: "message" } : item,
    ),
  };
}

function isImplicitResponsesMessage(item: JsonValue): item is JsonObject {
  if (item === null || typeof item !== "object" || !("content" in item) || "type" in item)
    return false;
  const role = "role" in item ? item.role : undefined;
  return role === "system" || role === "developer" || role === "user" || role === "assistant";
}

async function readRequestBody(
  request: RequestInfo | URL,
  init: RequestInit | undefined,
  strictJson: boolean,
): Promise<string | undefined> {
  if (typeof init?.body === "string") return init.body;
  // Option Map 是 reasoning/max-output 的唯一请求字段权威。若 SDK 改成非文本 Body 却静默
  // 跳过 Patch，请求仍会发出但丢失两个 Option；因此有 Body 且启用映射时必须 fail-closed。
  if (init?.body !== undefined && init.body !== null) {
    if (!strictJson) return undefined;
    throw new Error("Model request body processing requires a JSON text request body.");
  }
  if (request instanceof Request) return request.clone().text();
  return undefined;
}

function parseJsonObject(body: string): JsonObject {
  const parsed: unknown = JSON.parse(body);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Model request body processing requires a JSON object request body.");
  }
  return parsed as JsonObject;
}
