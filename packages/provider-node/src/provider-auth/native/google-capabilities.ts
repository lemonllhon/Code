import type { AuthModel } from "../driver.js";
import { catalogMetadata, reasoningVariants } from "./catalog-metadata.js";
import { record, type Json } from "./common.js";

/** 目录与 wire 共用合法档位，避免 UI 的 minimal 实际被发送成 high。 */
export function googleThinkingLevels(id: string): readonly string[] {
  if (Number(/^gemini-(\d+)/u.exec(id)?.[1]) >= 4) return ["low", "medium", "high"];
  if (/^gemini-3\.1-flash(?:-lite)?-image(?:-|$)/u.test(id)) return ["minimal", "high"];
  if (/^gemini-3\.[78]-flash(?:-|$)/u.test(id)) return ["low", "medium", "high"];
  if (/^gemini-(?:3|pro-agent)/u.test(id))
    return id.includes("flash") ? ["minimal", "low", "medium", "high"] : ["low", "high"];
  return [];
}

export function googleMetadata(id: string, catalog: Json): Partial<AuthModel> {
  const publicModels = record(record(catalog.google).models);
  const raw = record(
    publicModels[id] || publicModels[id.replace(/-preview$/u, "")] || publicModels[id + "-preview"],
  );
  const found = catalogMetadata(raw);
  if (googleThinkingLevels(id).length)
    return {
      ...found,
      reasoning: true,
      reasoningVariants: reasoningVariants(googleThinkingLevels(id)),
    };
  if (id.startsWith("gemini-2.5"))
    return {
      ...found,
      reasoning: true,
      reasoningVariants: reasoningVariants(
        id.includes("pro") ? ["low", "medium", "high"] : ["off", "low", "medium", "high"],
        true,
      ),
    };
  return found;
}
