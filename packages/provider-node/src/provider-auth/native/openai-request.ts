import { digest, list, record, text, type Json } from "./common.js";
import { prepareToolSchemas } from "./tool-schema.js";
type OpenAIChannel = "codex" | "chatgpt-api";
const CODEX_SPEED_TIERS = new Set(["fast", "priority", "ultrafast", "flex"]);
export function prepareResponses(
  incoming: Json,
  channel: OpenAIChannel,
  instructions = "",
  requestSessionKey?: string,
): Json {
  const body = structuredClone(incoming);
  const dropped = [
    "max_output_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "previous_response_id",
    "user",
    "safety_identifier",
  ];
  if (channel === "chatgpt-api")
    dropped.push(
      "background",
      "conversation",
      "max_tool_calls",
      "metadata",
      "moderation",
      "multi_agent",
      "prompt",
      "prompt_cache_retention",
      "top_logprobs",
      "truncation",
    );
  for (const key of dropped) delete body[key];
  let input =
    typeof body.input === "string"
      ? [{ type: "message", role: "user", content: [{ type: "input_text", text: body.input }] }]
      : list(body.input).map((item) => {
          const value = { ...record(item) };
          return value.role === "system" ? { ...value, role: "developer" } : value;
        });
  const ownInstructions = text(body.instructions);
  // 供应商会拒绝过长的历史调用 ID。请求副本的调用与结果一起映射，本地历史和工具参数继续保留。
  for (const item of input)
    if (typeof item.call_id === "string" && item.call_id.length > 64)
      item.call_id = digest(item.call_id.trim());
  if (channel === "codex") input = codexInput(input);
  if (channel === "codex" && instructions) {
    if (ownInstructions && ownInstructions.split("\n")[0] !== instructions.split("\n")[0])
      input.unshift({
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: body.instructions }],
      });
    body.instructions =
      ownInstructions && ownInstructions.split("\n")[0] === instructions.split("\n")[0]
        ? ownInstructions
        : instructions;
  }
  body.input = input;
  body.store = false;
  body.stream = true;
  // 根因：仅按首条 user 消息计算 prompt_cache_key 会在跨轮剥离/注入瞬态召回或发生压缩后漂移，且同工作区静态前缀易跨会话碰撞。
  // 修复依据：存在 Host 作用域 requestSessionKey 时优先派生稳定会话级哈希，缺省时回退原内容指纹以兼容独立调用。
  const scopedSessionKey = text(requestSessionKey).trim();
  body.prompt_cache_key ??= scopedSessionKey
    ? digest(JSON.stringify([channel, scopedSessionKey]))
    : digest(
        JSON.stringify([
          ownInstructions,
          input.slice(
            0,
            Math.max(
              0,
              input.findIndex((item) => item.role === "user"),
            ) + 1,
          ),
        ]),
      );
  if (channel === "codex") {
    // 官方 fast 与 priority 都是有效加速参数；旧白名单漏掉 fast，导致选了快速却按默认处理。
    if (!CODEX_SPEED_TIERS.has(text(body.service_tier))) delete body.service_tier;
    // 根因：maxTurns 收口步保留 tools 前缀并显式下发 tool_choice="none" 以禁调工具同时命中 KV-Cache；此前无条件覆写为 "auto" 会抹掉禁调语义。
    // 修复依据：显式 "none" 原样透传，缺省或其它不受支持值维持归一化为 "auto" 以兼容 Codex 后端校验。
    body.tool_choice = body.tool_choice === "none" ? "none" : "auto";
    body.parallel_tool_calls ??= true;
    body.text ??= { verbosity: "medium" };
    if (input.some((item) => item.type === "web_search_call")) {
      const additional = input.find((item) => item.type === "additional_tools");
      const target = additional || body;
      if (!list(target.tools).some((item) => text(record(item).type).startsWith("web_search")))
        target.tools = [...list(target.tools), { type: "web_search", external_web_access: false }];
    }
  }
  if (channel === "chatgpt-api") {
    const hosted = [
      "image_generation",
      "file_search",
      "code_interpreter",
      "computer_use",
      "computer_use_preview",
      "computer",
      "mcp",
      "tool_search",
    ];
    const ownTools = (tools: unknown) =>
      list(tools).filter((item) => !hosted.includes(text(record(item).type)));
    for (const item of input)
      if (item.type === "additional_tools") item.tools = ownTools(item.tools);
    if (Array.isArray(body.tools)) {
      body.tools = ownTools(body.tools);
      if (!list(body.tools).length) {
        delete body.tools;
        delete body.tool_choice;
      }
    }
  }
  if (body.reasoning) {
    const reasoning = record(body.reasoning);
    if (reasoning.effort === "ultra") reasoning.effort = "max";
    // 原因：Codex 后端对 persistent 档位需映射为 disabled 避免 400（参考上游 abf64d513）。
    if (reasoning.effort === "persistent") reasoning.effort = "disabled";
    if (reasoning.effort !== "none") {
      reasoning.summary ??= "auto";
      body.include = [...new Set([...list(body.include), "reasoning.encrypted_content"])];
    } else if (channel === "codex") delete body.include;
  } else if (channel === "codex")
    body.include = [...new Set([...list(body.include), "reasoning.encrypted_content"])];
  // Responses 函数工具要求 object 根；不改工具名、调用参数或历史内容。
  const normalized = prepareToolSchemas(body, "openai-responses", { objectRoots: true });
  normalized.input = list(normalized.input).map((value) => {
    const item = record(value);
    return item.type === "additional_tools"
      ? prepareToolSchemas(item, "openai-responses", { objectRoots: true })
      : value;
  });
  return normalized;
}

