import {
  ReadOutputSchema,
  type ReadImageOutput,
  type ReadVideoOutput,
  type ModelMessageContent,
  type ReadOutput,
  type ReadTextOutput,
} from "@lcode/contracts";
import { formatReadTextOutput } from "./read-text.js";
import { formatReadPdfOutput, formatReadPdfPagesOutput } from "./read-pdf.js";
import { READ_FILE_UNCHANGED_STUB } from "../read-file-state.js";

export function formatReadModelContent(output: unknown): ModelMessageContent {
  const parsed = ReadOutputSchema.safeParse(output);
  if (!parsed.success) {
    return stringifyReadOutputFallback(output);
  }

  return formatReadOutput(parsed.data);
}

// JSX/TSX 的协议名含 react，不能据此推断框架。仅从本次完整读取的清单提取固定标签。
function frameworkHint(output: ReadTextOutput): string {
  if (
    !/(^|[\\/])package\.json$/.test(output.filePath) ||
    output.startLine !== 1 ||
    output.numLines !== output.totalLines ||
    output.truncated ||
    output.truncatedByTokenCap ||
    output.partialViewNotice
  )
    return "";
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(output.content.replace(/^\uFEFF/, ""));
  } catch {
    return "";
  }
  if (!manifest || typeof manifest !== "object") return "";
  const groups = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ];
  const has = (key: string) =>
    groups.some(
      (group) =>
        group &&
        typeof group === "object" &&
        typeof (group as Record<string, unknown>)[key] === "string",
    );
  const tags = [
    ["vue", "@vitejs/plugin-vue", "@vitejs/plugin-vue-jsx", "@vue/cli-service", "vue-loader"].some(
      has,
    ) && "Vue",
    ["nuxt", "nuxt3"].some(has) && "Nuxt",
    ["react", "react-dom", "@vitejs/plugin-react", "@vitejs/plugin-react-swc"].some(has) && "React",
    has("next") && "Next",
  ].filter(Boolean);
  const checks = [];
  if (has("pinia") || has("@pinia/nuxt"))
    checks.push("Pinia: trace defineStore IDs, actions and storeToRefs consumers.");
  if (has("vue-router"))
    checks.push("Vue Router: check named routes, lazy imports, guards and addRoute.");
  if (tags.includes("Nuxt"))
    checks.push(
      "Nuxt: verify auto-imports and aliases against nuxt.config and available .nuxt type declarations.",
    );
  if (!tags.length && !manifest.workspaces && !checks.length) return "";
  const signals = tags.length ? "Package framework signals: " + tags.join(", ") + ". " : "";
  return (
    signals +
    "Check the nearest package, entry imports and build config for this source. JSX/TSX alone cannot identify the framework." +
    (checks.length ? " " + checks.join(" ") : "") +
    "\n"
  );
}

function formatReadOutput(output: ReadOutput): ModelMessageContent {
  switch (output.type) {
    case "text":
      return frameworkHint(output) + formatReadTextOutput(output);
    case "file_unchanged":
      return READ_FILE_UNCHANGED_STUB;
    case "image":
      return formatReadImageOutput(output);
    case "video":
      return formatReadVideoOutput(output);
    case "pdf":
      return formatReadPdfOutput(output);
    case "parts":
      return formatReadPdfPagesOutput(output);
    case "notebook":
      return stringifyReadOutputFallback(output);
  }
}

function formatReadImageOutput(output: ReadImageOutput): ModelMessageContent {
  const imageBlock = {
    type: "image" as const,
    mediaType: output.mimeType,
    dataUrl: `data:${output.mimeType};base64,${output.base64}`,
    source: {
      id: "read-image",
      kind: "inline" as const,
      mimeType: output.mimeType,
      placeholder: "Read image",
      sizeBytes: output.originalSize,
    },
  };
  // 尺寸提示拼进 tool result 会让 provider-visible content 随是否缩放而改变；
  // 图片结果只保留媒体 block，dimensions 继续留在结构化 output 供 UI 和调试使用。
  return [imageBlock];
}

// 与图片同构：tool result 只保留媒体 block；OpenAI 系 provider 由
// tool-result-media-projection 拆成后置 user part（AI SDK tool result 无 video part 变体）。
function formatReadVideoOutput(output: ReadVideoOutput): ModelMessageContent {
  const videoBlock = {
    type: "video" as const,
    mediaType: output.mimeType,
    dataUrl: `data:${output.mimeType};base64,${output.base64}`,
    source: {
      id: "read-video",
      kind: "inline" as const,
      mimeType: output.mimeType,
      placeholder: "Read video",
      sizeBytes: output.originalSize,
    },
  };
  return [videoBlock];
}

function stringifyReadOutputFallback(output: unknown): string {
  if (typeof output === "string") return output;
  return JSON.stringify(output) ?? "";
}
