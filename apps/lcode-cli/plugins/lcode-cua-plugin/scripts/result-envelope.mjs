// 同一观察原先要为冷启动、错误、帧引用、树和提示重复解码大 JSON 七次。
// 按单份响应弱引用复用已解码的块，不缓存窗口、会话或下次观察的任何事实。
const parsedBlocks = new WeakMap();
export function parseJsonRecord(text, result) {
  if (typeof text !== "string") return undefined;
  let blocks = parsedBlocks.get(result);
  if (blocks?.has(text)) return blocks.get(text);
  const parsed = parseJsonValue(text);
  const record =
    parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  if (!blocks) {
    blocks = new Map();
    parsedBlocks.set(result, blocks);
  }
  blocks.set(text, record);
  return record;
}

/**
 * 同上，但不排除数组。
 *
 * Bug 原因（2026-09-11 真机）：list_apps 的 envelope 是一个**裸 JSON 数组**，而
 * inventory() 用 parseJsonRecord 去解析它 —— 那个函数对数组显式返回 undefined，
 * 于是紧随其后的 `else if (Array.isArray(parsed))` 是永远进不去的死分支，
 * listApps() 恒返回 []。模型据此判定「应用列表是空的，可能需要先初始化/请求权限」，
 * 白绕了三个 cell。空数组和「拿不到列表」在这里必须能被区分，所以解析要保真。
 */
export function parseJsonValue(text) {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function textBlocks(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text);
}

/** 从 MCP envelope 里挖出结构化收据（顶层、structuredContent 或 action_outcome）。 */
export function receiptOf(result) {
  const candidates = [];
  if (result && typeof result === "object") candidates.push(result);
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    candidates.push(result.structuredContent);
  }
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text, result);
    if (!parsed) continue;
    candidates.push(parsed);
    if (parsed.action_outcome && typeof parsed.action_outcome === "object") {
      candidates.push(parsed.action_outcome);
    }
  }
  const merged = {};
  for (const candidate of candidates) {
    for (const key of [
      "state_id",
      "frame_id",
      "action_sent",
      "dispatch_status",
      "state_sync_status",
      "code",
      "reason",
      "snapshot_mode",
      "base_state_id",
      "details",
      "retryable",
    ]) {
      if (merged[key] === undefined && candidate[key] !== undefined) {
        merged[key] = candidate[key];
      }
    }
  }
  return merged;
}

/**
 * frame_id 的真实位置：官方 CUA 把它放在图片相邻的 `image_ref` 文本块里
 * （`{"image_ref":{"frame_id":...}}`），而不是收据顶层。SDK 两处都读，
 * 因为 image_ref 才是精确栅格契约的签发载体。
 */
export function frameIdOf(result) {
  const receipt = receiptOf(result);
  if (typeof receipt.frame_id === "string") return receipt.frame_id;
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text, result);
    const id = parsed?.image_ref?.frame_id;
    if (typeof id === "string") return id;
  }
  return undefined;
}

export function brokerErrorCodeOf(result) {
  for (const text of textBlocks(result)) {
    const parsed = parseJsonRecord(text, result);
    const code = parsed?.code ?? parsed?.error?.code;
    if (typeof code === "string") return code;
  }
  const receipt = receiptOf(result);
  return typeof receipt.code === "string" ? receipt.code : undefined;
}

export function messageOf(result, fallback) {
  const texts = textBlocks(result);
  for (const text of texts) {
    const parsed = parseJsonRecord(text, result);
    if (typeof parsed?.message === "string" && parsed.message) return parsed.message;
  }
  const plain = texts.find((text) => text && !parseJsonRecord(text, result));
  return plain ?? texts[0] ?? fallback;
}
