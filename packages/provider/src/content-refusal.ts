// 只认结构化厂商码与明确安全审查短语，不能把用户消息中出现的 policy/refusal 词语当成错误。
const CONTENT_REFUSAL_CODES = [
  "content_filter",
  "content_policy_violation",
  "content_policy_rejected",
  "cyber_policy",
  "bio_policy",
  "safeguards",
  "refusal",
] as const;
export type ContentRefusalCode = (typeof CONTENT_REFUSAL_CODES)[number];
const codes = new Set<string>(CONTENT_REFUSAL_CODES);

const ANTHROPIC_SAFEGUARDS_RE =
  /safeguards flagged this message|anthropic\.com\/legal\/aup|request was refused by anthropic|output blocked by content filtering policy/iu;
const SENSETIME_SECURITY_REFUSAL_RE =
  /inappropriate input\/output rejected for security reasons|rejected for security reasons|content safety|敏感|安全原因/iu;

export function isContentRefusalCode(value: unknown): value is ContentRefusalCode {
  return typeof value === "string" && codes.has(value);
}

/** 公共 HTTP/AI SDK/SSE 错误投影；只检查结构化错误与结束原因，不扫描任意 output/用户消息内容。 */
export function readContentRefusalCode(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const body = value as Record<string, unknown>;
  const response =
    body.response && typeof body.response === "object"
      ? (body.response as Record<string, unknown>)
      : undefined;
  const responseError = response?.status === "failed" ? response.error : undefined;
  for (const item of [responseError, body.error, body]) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (isContentRefusalCode(record.code)) return record.code;
    if (isContentRefusalCode(record.type)) return record.type;
    // 原因：商汤（SenseTime/Raccoon/SenseNova）内容审查以数字或字符串 code 100041 返回，仅在伴随安全拒绝文案时识别，避免误判普通业务码。
    const numericCode =
      typeof record.code === "number"
        ? String(Math.trunc(record.code))
        : typeof record.code === "string"
          ? record.code.trim()
          : "";
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.msg === "string"
          ? record.msg
          : "";
    if (numericCode === "100041" && SENSETIME_SECURITY_REFUSAL_RE.test(message))
      return "content_policy_rejected";
    if (message && ANTHROPIC_SAFEGUARDS_RE.test(message)) return "safeguards";
  }
  const choices = Array.isArray(body.choices) ? body.choices : undefined;
  if (
    choices?.some(
      (choice) =>
        choice &&
        typeof choice === "object" &&
        (choice as Record<string, unknown>).finish_reason === "sensitive",
    )
  ) {
    return "content_policy_rejected";
  }
  return undefined;
}
