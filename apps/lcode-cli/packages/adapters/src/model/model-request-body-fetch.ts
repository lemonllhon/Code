import type {
  CompiledModelOptionMaps,
  JsonObject,
  JsonValue,
  ModelOptionValues,
} from "@lcode/model-option-map";

type ProviderFetch = typeof globalThis.fetch;

export interface RawRequestBodyCapture {
  body?: JsonObject;
}

export function createModelRequestBodyFetch(input: {
  readonly capture?: RawRequestBodyCapture;
  readonly fetch: ProviderFetch;
  readonly optionMap?: { maps: CompiledModelOptionMaps; values: ModelOptionValues };
  readonly explicitResponsesMessageType: boolean;
}): ProviderFetch {
  return async (request, init) => {
    const bodyText = await readRequestBody(request, init);
    if (bodyText === undefined) return input.fetch(request, init);
    const body = parseJsonObject(bodyText);
    const mapped = input.optionMap?.maps.apply(body, input.optionMap.values) ?? body;
    const outgoing = input.explicitResponsesMessageType ? addResponsesMessageTypes(mapped) : mapped;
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
): Promise<string | undefined> {
  if (typeof init?.body === "string") return init.body;
  // Option Map 是 reasoning/max-output 的唯一请求字段权威。若 SDK 改成非文本 Body 却静默
  // 跳过 Patch，请求仍会发出但丢失两个 Option；因此有 Body 时必须 fail-closed。
  if (init?.body !== undefined && init.body !== null) {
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
