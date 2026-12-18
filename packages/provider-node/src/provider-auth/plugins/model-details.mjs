import { modelBilling } from "./model-billing.mjs";
const words = (list) =>
  Array.isArray(list)
    ? [
        ...new Set(list.filter((x) => typeof x === "string" && /^[a-z0-9_-]{1,40}$/i.test(x))),
      ].slice(0, 32)
    : [];
export function modelReasoning(model) {
  const declared = model.capabilities?.reasoning ?? model.reasoning;
  return typeof declared === "boolean" ? declared : Object.keys(model.variants ?? {}).length > 0;
}
function variantOptions(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const key of ["reasoningEffort", "effort"])
    if (words([value[key]]).length) out[key] = value[key];
  const t = value.thinking;
  if (t && ["enabled", "disabled", "adaptive"].includes(t.type)) {
    out.thinking = { type: t.type };
    if (Number.isSafeInteger(t.budgetTokens) && t.budgetTokens >= 0)
      out.thinking.budgetTokens = t.budgetTokens;
  }
  const c = value.thinkingConfig;
  if (c && typeof c === "object") {
    const thinking = {};
    if (typeof c.includeThoughts === "boolean") thinking.includeThoughts = c.includeThoughts;
    if (words([c.thinkingLevel]).length) thinking.thinkingLevel = c.thinkingLevel;
    if (Number.isSafeInteger(c.thinkingBudget) && c.thinkingBudget >= -1)
      thinking.thinkingBudget = c.thinkingBudget;
    if (Object.keys(thinking).length) out.thinkingConfig = thinking;
  }
  return out;
}
export function modelDetails(model) {
  const knownModalities = ["text", "image", "video", "audio", "pdf"];
  const previous = Array.isArray(model.modalities?.input)
    ? model.modalities.input.filter((item) => knownModalities.includes(item))
    : undefined;
  const input = model.capabilities?.input;
  // Host 优先读取 modalities；必须在同一投影里应用 SDK 的逐字段禁用事实。
  const modalities =
    input && typeof input === "object"
      ? knownModalities.filter((item) =>
          typeof input[item] === "boolean"
            ? input[item]
            : previous
              ? previous.includes(item)
              : item === "text",
        )
      : previous;
  // 动态目录明确禁用推理时，旧 variants 不得重新打开能力或留下无效档位。
  const variants = Object.entries(modelReasoning(model) ? (model.variants ?? {}) : {})
    .slice(0, 32)
    .flatMap(([id, value]) => {
      const options = variantOptions(value);
      return words([id]).length && Object.keys(options).length ? [{ id, options }] : [];
    });
  const efforts = modelReasoning(model)
    ? words(model.reasoningEfforts ?? variants.map((v) => v.id))
    : [];
  const tiers = words(model.serviceTiers ?? (model.fast === true ? ["default", "priority"] : []));
  const toolCall = model.capabilities?.toolcall ?? model.tool_call;
  const maxContextWindow = model.maxContextWindow ?? model.maxContext;
  return {
    ...(["portable", "account-bound", "provider-session-bound", "unknown"].includes(
      model.routingPortability,
    )
      ? { routingPortability: model.routingPortability }
      : {}),
    ...(modelBilling(model) ? { billing: modelBilling(model) } : {}),
    ...(modalities ? { inputModalities: [...new Set(modalities)] } : {}),
    ...(variants.length ? { reasoningVariants: variants } : {}),
    ...(efforts.length ? { reasoningEfforts: efforts } : {}),
    ...(tiers.length ? { serviceTiers: tiers } : {}),
    ...(typeof toolCall === "boolean" ? { toolCall } : {}),
    ...(Number.isSafeInteger(maxContextWindow) && maxContextWindow > 0 ? { maxContextWindow } : {}),
  };
}
