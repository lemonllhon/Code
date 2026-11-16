const MAX_NODES = 40_000;
const MAX_DEPTH = 64;
const KEYPAIR_BYTES = 64;

export function privacyBusinessValues(
  value: unknown,
  convert: (text: string, field?: string) => unknown,
  array?: (value: number[]) => unknown,
): unknown {
  let nodes = 0;
  const visit = (item: unknown, depth: number, field?: string): unknown => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error("Privacy value budget exceeded");
    if (typeof item === "string") return convert(item, field);
    if (Array.isArray(item)) {
      if (array && item.length === KEYPAIR_BYTES && item.every((v) => typeof v === "number"))
        return array(item);
      return item.map((v) => visit(v, depth + 1, field));
    }
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item).map(([key, v]) => [key, visit(v, depth + 1, key)]),
      );
    return item;
  };
  return visit(value, 0);
}

export function privacyToolText(
  text: string,
  convert: (text: string, field?: string) => string,
  assertAllowed: (text: string) => void,
  array: (value: number[]) => unknown,
): string {
  // 结构化投影前仍检查完整原文，跨字段的 block 规则不能因解析 JSON 而失效。
  assertAllowed(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return convert(text);
  }
  // 只投影 tool role 的业务 JSON；避免重写任意协议或用户代码。
  if (!value || typeof value !== "object") return convert(text);
  // 原因：先解析再脱敏才能保存引号/反斜杠的真实值；不能把 JSON 转义字节带进执行参数。
  return JSON.stringify(privacyBusinessValues(value, convert, array));
}
