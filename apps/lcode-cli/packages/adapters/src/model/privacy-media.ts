import type { ModelRequest, ModelMessageContentBlock } from "@lcode/contracts";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared";
const MAX_NODES = 40_000;
const MAX_DEPTH = 64;
const MAX_CHARACTERS = 8_000_000;

/** 原请求的发送副本门禁。真正 reasoning 的不透明元数据由原 reasoning owner 校验。 */
export function projectPrivacyMedia(
  request: ModelRequest,
  mode: EffectiveProviderExecutionPolicy["privacy"]["media"],
): ModelRequest {
  if (mode === "allow") return request;
  let nodes = 0,
    characters = 0;
  const inspect = (value: unknown, depth = 0): void => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error("Privacy media budget exceeded");
    if (typeof value === "string") {
      characters += value.length;
      if (characters > MAX_CHARACTERS) throw new Error("Privacy media budget exceeded");
      if (
        /data:[^\s,]{0,200}(?:;base64)?,|(?:^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{512,}={0,2}(?![A-Za-z0-9+/])|(?:^|[^a-f0-9])[a-f0-9]{512,}(?![a-f0-9])|%PDF-|UEsDB|JVBERi0/iu.test(
          value,
        )
      )
        throw new Error("Privacy media encoded content blocked; extract local text first");
    } else if (Array.isArray(value)) for (const item of value) inspect(item, depth + 1);
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value)) {
        inspect(key, depth + 1);
        inspect(item, depth + 1);
      }
  };
  const content = (block: ModelMessageContentBlock): ModelMessageContentBlock => {
    if (++nodes > MAX_NODES) throw new Error("Privacy media budget exceeded");
    if (block.type === "text" || block.type === "reasoning") {
      inspect(block.text);
      return block;
    }
    if (block.type === "file" && block.text?.trim()) {
      inspect(block.text);
      return { type: "text", text: block.text };
    }
    if (mode === "block")
      throw new Error("Privacy media blocked; extract local text or explicitly allow media");
    const kind =
      block.type === "image"
        ? "image"
        : block.type === "video"
          ? "video"
          : block.type === "resource_link"
            ? "resource"
            : block.mediaType === "application/pdf"
              ? "pdf"
              : block.mediaType.startsWith("audio/")
                ? "audio"
                : "unknown";
    // 固定文案不复制 MIME、路径、文件名或 URL；不假装已经执行 OCR 或本地工具。
    return {
      type: "text",
      text: `[Privacy: ${kind} omitted. Use an available local extraction tool, inspect the extracted text, then send text only. Media was not inspected.]`,
    };
  };
  return {
    ...request,
    messages: request.messages.map((message) => {
      if (typeof message.content === "string") inspect(message.content);
      for (const call of message.toolCalls ?? []) inspect(call.input);
      return {
        ...message,
        content:
          typeof message.content === "string" ? message.content : message.content.map(content),
      };
    }),
    tools: request.tools?.map((tool) => {
      inspect(tool);
      return tool;
    }),
  };
}
