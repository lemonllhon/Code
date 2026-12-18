// ============================================================
// Token Estimation
// ============================================================

import { estimatePromptTokens } from "@lcode/shared";

/**
 * 估算文本的 token 数量：采用零依赖 CJK + Run-Cap 校准估算器，
 * 避免长空白、缩进 JSON 或重复分隔符触发数倍误高估。
 */
export function estimateTokens(text: string): number {
  return estimatePromptTokens(text);
}
