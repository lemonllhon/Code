import type { EffectiveProviderExecutionPolicy } from "./provider-execution-policy.js";
import {
  findPrivacyFields,
  privacySecretField,
  privacySecretValue,
} from "./privacy-secret-fields.js";
import { findPrivacyWallets } from "./privacy-wallet-rules.js";
import { findPrivacyCnPii } from "./privacy-cn-pii.js";
export { isValidCnIdCard, isValidCnUscc, findPrivacyCnPii } from "./privacy-cn-pii.js";
export interface PrivacyMatch {
  start: number;
  end: number;
  value: string;
  kind: string;
}
export const escapePrivacyLiteral = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function validatePrivacyRegexPattern(
  pattern: string,
): { ok: true } | { ok: false; error: string } {
  try {
    void new RegExp(pattern, "giu");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Browser 预览与执行 adapter 共用识别规则；只返回本次调用的临时匹配，不存储内容。 */
export function findPrivacyMatches(
  text: string,
  policy: EffectiveProviderExecutionPolicy["privacy"],
  field?: string,
): PrivacyMatch[] {
  if (text.length > 8_000_000) throw new Error("Privacy text budget exceeded");
  const spans: PrivacyMatch[] = [];
  const allow = new Set(policy.allow.map((v) => v.toLowerCase()));
  const add = (span: PrivacyMatch) => {
    if (allow.has(span.value.toLowerCase())) return;
    spans.push(span);
    if (spans.length > 20_000) throw new Error("Privacy match budget exceeded");
  };
  const find = (re: RegExp, kind: string, capture = 0, block = false, whole = false) => {
    for (const match of text.matchAll(re)) {
      const value = match[capture];
      if (!value) continue;
      // 显式 block 是发送门禁；allow 只允许跳过替换，不能绕过门禁。
      if (block) throw new Error("Privacy rule blocked the request");
      if (allow.has(value.toLowerCase())) continue;
      const start = match.index! + (capture ? match[0].lastIndexOf(value) : 0),
        end = start + value.length;
      if (
        whole &&
        (/^[\p{L}\p{N}_]$/u.test(text[start - 1] ?? "") || /^[\p{L}\p{N}_]$/u.test(text[end] ?? ""))
      )
        continue;
      add({ start, end, value, kind });
    }
  };
  if (policy.secrets) {
    for (const span of findPrivacyWallets(text)) add(span);
    find(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{35}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|cf(?:ut|at|k|oat)_[A-Za-z0-9_-]{40,})\b/gu,
      "KEY",
    );
    find(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, "TOKEN");
    find(/(?<![A-Za-z0-9_-])eyJhIjoi[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_-])/gu, "TOKEN");
    find(/\bv1\.0-[A-Za-z0-9]{16,}-[A-Za-z0-9]{40,}\b/gu, "KEY");
    find(
      /-----BEGIN (?:[A-Z ]{0,30})PRIVATE KEY-----[\s\S]{1,20000}?-----END (?:[A-Z ]{0,30})PRIVATE KEY-----/gu,
      "PRIVATEKEY",
    );
    for (const span of findPrivacyFields(text)) add(span);
    if (field && privacySecretField(field) && privacySecretValue(text, true))
      add({ start: 0, end: text.length, value: text, kind: "CREDENTIAL" });
    find(
      /\b(?:Authorization|Proxy-Authorization)[\t ]*:[\t ]*(?:Bearer|Basic)[\t ]+([^\s"'`,;}]{4,2048})/giu,
      "TOKEN",
      1,
    );
    find(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:([^\s/@]{1,2048})@/giu, "PASSWORD", 1);
  }
  if (policy.emails)
    find(/\b[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/gu, "EMAIL");
  if (policy.phones) {
    for (const match of text.matchAll(
      /(?<![\p{L}\p{N}_])(?:\+?86[- ]?)?1[3-9]\d{9}(?![\p{L}\p{N}_])/gu,
    )) {
      const start = match.index!;
      const before = text.slice(Math.max(0, start - 100), start);
      const key = field ?? before.match(/([A-Za-z_][\w.-]*)["']?[\t ]*[:=][\t ]*["']?$/u)?.[1];
      if (match[0].startsWith("+86") || !key || /(?:phone|mobile|tel|电话|手机)/iu.test(key))
        add({ start, end: start + match[0].length, value: match[0], kind: "PHONE" });
    }
  }
  if (policy.cnPii) {
    for (const span of findPrivacyCnPii(text)) add(span);
  }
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
  for (const rule of policy.rules) {
    let compiled: RegExp;
    try {
      compiled = new RegExp(rule.pattern, "giu");
    } catch {
      // 单条异常正则仅跳过自身，避免破坏内置秘密/PII 识别和后续有效自定义规则；
      // 有效规则触发的 block 门禁与预算超限异常保留在 try 外继续抛出。
      continue;
    }
    find(compiled, "RULE", 0, rule.action === "block");
  }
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
