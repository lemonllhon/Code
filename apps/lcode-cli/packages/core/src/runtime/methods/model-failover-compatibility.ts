import type { Model, ModelSelection } from "@lcode/contracts";
import type { ExecutionFailoverReasonCode } from "@lcode/shared/lcode-protocol-v4";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";

export function findModelTargetIncompatibility(input: {
  currentModel: Pick<Model, "properties">;
  entries: readonly (RuntimeMessageEntry | undefined)[];
  model: Model;
  reasonCode?: ExecutionFailoverReasonCode;
  selection: ModelSelection;
}): string | undefined {
  const { currentModel, entries, model, reasonCode, selection } = input;
  if (model.providerId !== selection.providerId || model.modelId !== selection.modelId) {
    return "target.identity_mismatch";
  }
  if (
    selection.options?.reasoningLevel !== undefined &&
    model.options.reasoningLevel !== selection.options.reasoningLevel
  ) {
    return "target.reasoning_level_unsupported";
  }
  if (selection.options?.speed !== undefined && model.options.speed !== selection.options.speed) {
    return "target.speed_unsupported";
  }
  if (currentModel.properties.supportsToolCall && !model.properties.supportsToolCall) {
    return "target.tools_unsupported";
  }
  if (model.properties.contextWindow < currentModel.properties.contextWindow) {
    return "target.context_capacity_lower";
  }
  const requiredInput = requiredInputCapabilities(entries);
  if (
    (requiredInput.image && !model.properties.inputFormat.supportsImage) ||
    (requiredInput.video && !model.properties.inputFormat.supportsVideo) ||
    (requiredInput.audio && !model.properties.inputFormat.supportsAudio) ||
    (requiredInput.pdf && !model.properties.inputFormat.supportsPdf)
  ) {
    return "target.input_unsupported";
  }
  if (
    reasonCode === "provider.context_capacity" &&
    model.properties.contextWindow <= currentModel.properties.contextWindow
  ) {
    return "target.context_not_larger";
  }
  return undefined;
}

function requiredInputCapabilities(entries: readonly (RuntimeMessageEntry | undefined)[]): {
  audio: boolean;
  image: boolean;
  pdf: boolean;
  video: boolean;
} {
  const required = { audio: false, image: false, pdf: false, video: false };
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.kind === "attachment" || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content) {
      if (!block || typeof block !== "object" || !("type" in block)) continue;
      if (block.type === "image") required.image = true;
      if (block.type === "video") required.video = true;
      if (block.type === "file") {
        const mediaType = block.mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
        if (mediaType === "application/pdf") required.pdf = true;
        if (mediaType.startsWith("audio/")) required.audio = true;
        if (mediaType.startsWith("image/")) required.image = true;
        if (mediaType.startsWith("video/")) required.video = true;
      }
    }
  }
  return required;
}

export function sameExecutionModelSelection(
  left: ModelSelection | undefined,
  right: ModelSelection,
): boolean {
  return (
    left?.providerId === right.providerId &&
    left.modelId === right.modelId &&
    left.options?.reasoningLevel === right.options?.reasoningLevel &&
    left.options?.speed === right.options?.speed
  );
}

export function modelSelectionFromModel(model: Model): ModelSelection {
  const reasoningLevel = model.options.reasoningLevel;
  const speed = model.options.speed;
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    ...(reasoningLevel || speed
      ? {
          options: {
            ...(reasoningLevel ? { reasoningLevel } : {}),
            ...(speed ? { speed } : {}),
          },
        }
      : {}),
  };
}
