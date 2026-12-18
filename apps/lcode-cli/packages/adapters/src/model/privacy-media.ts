import type { ModelRequest, ModelMessageContentBlock } from "@lcode/contracts";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared";
import type { PrivacyEngine } from "./privacy-engine.js";
import { redactImageDataUrl } from "./privacy-image-redactor.js";
import type { PrivacyImageOcrEngine } from "./privacy-ocr-os.js";

const MAX_NODES = 40_000;
const MAX_DEPTH = 64;
const MAX_CHARACTERS = 8_000_000;

const ENCODED_MEDIA_RE =
  /data:[^\s,]{0,200}(?:;base64)?,|(?:^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{512,}={0,2}(?![A-Za-z0-9+/])|(?:^|[^a-f0-9])[a-f0-9]{512,}(?![a-f0-9])|%PDF-|UEsDB|JVBERi0/iu;

function createMediaInspector() {
  let nodes = 0;
  let characters = 0;
  const bumpNode = () => {
    if (++nodes > MAX_NODES) throw new Error("Privacy media budget exceeded");
  };
  const inspect = (value: unknown, depth = 0): void => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error("Privacy media budget exceeded");
    if (typeof value === "string") {
      characters += value.length;
      if (characters > MAX_CHARACTERS) throw new Error("Privacy media budget exceeded");
      if (ENCODED_MEDIA_RE.test(value)) {
        throw new Error("Privacy media encoded content blocked; extract local text first");
      }
    } else if (Array.isArray(value)) {
      for (const item of value) inspect(item, depth + 1);
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        inspect(key, depth + 1);
        inspect(item, depth + 1);
      }
    }
  };
  return { bumpNode, inspect };
}

function guideTextForBlock(block: ModelMessageContentBlock): ModelMessageContentBlock {
  const kind =
    block.type === "image"
      ? "image"
      : block.type === "video"
        ? "video"
        : block.type === "resource_link"
          ? "resource"
          : block.type === "file" && block.mediaType === "application/pdf"
            ? "pdf"
            : block.type === "file" && block.mediaType.startsWith("audio/")
              ? "audio"
              : "unknown";
  // 固定文案不复制 MIME、路径、文件名或 URL；不假装已经执行 OCR 或本地工具。
  return {
    type: "text",
    text: `[Privacy: ${kind} omitted. Use an available local extraction tool, inspect the extracted text, then send text only. Media was not inspected.]`,
  };
}

/** 原请求的发送副本门禁。真正 reasoning 的不透明元数据由原 reasoning owner 校验。 */
export function projectPrivacyMedia(
  request: ModelRequest,
  mode: EffectiveProviderExecutionPolicy["privacy"]["media"],
): ModelRequest {
  if (mode === "allow") return request;
  if (mode === "redact") {
    throw new Error("Privacy media redact mode requires async projection");
  }
  const { bumpNode, inspect } = createMediaInspector();
  const content = (block: ModelMessageContentBlock): ModelMessageContentBlock => {
    bumpNode();
    if (block.type === "text" || block.type === "reasoning") {
      inspect(block.text);
      return block;
    }
    if (block.type === "file" && block.text?.trim()) {
      inspect(block.text);
      return { type: "text", text: block.text };
    }
    if (mode === "block") {
      throw new Error("Privacy media blocked; extract local text or explicitly allow media");
    }
    return guideTextForBlock(block);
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

export interface PrivacyMediaProjectionResult {
  request: ModelRequest;
  issuedTokens: string[];
  redactedImages: number;
  unreadImages: number;
  ocrEngine?: string;
}

/** 支持本地 OCR 图片涂黑闭环的异步媒体门禁；allow/block/guide 复用原同步语义。 */
export async function projectPrivacyMediaAsync(
  request: ModelRequest,
  privacy: EffectiveProviderExecutionPolicy["privacy"],
  engine: PrivacyEngine,
  options: { signal?: AbortSignal; ocrEngine?: PrivacyImageOcrEngine } = {},
): Promise<PrivacyMediaProjectionResult> {
  if (privacy.media !== "redact") {
    return {
      request: projectPrivacyMedia(request, privacy.media),
      issuedTokens: [],
      redactedImages: 0,
      unreadImages: 0,
    };
  }
  const unreadAction = privacy.redactUnreadAction ?? "block";
  const { bumpNode, inspect } = createMediaInspector();
  const issuedTokens: string[] = [];
  let redactedImages = 0;
  let unreadImages = 0;
  let ocrEngineName: string | undefined;

  const projectBlock = async (
    block: ModelMessageContentBlock,
  ): Promise<ModelMessageContentBlock> => {
    bumpNode();
    if (block.type === "text" || block.type === "reasoning") {
      inspect(block.text);
      return block;
    }
    if (block.type === "file" && block.text?.trim()) {
      inspect(block.text);
      return { type: "text", text: block.text };
    }
    if (block.type === "image") {
      const outcome = await redactImageDataUrl({
        dataUrl: block.dataUrl,
        mediaType: block.mediaType,
        policy: privacy,
        issueToken: (value, kind) => {
          const token = engine.issueVisualToken(value, kind);
          issuedTokens.push(token);
          return token;
        },
        ocrEngine: options.ocrEngine,
        signal: options.signal,
      });
      if (outcome.engineName && !ocrEngineName) ocrEngineName = outcome.engineName;
      if (outcome.ok) {
        if (outcome.redactedCount > 0) {
          redactedImages++;
          return {
            ...block,
            mediaType: outcome.mediaType,
            dataUrl: outcome.dataUrl,
          };
        }
        return block;
      }
      if (unreadAction === "block") {
        throw new Error(
          `Privacy media blocked: image could not be read locally for redaction (${outcome.unreadReason ?? "unread"})`,
        );
      }
      unreadImages++;
      if (unreadAction === "guide") {
        return {
          type: "text",
          text: "[Privacy: image omitted. Local OCR could not inspect this image. Extract text locally or redact manually before sending.]",
        };
      }
      return block;
    }
    if (unreadAction === "block") {
      throw new Error("Privacy media blocked; extract local text or explicitly allow media");
    }
    if (unreadAction === "guide") {
      return guideTextForBlock(block);
    }
    return block;
  };

  const messages = [];
  for (const message of request.messages) {
    if (typeof message.content === "string") {
      inspect(message.content);
    }
    for (const call of message.toolCalls ?? []) inspect(call.input);
    if (typeof message.content === "string") {
      messages.push(message);
    } else {
      const blocks: ModelMessageContentBlock[] = [];
      for (const block of message.content) {
        blocks.push(await projectBlock(block));
      }
      messages.push({ ...message, content: blocks });
    }
  }
  const tools = request.tools?.map((tool) => {
    inspect(tool);
    return tool;
  });

  return {
    request: { ...request, messages, tools },
    issuedTokens,
    redactedImages,
    unreadImages,
    ...(ocrEngineName ? { ocrEngine: ocrEngineName } : {}),
  };
}
