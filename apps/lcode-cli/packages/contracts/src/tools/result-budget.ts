import { z } from "zod";

// 模型入参先经过 JSON Schema 校验。把上限写成 maximum 会提前拒绝请求，无法进入预算裁剪。
export function cappedResultSize(maximum: number) {
  return z
    .number()
    .int()
    .min(1)
    .transform((value) => Math.min(value, maximum));
}

// 两个旧列表接口允许直接调用时传有限小数或低于 1 的值；保留此兼容行为及模型侧的整数声明。
export function listResultLimit(maximum: number, defaultLimit: number) {
  return z.preprocess(
    (value) =>
      typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : value,
    cappedResultSize(maximum).default(defaultLimit),
  );
}