function codexInput(input: Json[]): Json[] {
  const calls = new Map<string, string>();
  const outputs: Record<string, string> = {
    function_call: "function_call_output",
    custom_tool_call: "custom_tool_call_output",
    local_shell_call: "local_shell_call_output",
  };
  for (const item of input) {
    if (outputs[text(item.type)]) calls.set(text(item.call_id).trim(), outputs[text(item.type)]!);
  }
  return input
    .filter((item) => item.type !== "item_reference")
    .map((item) => {
      const type = text(item.type),
        id = text(item.call_id).trim();
      delete item.id;
      // 回放的完成状态属于上次响应，ChatGPT 会拒绝把它当作新输入；不修改原始历史。
      delete item.status;
      if (["function_call_output", "custom_tool_call_output"].includes(type) && !id) return item;
      if (
        Object.values(outputs).includes(type) &&
        calls.get(id) !== type &&
        !(type === "function_call_output" && calls.get(id) === "local_shell_call_output")
      ) {
        const result = typeof item.output === "string" ? item.output : JSON.stringify(item.output);
        return {
          type: "message",
          role: "assistant",
          content: `[Previous ${text(item.name) || "tool"} result; call_id=${id || "unknown"}]: ${(result || "").slice(0, 16000)}`,
        };
      }
      return item;
    });
}

/** 保留非流式 Responses SSE `response.failed` / `error` 的真实错误体、HTTP 状态与等待头。 */
export function buildOpenAiNonStreamFailureResponse(frame: Json): Response {
  const respError = record(record(frame.response).error);
  const directError = record(frame.error);
  const err = Object.keys(respError).length ? respError : directError;
  const code = text(err.code) || text(frame.code);
  const type = text(err.type) || "upstream_error";
  const message = text(err.message) || text(frame.message) || "ChatGPT response failed";
  const headersBag = record(Object.keys(record(err.headers)).length ? err.headers : frame.headers);
  const responseHeaders = new Headers();
  for (const [k, v] of Object.entries(headersBag)) {
    const lower = k.toLowerCase();
    if (
      (lower === "retry-after" || lower === "retry-after-ms") &&
      (typeof v === "string" || (typeof v === "number" && Number.isFinite(v)))
    ) {
      responseHeaders.set(lower, String(v));
    }
  }
  const lowerCode = code.toLowerCase();
  const lowerType = type.toLowerCase();
  const status =
    lowerCode.includes("rate_limit") || lowerCode.includes("usage_limit")
      ? 429
      : lowerCode.includes("overloaded") || lowerType.includes("overloaded")
        ? 529
        : lowerCode.includes("context_length") ||
            lowerCode.includes("invalid_encrypted") ||
            lowerType === "invalid_request_error"
          ? 400
          : 502;
  const payload: Json = {
    type,
    message,
    ...(code ? { code } : {}),
    ...(err.param !== undefined ? { param: err.param } : {}),
    ...(Object.keys(headersBag).length ? { headers: headersBag } : {}),
  };
  return Response.json({ error: payload }, { status, headers: responseHeaders });
}
