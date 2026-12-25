import { z } from "zod";
import type { AuthWireProtocol } from "../driver.js";

const nonBlank = z.string().regex(/\S/u);
const name = z.string().regex(/^[a-zA-Z0-9_-]+$/u);
const object = z.record(z.string(), z.unknown());
const callId = z.string().regex(/^\S+$/u);
const base = {
  model: nonBlank,
  stream: z.boolean().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
};
const toolChoice = z.enum(["auto", "none", "required"]).optional();
const definition = {
  name,
  description: z.string().optional(),
  parameters: object,
  strict: z.boolean().optional(),
};

// 一次请求内的临时配对表。已完成的 ID 也要去重，重复或孤立的回执不能证明可移植。
class Exchanges {
  user = false;
  readonly seen = new Set<string>();
  readonly pending = new Set<string>();
  begin(id: string, args?: string) {
    if (!this.user || this.seen.has(id)) return false;
    if (args !== undefined && !object.safeParse(JSON.parse(args)).success) return false;
    this.seen.add(id);
    this.pending.add(id);
    return true;
  }
  done() {
    return this.user && this.pending.size === 0;
  }
}

const inputText = z.strictObject({ type: z.literal("input_text"), text: z.string() });
const outputText = z.strictObject({ type: z.literal("output_text"), text: z.string() });
const message = z.strictObject({
  type: z.literal("message").optional(),
  role: z.enum(["system", "developer", "user", "assistant"]),
  content: z.union([nonBlank, z.array(z.union([inputText, outputText])).min(1)]),
  phase: z.enum(["commentary", "final_answer"]).optional(),
});
const call = z.strictObject({
  type: z.literal("function_call"),
  call_id: callId,
  name,
  arguments: z.string(),
});
const result = z.strictObject({
  type: z.literal("function_call_output"),
  call_id: callId,
  output: z.union([z.string(), z.array(inputText).min(1)]),
});
const localTool = z.strictObject({ type: z.literal("function"), ...definition });

// 必须校验原始请求。prepareResponses 会删除部分引用或改写孤立工具结果，
// 归一化后再判断会把依赖原账号的历史误认为自包含。
const responses = z.strictObject({
  ...base,
  input: z.union([nonBlank, z.array(z.unknown()).min(1)]),
  instructions: z.string().optional(),
  store: z.literal(false).optional(),
  tools: z.array(localTool).optional(),
  tool_choice: toolChoice,
  parallel_tool_calls: z.boolean().optional(),
  service_tier: z.string().optional(),
  max_output_tokens: z.number().int().positive().optional(),
  reasoning: z
    .strictObject({ effort: z.string().optional(), summary: z.string().optional() })
    .optional(),
  text: z
    .strictObject({
      verbosity: z.string().optional(),
      format: z.strictObject({ type: z.literal("text") }).optional(),
    })
    .optional(),
  // include 只请求下一次响应的字段，不能据此放行 input 中已有的私有推理。
  include: z.array(z.literal("reasoning.encrypted_content")).optional(),
});

function portableResponses(raw: unknown): boolean {
  const parsed = responses.safeParse(raw);
  if (!parsed.success) return false;
  const { input } = parsed.data;
  if (typeof input === "string") return true;
  const history = new Exchanges();
  for (const item of input) {
    if (!item || typeof item !== "object") return false;
    const kind = "type" in item ? item.type : undefined;
    if (kind === "function_call") {
      const checked = call.safeParse(item);
      if (!checked.success || !history.begin(checked.data.call_id, checked.data.arguments))
        return false;
    } else if (kind === "function_call_output") {
      const checked = result.safeParse(item);
      if (!checked.success || !history.pending.delete(checked.data.call_id)) return false;
    } else {
      const checked = message.safeParse(item);
      if (!checked.success || history.pending.size) return false;
      const { role, content } = checked.data;
      const type = role === "assistant" ? "output_text" : "input_text";
      if (
        Array.isArray(content) &&
        (!content.every((part) => part.type === type) || !content.some((part) => part.text.trim()))
      )
        return false;
      if (role === "user") history.user = true;
    }
  }
  return history.done();
}

