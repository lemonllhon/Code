import { AsyncLocalStorage } from "node:async_hooks";
import {
  nativeCompactionWindowSchema,
  type NativeCompactionCapability,
  type NativeCompactionWindow,
} from "@lcode/contracts";
import { nativeScopeHash } from "./native-compaction-scope.js";
import { assertModelRequestBytes } from "./request-byte-budget.js";

const MAX_WINDOW_BYTES = 8_000_000;
const ANTHROPIC_COMPACT_BETA = "compact-2026-09-04";
export interface NativeWireOperation {
  create?: NativeCompactionCapability;
  continuation?: { window: NativeCompactionWindow; marker: string };
  result?: { window: NativeCompactionWindow; summary?: string };
  invalidWindow?: boolean;
}
const operations = new AsyncLocalStorage<NativeWireOperation>();
export function runNativeWire<T>(operation: NativeWireOperation, work: () => T): T {
  return operations.run(operation, work);
}
export function streamNativeWire<T>(
  operation: NativeWireOperation,
  source: () => AsyncIterable<T>,
): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = operations.run(operation, () => source()[Symbol.asyncIterator]());
      return {
        next: () => operations.run(operation, () => iterator.next()),
        return: () =>
          operations.run(operation, () =>
            iterator.return ? iterator.return() : Promise.resolve({ done: true, value: undefined }),
          ),
        throw: (error) =>
          operations.run(operation, () =>
            iterator.throw ? iterator.throw(error) : Promise.reject(error),
          ),
      };
    },
  };
}

/** Transforms the single admitted Runner request; does not send an extra request. */
export function createNativeCompactionFetch(
  fetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const operation = operations.getStore();
    if (!operation?.create && !operation?.continuation) return fetch(input, init);
    if (typeof init?.body !== "string")
      throw new Error("Native compaction requires a JSON model request");
    assertModelRequestBytes(init.body);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const capability = operation.create;
    const protocol = capability?.protocol ?? operation.continuation!.window.protocol;
    const headers = new Headers(init.headers);
    headers.delete("content-length");
    const url = new URL(input instanceof Request ? input.url : String(input));
    const expectedPath = protocol === "openai-responses" ? "/v1/responses" : "/v1/messages";
    const expectedHost = protocol === "openai-responses" ? "api.openai.com" : "api.anthropic.com";
    if (url.protocol !== "https:" || url.hostname !== expectedHost || url.pathname !== expectedPath)
      throw new Error("Native compaction endpoint scope changed");
    if (protocol === "anthropic-messages") {
      const betas = new Set((headers.get("anthropic-beta") ?? "").split(",").filter(Boolean));
      betas.add(ANTHROPIC_COMPACT_BETA);
      headers.set("anthropic-beta", [...betas].join(","));
    }
    const shapeHash = nativeScopeHash([body.system, body.tools, body.thinking, body.instructions]);
    if (operation.continuation) applyNativeContinuation(body, operation.continuation, shapeHash);
    if (!capability) return fetch(input, { ...init, headers, body: JSON.stringify(body) });
    if (capability.status !== "supported" || !capability.scopeKey)
      throw new Error("Unverified native compaction capability");
    if (capability.modelId && capability.modelId !== body.model)
      throw new Error("Native compaction model scope changed");
    const outgoing =
      protocol === "openai-responses"
        ? {
            model: body.model,
            input: body.input,
            ...(body.instructions ? { instructions: body.instructions } : {}),
          }
        : { ...body, stream: false, compaction: { type: "summarize" } };
    if (protocol === "openai-responses") url.pathname += "/compact";
    if (protocol === "anthropic-messages") {
      const compactBody = outgoing as Record<string, unknown>;
      delete compactBody.context_management;
      delete compactBody.stop_sequences;
      if (
        compactBody.tool_choice &&
        typeof compactBody.tool_choice === "object" &&
        ["any", "tool"].includes(String((compactBody.tool_choice as { type?: string }).type))
      )
        delete compactBody.tool_choice;
      if (compactBody.output_config && typeof compactBody.output_config === "object") {
        const output = { ...(compactBody.output_config as Record<string, unknown>) };
        delete output.format;
        compactBody.output_config = output;
      }
    }
    const response = await fetch(url, { ...init, headers, body: JSON.stringify(outgoing) });
    if (!response.ok) return response;
    const raw = await readBoundedJson(response);
    try {
      if (raw.status === "incomplete" || raw.status === "failed")
        throw new Error("Incomplete native compaction response");
      const items = protocol === "openai-responses" ? raw.output : raw.content;
      if (
        !Array.isArray(items) ||
        items.length === 0 ||
        !items.some((item) => item?.type === "compaction")
      )
        throw new Error("Native compaction returned no complete compaction window");
      if (
        protocol === "anthropic-messages" &&
        (raw.stop_reason !== "compaction" ||
          items.some(
            (item) =>
              item.type !== "compaction" ||
              typeof item.signature !== "string" ||
              !item.signature ||
              typeof item.content !== "string" ||
              !item.content,
          ))
      )
        throw new Error("Native compaction returned an incomplete signed block");
      if (
        protocol === "openai-responses" &&
        items.some(
          (item) =>
            item.type === "compaction" &&
            (typeof item.encrypted_content !== "string" || !item.encrypted_content),
        )
      )
        throw new Error("Native compaction returned an incomplete encrypted item");
      const window = nativeCompactionWindowSchema.parse({
        protocol,
        version: 1,
        scopeKey: capability.scopeKey,
        modelId: String(body.model),
        payload: JSON.stringify(items),
        requestShapeHash: shapeHash,
      });
      const summary =
        protocol === "anthropic-messages"
          ? items.map((item) => item.content).join("\n")
          : undefined;
      operation.result = { window, summary };
    } catch (error) {
      if (!raw.usage) throw error;
      // 原因：校验失败的 200 也可能计费；先让原 Runner 结算已上报 usage，再拒绝候选。
      operation.invalidWindow = true;
    }
    // The SDK still performs its original normalization and physical usage accounting.
    const text = "Context compacted";
    const projected =
      protocol === "openai-responses"
        ? {
            id: raw.id ?? "resp_compact",
            created_at: raw.created_at ?? Math.floor(Date.now() / 1000),
            model: body.model,
            status: "completed",
            output: [
              {
                type: "message",
                id: "msg_compact",
                role: "assistant",
                content: [{ type: "output_text", text, annotations: [] }],
              },
            ],
            usage: raw.usage,
          }
        : {
            id: raw.id ?? "msg_compact",
            type: "message",
            role: "assistant",
            model: body.model,
            content: [{ type: "text", text }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: raw.usage,
          };
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("content-type", "application/json");
    responseHeaders.delete("content-length");
    responseHeaders.delete("content-encoding");
    return new Response(JSON.stringify(projected), {
      status: response.status,
      headers: responseHeaders,
    });
  };
}

