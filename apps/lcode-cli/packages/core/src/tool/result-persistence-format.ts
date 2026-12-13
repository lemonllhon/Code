import { unpinV8SlicedString } from "./distiller/unpin-string.js";

const PERSISTED_OUTPUT_OPEN_TAG = "<persisted-output>";
const PERSISTED_OUTPUT_CLOSE_TAG = "</persisted-output>";
// Artifact strategy uses resultBudget as the persistence trigger; once persisted, this independent
// preview budget controls the provider-visible <persisted-output> snippet.
const PERSISTED_OUTPUT_PREVIEW_CHARS = 2_000;

interface PersistedOutputEnvelopeInput {
  content: string;
  formatBytes: (bytes: number) => string;
  originalBytes: number;
  persistedPath: string;
  previewChars: number;
  direction?: "head" | "tail";
}

export function formatGenericPersistedOutputContent(input: {
  content: string;
  originalBytes: number;
  persistedPath: string;
}): string {
  return formatPersistedOutputEnvelope({
    content: input.content,
    formatBytes: formatDecimalBytes,
    originalBytes: input.originalBytes,
    persistedPath: input.persistedPath,
    previewChars: PERSISTED_OUTPUT_PREVIEW_CHARS,
  });
}

export function formatPersistedOutputEnvelope(input: PersistedOutputEnvelopeInput): string {
  const tail = input.direction === "tail";
  const preview = tail
    ? previewLastChars(input.content, input.previewChars)
    : previewFirstChars(input.content, input.previewChars);
  const detachedPreview = unpinV8SlicedString(preview.preview, input.content.length);
  return [
    PERSISTED_OUTPUT_OPEN_TAG,
    `Output too large (${input.formatBytes(input.originalBytes)}). Full output saved to: ${input.persistedPath}`,
    "",
    `Preview (${tail ? "last" : "first"} ${input.formatBytes(input.previewChars)}):`,
    tail && preview.hasMore ? "..." : undefined,
    detachedPreview,
    !tail && preview.hasMore ? "..." : undefined,
    PERSISTED_OUTPUT_CLOSE_TAG,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function previewLastChars(content: string, maxChars: number) {
  if (content.length <= maxChars) return { preview: content, hasMore: false };
  const tail = content.slice(-maxChars);
  const newline = tail.indexOf("\n");
  return {
    preview: newline >= 0 && newline < maxChars / 2 ? tail.slice(newline + 1) : tail,
    hasMore: true,
  };
}

export function isPersistedOutputContent(content: string): boolean {
  return (
    content.startsWith(PERSISTED_OUTPUT_OPEN_TAG) && content.includes(PERSISTED_OUTPUT_CLOSE_TAG)
  );
}

function previewFirstChars(
  content: string,
  maxChars: number,
): { preview: string; hasMore: boolean } {
  if (content.length <= maxChars) return { preview: content, hasMore: false };

  const newlineIndex = content.slice(0, maxChars).lastIndexOf("\n");
  const endIndex = newlineIndex > maxChars * 0.5 ? newlineIndex : maxChars;
  return {
    preview: content.slice(0, endIndex),
    hasMore: true,
  };
}

function formatDecimalBytes(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes < 1_000_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${Math.round(bytes / 1_000_000_000)} GB`;
}
