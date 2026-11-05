import type { AuthModel } from "../driver.js";
import { catalogMetadata, reasoningVariants } from "./catalog-metadata.js";
import { record, text, type Json } from "./common.js";

/** 目录与 wire 共用合法档位，避免 UI 的 minimal 实际被发送成 high。 */
export function googleThinkingLevels(id: string): readonly string[] {
  if (Number(/^gemini-(\d+)/u.exec(id)?.[1]) >= 4) return ["low", "medium", "high"];
  if (/^gemini-3\.1-flash(?:-lite)?-image(?:-|$)/u.test(id)) return ["minimal", "high"];
  if (/^gemini-3\.[78]-flash(?:-|$)/u.test(id)) return ["low", "medium", "high"];
  if (/^gemini-(?:3|pro-agent)/u.test(id))
    return id.includes("flash") ? ["minimal", "low", "medium", "high"] : ["low", "high"];
  return [];
}

const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/gu, "");
const nameFamily = (value: string) => split(value.replace(/ \([^)]+\)$/u, ""))[0];

export function normalizeGoogleModelNames(entries: readonly [string, unknown][], catalog: Json) {
  const spelled = new Set(
    entries.flatMap(([id, value]) => {
      const name = text(record(value).displayName);
      return name && compact(nameFamily(name)) === compact(nameFamily(id)) ? [name] : [];
    }),
  );
  const known = record(record(catalog.google).models);
  return new Map(
    entries.map<[string, string]>(([id, value]) => {
      const raw = record(value);
      const name = text(raw.displayName);
      const enumName = text(raw.model).replace(/^MODEL_(?:GOOGLE_)?/u, "");
      if (
        !name ||
        compact(nameFamily(name)) === compact(nameFamily(id)) ||
        (!spelled.has(name) && compact(enumName) !== compact(id))
      )
        return [id, name];
      // Google 会给退役的 2.5 ID 写入 3.5 名称；只在目录/enum 证明冲突时纠正。
      const fallback = id.startsWith("gemini-")
        ? "Gemini " +
          id
            .slice(7)
            .split("-")
            .map((word) => word[0]!.toUpperCase() + word.slice(1))
            .join(" ")
        : id;
      return [id, text(record(known[id]).name) || fallback];
    }),
  );
}

export function googleMetadata(
  id: string,
  channel: "gemini" | "antigravity",
  catalog: Json,
): Partial<AuthModel> {
  const publicModels = record(record(catalog.google).models);
  const key = id.replace(/-thinking$/u, "");
  const familyModels = id.startsWith("claude-")
    ? record(record(catalog.anthropic).models)
    : id.startsWith("gpt-oss")
      ? record(record(catalog.openai).models)
      : {};
  const raw = record(
    publicModels[id] ||
      publicModels[id.replace(/-preview$/u, "")] ||
      publicModels[id + "-preview"] ||
      familyModels[key],
  );
  const found = catalogMetadata(raw);
  // AG每个模型的窗口以上游目录为准，不能借Anthropic直连的1M覆盖AG的250k。
  if (channel === "antigravity") {
    delete found.contextWindow;
    delete found.maxOutputTokens;
  }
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
  if (id.includes("claude") && id.includes("thinking"))
    return {
      ...found,
      reasoning: true,
      reasoningVariants: reasoningVariants(
        found.reasoningVariants?.length
          ? found.reasoningVariants.map((v) => v.id)
          : ["low", "medium", "high"],
        true,
      ),
    };
  if (channel === "antigravity" && (id.startsWith("gpt-oss") || id.startsWith("claude-")))
    // Code Assist 对这两类固定思考模型忽略 thinkingConfig，不能展示无效的选择器。
    return {
      ...found,
      reasoning: id.startsWith("gpt-oss") || found.reasoning === true,
      reasoningVariants: [],
    };
  return found;
}

const rank = ["minimal", "low", "medium", "high", "xhigh"];
const split = (id: string): [string, string] => {
  const m = /^(.+)-(extra-high|extra-low|xhigh|minimal|low|medium|high)$/u.exec(id);
  return m
    ? [m[1]!, m[2] === "extra-high" ? "xhigh" : m[2] === "extra-low" ? "minimal" : m[2]!]
    : [id, ""];
};
const named = (name: string) =>
  / \((minimal|extra low|low|medium|high|extra high|xhigh)\)$/iu
    .exec(name)?.[1]
    ?.toLowerCase()
    .replace("extra low", "minimal")
    .replace("extra high", "xhigh") || "";

export function collapseGoogleModels(models: readonly AuthModel[]): {
  models: AuthModel[];
  wire: Map<string, Map<string, string>>;
} {
  const groups = new Map<string, AuthModel[]>();
  for (const m of models) {
    const [family] = split(m.id);
    groups.set(family, [...(groups.get(family) || []), m]);
  }
  const wire = new Map<string, Map<string, string>>(),
    out: AuthModel[] = [];
  for (const [id, rows] of groups) {
    if (rows.length === 1) {
      out.push(rows[0]!);
      continue;
    }
    const names = rows.map((m) => named(m.name));
    const allNamed = names.every(Boolean) && new Set(names).size === rows.length;
    const lookup = new Map(rows.map((m, i) => [allNamed ? names[i]! : split(m.id)[1], m.id]));
    const defaultID =
      lookup.get("") ||
      lookup.get("high") ||
      [...rank]
        .reverse()
        .map((e) => lookup.get(e))
        .find(Boolean) ||
      rows[0]!.id;
    lookup.set("", defaultID);
    wire.set(id, lookup);
    const base = rows.find((m) => m.id === defaultID)!;
    const least = (key: "contextWindow" | "maxOutputTokens") => {
      const values = rows
        .map((m) => m[key])
        .filter((v): v is number => typeof v === "number" && v > 0);
      return values.length ? Math.min(...values) : undefined;
    };
    const efforts = rank.filter((level) => lookup.has(level));
    out.push({
      ...base,
      id,
      name: base.name.replace(/ \([^)]+\)$/u, ""),
      contextWindow: least("contextWindow"),
      maxOutputTokens: least("maxOutputTokens"),
      images: rows.every((m) => m.images),
      reasoning: efforts.length > 0,
      reasoningVariants: reasoningVariants(efforts),
    });
  }
  for (const m of out) {
    if (m.id.endsWith("-tiered")) {
      const base = out.find((v) => v.id === m.id.slice(0, -7));
      if (base) {
        m.reasoningVariants = base.reasoningVariants;
        m.reasoning = base.reasoning;
        if (m.name === m.id) m.name = base.name + " (Tiered)";
      }
    }
  }
  return { models: out, wire };
}
