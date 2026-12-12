import type { ModelSource, ModelToolContract } from "@lcode/contracts";
import { asRecord } from "./runner-record.js";

export function cursorSearchRequest(providerId: string, tools?: ModelToolContract[]) {
  if (providerId !== "oauth:cursor") return;
  const tool = tools?.find((item) => item.providerNative?.logicalName === "WebSearch");
  if (!tool) return;
  const args = tool.providerNative?.args;
  if (
    [args?.allowedDomains, args?.blockedDomains].some(
      (domains) => Array.isArray(domains) && domains.length,
    )
  ) {
    throw new Error("Cursor native WebSearch does not support domain filters");
  }
  const maxUses = args?.maxUses ?? 8;
  if (typeof maxUses !== "number" || !Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 8)
    throw new Error("Invalid Cursor WebSearch maxUses");
  return { max_uses: maxUses };
}

export function cursorSearchSources(chunk: unknown): ModelSource[] {
  const hits = asRecord(asRecord(chunk).magpie_search).hits;
  if (!Array.isArray(hits)) return [];
  return hits.flatMap((item) => {
    const { url, title } = asRecord(item);
    if (typeof url !== "string" || !["https:", "http:"].includes(URL.parse(url)?.protocol ?? ""))
      return [];
    return [
      { type: "source", sourceType: "url", url, ...(typeof title === "string" ? { title } : {}) },
    ];
  });
}
