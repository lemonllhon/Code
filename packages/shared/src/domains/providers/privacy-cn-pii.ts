import type { PrivacyMatch } from "./privacy-rules.js";

const CN_PROVINCE_CODES = new Set([
  "11",
  "12",
  "13",
  "14",
  "15",
  "21",
  "22",
  "23",
  "31",
  "32",
  "33",
  "34",
  "35",
  "36",
  "37",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "50",
  "51",
  "52",
  "53",
  "54",
  "61",
  "62",
  "63",
  "64",
  "65",
  "71",
  "81",
  "82",
]);

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const;
const ID_CHECK_CHARS = "10X98765432";

const USCC_ALPHABET = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28] as const;
const USCC_DEPT_CODES = new Set(["1", "5", "9", "Y"]);

const CN_ID_RE = /(?<![\p{L}\p{N}_])(\d{17}[\dXx])(?![\p{L}\p{N}_])/gu;
const USCC_RE =
  /(?<![\p{L}\p{N}_])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?![\p{L}\p{N}_])/gu;
const PLATE_RE =
  /(?<![A-Za-z0-9_])([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-HJ-NP-Z][·\- ]?(?:[DF][A-HJ-NP-Z0-9]\d{4}|\d{5}[DF]|[A-HJ-NP-Z0-9]{4}[A-HJ-NP-Z0-9挂学警港澳]))(?![A-Za-z0-9_])/gu;
const LANDLINE_RE =
  /(?<![\p{L}\p{N}_])(?:\((?:010|02\d|0[3-9]\d{2})\)[\t ]?\d{7,8}|(?:010|02\d|0[3-9]\d{2})[-\s]\d{7,8})(?![\p{L}\p{N}_])/gu;
const CN_EMAIL_RE =
  /(?<![\p{L}\p{N}_])([A-Za-z0-9._+-]*[\u4e00-\u9fff][A-Za-z0-9._+\-\u4e00-\u9fff]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,24})(?![\p{L}\p{N}_])/gu;

/** GB 11643-1999 / ISO 7064 MOD 11-2 居民身份证号确定性校验。 */
export function isValidCnIdCard(raw: string): boolean {
  if (!/^\d{17}[\dXx]$/u.test(raw)) return false;
  if (!CN_PROVINCE_CODES.has(raw.slice(0, 2))) return false;
  const year = Number(raw.slice(6, 10));
  const month = Number(raw.slice(10, 12));
  const day = Number(raw.slice(12, 14));
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += Number(raw[i]) * ID_WEIGHTS[i]!;
  }
  return ID_CHECK_CHARS[sum % 11] === raw[17]!.toUpperCase();
}

/** GB 32100-2015 统一社会信用代码 MOD 31 确定性校验。 */
export function isValidCnUscc(raw: string): boolean {
  if (!/^[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}$/u.test(raw)) return false;
  if (!USCC_DEPT_CODES.has(raw[0]!)) return false;
  if (!CN_PROVINCE_CODES.has(raw.slice(2, 4))) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const val = USCC_ALPHABET.indexOf(raw[i]!);
    if (val < 0) return false;
    sum += val * USCC_WEIGHTS[i]!;
  }
  const expected = USCC_ALPHABET[(31 - (sum % 31)) % 31];
  return expected === raw[17];
}

function isPlausibleCnPlate(raw: string): boolean {
  const body = raw.slice(2).replace(/^[·\- ]/u, "");
  if (body.length === 6) return true; // 新能源 6 位已包含至少 4 位数字
  // 普通 5 位号牌要求至少含 2 位数字，避免匹配普通英文缩写或产品型号。
  const digits = body.match(/\d/gu)?.length ?? 0;
  return digits >= 2;
}

/**
 * 零外部依赖的中国大陆确定性 PII 规则集：
 * 身份证（ISO 7064 校验）、统一社会信用代码（GB 32100 校验）、普通/新能源车牌、带区号固定电话与中文前缀邮箱。
 */
export function findPrivacyCnPii(text: string): PrivacyMatch[] {
  const spans: PrivacyMatch[] = [];
  for (const match of text.matchAll(CN_ID_RE)) {
    const value = match[1]!;
    if (isValidCnIdCard(value)) {
      spans.push({ start: match.index!, end: match.index! + value.length, value, kind: "CNID" });
    }
  }
  for (const match of text.matchAll(USCC_RE)) {
    const value = match[1]!;
    if (isValidCnUscc(value)) {
      spans.push({ start: match.index!, end: match.index! + value.length, value, kind: "USCC" });
    }
  }
  for (const match of text.matchAll(PLATE_RE)) {
    const value = match[1]!;
    if (isPlausibleCnPlate(value)) {
      spans.push({ start: match.index!, end: match.index! + value.length, value, kind: "PLATE" });
    }
  }
  for (const match of text.matchAll(LANDLINE_RE)) {
    const value = match[0]!;
    spans.push({ start: match.index!, end: match.index! + value.length, value, kind: "LANDLINE" });
  }
  for (const match of text.matchAll(CN_EMAIL_RE)) {
    const value = match[1]!;
    spans.push({ start: match.index!, end: match.index! + value.length, value, kind: "EMAIL" });
  }
  return spans;
}
