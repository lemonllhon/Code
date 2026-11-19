import type { Model } from "@lcode/contracts";
import { HISTORICAL_SOURCE_AUTHORITY } from "./source-authority.js";

export function formatRuntimeModelContext(model?: Pick<Model, "providerId" | "modelId">): string {
  return [
    model
      ? `Current execution model (routing metadata): ${model.providerId}/${model.modelId}. This is not proof of the provider's underlying model identity.`
      : "Current execution model routing metadata is unavailable; do not infer it from history.",
    HISTORICAL_SOURCE_AUTHORITY,
  ].join("\n");
}
