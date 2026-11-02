import { replacePinnedRegion } from "./vendor-source-patch.mjs";

// 固定 Qoder 插件会丢弃输入分类中的写入字段；构建时保留上游分类，不改原始 vendor 字节和哈希。
export function preserveQoderCacheUsage(source) {
  const original =
    "...(u.prompt_tokens_details?.cached_tokens ? { prompt_tokens_details: { cached_tokens: u.prompt_tokens_details.cached_tokens } } : {}),";
  if (source.split(original).length !== 2)
    throw new Error("Pinned Qoder cache usage patch no longer matches");
  return source.replace(
    original,
    "...(u.prompt_tokens_details ? { prompt_tokens_details: { ...u.prompt_tokens_details } } : {})," +
      "\n        ...(u.cache_creation_input_tokens == null ? {} : { cache_creation_input_tokens: u.cache_creation_input_tokens })," +
      "\n        ...(u.cache_read_input_tokens == null ? {} : { cache_read_input_tokens: u.cache_read_input_tokens })," +
      "\n        ...(u.prompt_cache_hit_tokens == null ? {} : { prompt_cache_hit_tokens: u.prompt_cache_hit_tokens }),",
  );
}

// Trae 的总输入已经包含缓存；透传分类不能再次累加到总量。
export function preserveTraeCacheUsage(source) {
  // 只归一化构建副本的换行；vendor 原始字节仍由 manifest 校验，跨平台补丁位置保持一致。
  source = source.replaceAll("\r\n", "\n");
  // 旧补丁直接复制 prompt details，会吞掉新版 DeepSeek/Responses 字段；按事实存在性合并，零与未知分开。
  return replacePinnedRegion(
    source,
    "  const read = Math.max(...[u.prompt_tokens_details?.cached_tokens",
    "  const thought = n(u.reasoning_tokens",
    `  const supplied = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0
  const reads = [u.prompt_tokens_details?.cached_tokens, u.input_tokens_details?.cached_tokens, u.prompt_cache_hit_tokens, u.cached_tokens].filter(supplied)
  const writes = u.prompt_tokens_details?.cache_write_tokens
  if (u.prompt_tokens_details) out.prompt_tokens_details = { ...u.prompt_tokens_details }
  if (reads.length) out.prompt_tokens_details = { ...out.prompt_tokens_details, cached_tokens: Math.max(...reads) }
  if (supplied(writes)) out.prompt_tokens_details = { ...out.prompt_tokens_details, cache_write_tokens: writes }
  const rawReads = [u.cache_read_input_tokens, u.cacheReadInputTokens].filter(supplied)
  const rawWrites = [u.cache_creation_input_tokens, u.cacheCreationInputTokens].filter(supplied)
  if (rawReads.length) out.cache_read_input_tokens = rawReads[0]
  if (rawWrites.length) out.cache_creation_input_tokens = rawWrites[0]
  if (!reads.length && !supplied(writes) && !rawReads.length && !rawWrites.length) out.magpie_cache_unknown = true
`,
  );
}
