import { createHmac } from "node:crypto";

/**
 * 视觉短令牌使用去歧义 28 字符集（不含 0/1/8/9/i/l/o/u），
 * 降低涂黑框小字渲染时 VLM 误读率；固定 18 字符格式：{{L_<3字分类>_<8位编码>}}。
 */
export const VISUAL_TOKEN_ALPHABET = "234567abcdefghjkmnpqrstvwxyz";
export const VISUAL_TOKEN_CODE_LEN = 8;

const LOOKALIKE_GROUPS = ["o0", "l1i", "z2", "s5", "b68", "g9q", "uv"] as const;

const LOOK_CLASS: Uint8Array = (() => {
  const table = new Uint8Array(128);
  for (let i = 0; i < 128; i++) {
    table[i] = i >= 65 && i <= 90 ? i + 32 : i;
  }
  for (const group of LOOKALIKE_GROUPS) {
    const canon = group.charCodeAt(0);
    for (let j = 0; j < group.length; j++) {
      const ch = group.charCodeAt(j);
      table[ch] = canon;
      if (ch >= 97 && ch <= 122) table[ch - 32] = canon;
    }
  }
  return table;
})();

const VISUAL_KIND_MAP: Readonly<Record<string, string>> = {
  KEY: "SEC",
  TOKEN: "SEC",
  PASSWORD: "SEC",
  PRIVATEKEY: "SEC",
  CREDENTIAL: "SEC",
  SECRET: "SEC",
  EMAIL: "EML",
  PHONE: "PHN",
  CNID: "PII",
  USCC: "PII",
  PLATE: "PII",
  LANDLINE: "PII",
  WORD: "WRD",
  RULE: "RUL",
  WALLET: "WAL",
  KNOWN: "KWN",
};

export function compactVisualKind(kind: string): string {
  return VISUAL_KIND_MAP[kind.toUpperCase()] ?? "SEC";
}

export function formatVisualPlaceholder(seedHex: string, kind: string, value: string): string {
  const compact = compactVisualKind(kind);
  const digest = createHmac("sha256", Buffer.from(seedHex, "hex"))
    .update(`visual\0${compact}\0${value}`)
    .digest();
  let n = digest.readBigUInt64BE(0);
  const base = BigInt(VISUAL_TOKEN_ALPHABET.length);
  let code = "";
  for (let i = 0; i < VISUAL_TOKEN_CODE_LEN; i++) {
    code += VISUAL_TOKEN_ALPHABET[Number(n % base)]!;
    n /= base;
  }
  return `{{L_${compact}_${code}}}`;
}

export function isVisualPlaceholder(token: string): boolean {
  return /^\{\{L_[A-Z]{2,6}_[a-z0-9]{8}\}\}$/u.test(token);
}

function lookSignature(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += String.fromCharCode(code < 128 ? LOOK_CLASS[code]! : code);
  }
  return out;
}

export function parseVisualBody(
  body: string,
): { prefix: string; kind: string; code: string } | undefined {
  const m = /^([LI1])_([A-Z0-9]{2,6})_([A-Z0-9]{8})$/iu.exec(body);
  if (!m) return undefined;
  return { prefix: m[1]!, kind: m[2]!, code: m[3]! };
}

/**
 * 视觉短令牌精确或唯一形似还原：
 * 1) 优先查大小写归一后的精确键；
 * 2) 未命中时扫描当前作用域已签发的 {{L_...}}，仅当分类码与 8 位编码的形似签名
 *    命中恰好 1 个候选时返回规范 token；0 个或 >=2 个碰撞均返回 undefined（绝不猜值）。
 */
export function resolveVisualPlaceholder(
  body: string,
  values: ReadonlyMap<string, string>,
): string | undefined {
  const parsed = parseVisualBody(body);
  if (!parsed) return undefined;
  if (parsed.prefix.toUpperCase() === "L") {
    const canonical = `{{L_${parsed.kind.toUpperCase()}_${parsed.code.toLowerCase()}}}`;
    if (values.has(canonical)) return canonical;
  }
  const targetKind = lookSignature(parsed.kind);
  const targetCode = lookSignature(parsed.code);
  let matched: string | undefined;
  for (const token of values.keys()) {
    if (!token.startsWith("{{L_") || !token.endsWith("}}")) continue;
    const candidate = parseVisualBody(token.slice(2, -2));
    if (!candidate || candidate.kind.length !== parsed.kind.length) continue;
    if (
      lookSignature(candidate.kind) === targetKind &&
      lookSignature(candidate.code) === targetCode
    ) {
      if (matched !== undefined && matched !== token) {
        return undefined;
      }
      matched = token;
    }
  }
  return matched;
}