const text = z.strictObject({ type: z.literal("text"), text: nonBlank });
const chatText = z.union([nonBlank, z.array(text).min(1)]);
const chatCall = z.strictObject({
  type: z.literal("function"),
  id: callId,
  function: z.strictObject({ name, arguments: z.string() }),
});
const chatItem = z.discriminatedUnion("role", [
  z.strictObject({ role: z.enum(["system", "developer", "user"]), content: chatText }),
  z.strictObject({
    role: z.literal("assistant"),
    content: chatText.nullish(),
    tool_calls: z.array(chatCall).min(1).optional(),
  }),
  z.strictObject({
    role: z.literal("tool"),
    tool_call_id: callId,
    content: z.union([z.string(), z.array(text).min(1)]),
  }),
]);
const chat = z.strictObject({
  ...base,
  messages: z.array(z.unknown()).min(1),
  store: z.literal(false).optional(),
  service_tier: z.string().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  tools: z
    .array(z.strictObject({ type: z.literal("function"), function: z.strictObject(definition) }))
    .optional(),
  tool_choice: toolChoice,
  parallel_tool_calls: z.boolean().optional(),
  reasoning_effort: z.string().optional(),
  stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
});

function portableChat(raw: unknown): boolean {
  const parsed = chat.safeParse(raw);
  if (!parsed.success) return false;
  const history = new Exchanges();
  for (const item of parsed.data.messages) {
    const checked = chatItem.safeParse(item);
    if (!checked.success) return false;
    const msg = checked.data;
    if (msg.role === "tool") {
      if (!history.pending.delete(msg.tool_call_id)) return false;
      continue;
    }
    if (history.pending.size) return false;
    if (msg.role === "user") history.user = true;
    if (msg.role === "assistant") {
      if (!msg.content && !msg.tool_calls) return false;
      for (const entry of msg.tool_calls ?? [])
        if (!history.begin(entry.id, entry.function.arguments)) return false;
    }
  }
  return history.done();
}

const cache_control = z
  .strictObject({ type: z.literal("ephemeral"), ttl: z.enum(["5m", "1h"]).optional() })
  .optional();
const block = text.extend({ cache_control });
const blocks = z.union([nonBlank, z.array(block).min(1)]);
const use = z.strictObject({
  type: z.literal("tool_use"),
  id: callId,
  name,
  input: object,
  cache_control,
});
const output = z.strictObject({
  type: z.literal("tool_result"),
  tool_use_id: callId,
  content: z.union([z.string(), z.array(block).min(1)]),
  is_error: z.boolean().optional(),
  cache_control,
});
const turn = z.strictObject({
  role: z.enum(["assistant", "user"]),
  content: z.union([nonBlank, z.array(z.discriminatedUnion("type", [block, use, output])).min(1)]),
});
const messages = z.strictObject({
  ...base,
  speed: z.string().optional(),
  system: blocks.optional(),
  messages: z.array(z.unknown()).min(1),
  max_tokens: z.number().int().positive().optional(),
  top_k: z.number().optional(),
  tools: z
    .array(
      z.strictObject({
        name,
        description: z.string().optional(),
        input_schema: object,
        cache_control,
      }),
    )
    .optional(),
  tool_choice: z
    .strictObject({
      type: z.enum(["auto", "any", "none"]),
      disable_parallel_tool_use: z.boolean().optional(),
    })
    .optional(),
  stop_sequences: z.array(z.string()).optional(),
  thinking: z
    .strictObject({
      type: z.enum(["adaptive", "enabled", "disabled"]),
      budget_tokens: z.number().int().positive().optional(),
    })
    .optional(),
  output_config: z.strictObject({ effort: z.string() }).optional(),
});

function portableMessages(raw: unknown): boolean {
  const parsed = messages.safeParse(raw);
  if (!parsed.success) return false;
  const history = new Exchanges();
  for (const item of parsed.data.messages) {
    const checked = turn.safeParse(item);
    if (!checked.success) return false;
    const { role, content } = checked.data;
    if (role === "assistant" && history.pending.size) return false;
    if (typeof content === "string") {
      if (role === "user") history.user = true;
    } else
      for (const part of content) {
        if (part.type === "tool_use") {
          if (role !== "assistant" || !history.begin(part.id)) return false;
        } else if (part.type === "tool_result") {
          if (role !== "user" || !history.pending.delete(part.tool_use_id)) return false;
        } else if (role === "user") history.user = true;
      }
    if (role === "user" && history.pending.size) return false;
  }
  return history.done();
}

export function isPortableModelRequest(protocol: AuthWireProtocol, body: ArrayBuffer): boolean {
  try {
    const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (protocol === "openai-responses") return portableResponses(raw);
    if (protocol === "openai-chat-completions") return portableChat(raw);
    return protocol === "anthropic-messages" && portableMessages(raw);
  } catch {
    // 非法字节或残缺参数不能作为换号依据，解析异常可能含有请求正文。
    return false;
  }
}