function applyNativeContinuation(
  body: Record<string, unknown>,
  context: NonNullable<NativeWireOperation["continuation"]>,
  shapeHash: string,
) {
  const window = nativeCompactionWindowSchema.parse(context.window);
  const key = window.protocol === "openai-responses" ? "input" : "messages";
  const messages = body[key];
  if (!Array.isArray(messages))
    throw new Error("Native compaction continuation has no message window");
  const matches = messages.flatMap((message, index) =>
    containsMarker(message, context.marker) ? [index] : [],
  );
  if (matches.length !== 1) throw new Error("Native compaction continuation marker is stale");
  const index = matches[0]!;
  const prefix = messages.slice(0, index);
  const items = JSON.parse(window.payload);
  if (!Array.isArray(items)) throw new Error("Invalid native compaction window");
  let tail = messages.slice(index + 1);
  if (window.modelId !== body.model && body.model !== undefined)
    throw new Error("Native compaction model scope changed");
  if (
    window.protocol === "anthropic-messages" &&
    (shapeHash !== window.requestShapeHash || prefix.length > 0)
  ) {
    // 原因：保留 thinking 的签名依赖原 system/tools；定义变化后不得重放旧签名块。
    tail = tail.map((message) =>
      !Array.isArray(message.content)
        ? message
        : {
            ...message,
            content: message.content.filter(
              (part: { type?: string }) =>
                part.type !== "thinking" && part.type !== "redacted_thinking",
            ),
          },
    );
  }
  body[key] =
    window.protocol === "openai-responses"
      ? [...items, ...prefix, ...tail]
      : [{ role: "assistant", content: items }, ...prefix, ...tail];
}
function containsMarker(message: { content?: unknown }, marker: string): boolean {
  return (
    message.content === marker ||
    (Array.isArray(message.content) && message.content.some((part) => part.text === marker))
  );
}
async function readBoundedJson(response: Response): Promise<Record<string, any>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty native compaction response");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > MAX_WINDOW_BYTES) throw new Error("Native compaction response exceeded limit");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid native compaction response");
  return raw;
}
