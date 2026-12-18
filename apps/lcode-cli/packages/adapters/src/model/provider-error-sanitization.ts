const DEFAULT_MAX_ERROR_CHARS = 500;

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

/**
 * 剥离 HTML 错误页标签/脚本并脱敏常见凭据（Bearer / sk- / AIza / GitHub / Slack / JWT / URL userinfo / 查询参数密钥），
 * 防止上游网关返回 HTML 502/403 或回显 Authorization 头污染诊断日志与用户可见错误文案。
 */
export function stripHtmlAndSanitizeCredentials(
  raw: string,
  maxChars = DEFAULT_MAX_ERROR_CHARS,
): string | undefined {
  let cleaned = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/giu, (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned) return undefined;

  cleaned = cleaned
    .replace(/\bBearer\s+\S+/giu, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/gu, "[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/gu, "[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/gu, "[REDACTED]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, "[REDACTED_JWT]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, "$1[REDACTED]@")
    .replace(
      /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret)\s*[=:]\s*)[^\s&"',;]+/giu,
      "$1[REDACTED]",
    );

  return cleaned.slice(0, maxChars);
}
