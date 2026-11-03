import { detectImageMediaType, parseImageDataUrl } from "@lcode/contracts";
import type { RunModelTextRequestOptions } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";

export const GENERATED_IMAGE_TOOL = "image_generation";

export function getGeneratedImage(output: unknown) {
  if (!output || typeof output !== "object" || !("result" in output)) return;
  const encoded = output.result;
  if (typeof encoded !== "string") return;
  const image = parseImageDataUrl(`data:image/png;base64,${encoded}`);
  if (!image) return;
  const contentType = detectImageMediaType(image.data);
  if (!contentType || contentType === "image/gif") return;
  const extension = contentType === "image/jpeg" ? ".jpg" : `.${contentType.slice(6)}`;
  return { content: image.data, contentType, extension };
}

export async function persistGeneratedImages(
  runtime: AgentRuntimeInternal,
  options: RunModelTextRequestOptions,
  callIds: ReadonlySet<string>,
  results: ReadonlyMap<string, unknown>,
): Promise<string[]> {
  const store = runtime.artifactStore;
  if (!store?.writeToolResultBinaryArtifact) return [];
  const images: string[] = [];
  for (const [toolCallId, output] of results) {
    if (!callIds.has(toolCallId)) continue;
    const image = getGeneratedImage(output);
    if (!image) continue;
    options.abortSignal?.throwIfAborted();
    const artifact = await store.writeToolResultBinaryArtifact(
      {
        ...image,
        sessionId: runtime.sessionId,
        turnId: options.traceContext.turnId,
        toolCallId,
        toolName: GENERATED_IMAGE_TOOL,
        retention: "session",
        trace: options.traceContext,
      },
      { signal: options.abortSignal },
    );
    options.abortSignal?.throwIfAborted();
    images.push(`![Image](${artifact.uri})`);
  }
  return images;
}
