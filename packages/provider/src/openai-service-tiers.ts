import { ModelConfig, type SpeedOptionSpecConfigInput } from "./config/model-config.js";

const OPENAI_EXTRA_SPEED_TIERS = new Set(["fast", "priority", "ultrafast", "flex"]);

/** Only accept known service tier values. Keep the first advertised spelling for Fast. */
export function readOpenAIServiceTiers(...fields: unknown[]): readonly string[] {
  const tiers = new Map<string, string>();
  for (const field of fields) {
    if (!Array.isArray(field)) continue;
    for (const item of field) {
      const id: unknown = typeof item === "string" ? item : item?.id;
      if (typeof id !== "string" || !OPENAI_EXTRA_SPEED_TIERS.has(id)) continue;
      const key = id === "priority" ? "fast" : id;
      if (!tiers.has(key)) tiers.set(key, id);
    }
  }
  return [...tiers.values()];
}

export function createOpenAICatalogSpeedSpec(
  values: readonly string[],
  sendExplicitDefault: boolean,
): SpeedOptionSpecConfigInput {
  const tiers = readOpenAIServiceTiers(values);
  // 明确声明无额外档位时保留默认能力，防止兼容配置把快速档加回来。
  if (!tiers.length) return { values: ["default"], defaultValue: "default", map: "{}" };
  return {
    values: ["default", ...tiers],
    defaultValue: "default",
    map: tiers.reduceRight(
      (tail, tier) =>
        `speed == ${JSON.stringify(tier)} ? ${JSON.stringify({ service_tier: tier })} : ${tail}`,
      JSON.stringify({ service_tier: sendExplicitDefault ? "default" : null }),
    ),
  };
}

export function catalogModelEnablePatch(
  enabled: boolean,
  serviceTiers?: readonly string[],
): ModelConfig {
  const speed = enabled && serviceTiers && createOpenAICatalogSpeedSpec(serviceTiers, true);
  return ModelConfig.fromData({ enabled, ...(speed ? { optionSpecs: { speed } } : {}) });
}

export function preserveModelCatalogSpeed(
  previous: ModelConfig | undefined,
  next: ModelConfig,
): ModelConfig {
  const speed = previous?.optionSpecs?.speed;
  return speed && next.optionSpecs?.speed === undefined
    ? next.overlay(ModelConfig.fromData({ optionSpecs: { speed: speed.toJSON() } }))
    : next;
}
