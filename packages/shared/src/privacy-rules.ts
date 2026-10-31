import type { EffectiveProviderExecutionPolicy } from "./provider-execution-policy.js";
export interface PrivacyMatch {
  start: number;
  end: number;
  value: string;
  kind: string;
}
export const escapePrivacyLiteral = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Browser 预览与执行 adapter 共用识别规则；只返回本次调用的临时匹配，不存储内容。 */
export function findPrivacyMatches(
  text: string,
  policy: EffectiveProviderExecutionPolicy["privacy"],
): PrivacyMatch[] {
  if (text.length > 8_000_000) throw new Error("Privacy text budget exceeded");
  const spans: PrivacyMatch[] = [];
  const allow = new Set(policy.allow.map((v) => v.toLowerCase()));
  const find = (re: RegExp, kind: string, capture = 0, block = false, whole = false) => {
    for (const match of text.matchAll(re)) {
      const value = match[capture];
      if (!value || allow.has(value.toLowerCase())) continue;
      const start = match.index! + (capture ? match[0].lastIndexOf(value) : 0),
        end = start + value.length;
      if (
        whole &&
        (/^[\p{L}\p{N}_]$/u.test(text[start - 1] ?? "") || /^[\p{L}\p{N}_]$/u.test(text[end] ?? ""))
      )
        continue;
      if (block) throw new Error("Privacy rule blocked the request");
      spans.push({ start, end, value, kind });
      if (spans.length > 20_000) throw new Error("Privacy match budget exceeded");
    }
  };
  if (policy.secrets) {
    find(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{35}|(?:sk|rk)_live_[A-Za-z0-9]{16,})\b/gu,
      "KEY",
    );
    find(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, "TOKEN");
    find(
      /-----BEGIN (?:[A-Z ]{0,30})PRIVATE KEY-----[\s\S]{1,20000}?-----END (?:[A-Z ]{0,30})PRIVATE KEY-----/gu,
      "PRIVATEKEY",
    );
    find(
      /(?:\b(?:[A-Za-z0-9_]*API[_-]?KEY|[A-Za-z0-9_]*TOKEN|[A-Za-z0-9_]*PASSWORD|[A-Za-z0-9_]*SECRET|PGPASSWORD|MYSQL_PWD)|["'](?:api[_-]?key|token|password|secret)["'])\s*[:=]\s*["']?([^\s"'`,;}\]]{4,2048})/giu,
      "CREDENTIAL",
      1,
    );
    find(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:([^\s/@]{1,2048})@/giu, "PASSWORD", 1);
  }
  if (policy.emails)
    find(/\b[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/gu, "EMAIL");
  if (policy.phones) find(/(?<![\d])(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/gu, "PHONE");
  if (policy.words.length)
    find(
      new RegExp(
        [...policy.words]
          .sort((a, b) => b.length - a.length)
          .map(escapePrivacyLiteral)
          .join("|"),
        policy.wordsAnyCase ? "giu" : "gu",
      ),
      "WORD",
      0,
      false,
      policy.wordsWhole,
    );
  for (const rule of policy.rules)
    find(new RegExp(rule.pattern, "giu"), "RULE", 0, rule.action === "block");
  return spans.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** 预览仅用临时序号，不创建真实请求的密钥、映射或执行权限。 */
export function previewPrivacyText(
  text: string,
  policy: EffectiveProviderExecutionPolicy["privacy"],
): string {
  if (text.length > 100_000) throw new Error("Privacy preview budget exceeded");
  const matches = findPrivacyMatches(text, policy);
  let result = "",
    end = 0,
    index = 0;
  for (const match of matches) {
    if (match.start < end) continue;
    result += text.slice(end, match.start) + `[${match.kind}_${++index}]`;
    end = match.end;
  }
  return result + text.slice(end);
}
