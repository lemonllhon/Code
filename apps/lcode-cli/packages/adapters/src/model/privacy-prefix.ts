import { deflateRawSync, inflateRawSync } from "node:zlib";

export type PrivacyEdit = [start: number, end: number, token: string];
export type PrivacyPrefix =
  | string
  | null
  | { edits: PrivacyEdit[] }
  | { codec: "deflate-v1"; data: string };
const MAX_PREFIX_BYTES = 8_000_000;
const COMPRESS_AFTER_BYTES = 1_024;
const TOKEN = /\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/gu;

/** 旧快照没有原文，先无损压缩；再次看到同一原文时再迁移成稀疏替换，不退休稳定前缀。 */
export function loadPrivacyPrefix(value: unknown): PrivacyPrefix {
  if (value === null) return null;
  if (typeof value === "string") {
    if (Buffer.byteLength(value) > MAX_PREFIX_BYTES)
      throw new Error("Invalid privacy prefix recovery");
    return Buffer.byteLength(value) <= COMPRESS_AFTER_BYTES
      ? value
      : {
          codec: "deflate-v1",
          data: deflateRawSync(value).toString("base64"),
        };
  }
  if (!value || typeof value !== "object") throw new Error("Invalid privacy prefix recovery");
  const record = value as Record<string, unknown>;
  if (
    record.codec === "deflate-v1" &&
    typeof record.data === "string" &&
    Object.keys(record).length === 2
  ) {
    if (Buffer.byteLength(record.data) > MAX_PREFIX_BYTES)
      throw new Error("Invalid privacy prefix recovery");
    const prefix = { codec: "deflate-v1" as const, data: record.data };
    readPrivacyPrefix(prefix, "");
    return prefix;
  }
  if (Object.keys(record).length !== 1 || !Array.isArray(record.edits))
    throw new Error("Invalid privacy prefix recovery");
  let end = 0;
  const edits: PrivacyEdit[] = record.edits.map((edit: unknown) => {
    if (!Array.isArray(edit) || edit.length !== 3)
      throw new Error("Invalid privacy prefix recovery");
    const [start, next, token] = edit;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(next) ||
      start < end ||
      next <= start ||
      next > MAX_PREFIX_BYTES ||
      typeof token !== "string" ||
      !new RegExp(`^${TOKEN.source}$`, "u").test(token)
    )
      throw new Error("Invalid privacy prefix recovery");
    end = next;
    return [start, next, token];
  });
  return { edits };
}

export function privacyPrefixBytes(prefix: PrivacyPrefix): number {
  return prefix === null
    ? 0
    : Buffer.byteLength(typeof prefix === "string" ? prefix : JSON.stringify(prefix));
}

export function readPrivacyPrefix(prefix: PrivacyPrefix, source: string): string {
  if (prefix === null) return source;
  if (typeof prefix === "string") return prefix;
  if ("codec" in prefix)
    return inflateRawSync(Buffer.from(prefix.data, "base64"), {
      maxOutputLength: MAX_PREFIX_BYTES,
    }).toString("utf8");
  let end = 0,
    result = "";
  for (const [start, next, token] of prefix.edits) {
    if (next > source.length) throw new Error("Invalid privacy prefix recovery");
    result += source.slice(end, start) + token;
    end = next;
  }
  return result + source.slice(end);
}

export function compactPrivacyPrefix(
  source: string,
  target: string,
  values: ReadonlyMap<string, string>,
): PrivacyPrefix | undefined {
  const edits: PrivacyEdit[] = [];
  let sourceOffset = 0,
    targetOffset = 0;
  for (const match of target.matchAll(TOKEN)) {
    const literal = target.slice(targetOffset, match.index);
    if (!source.startsWith(literal, sourceOffset)) return undefined;
    sourceOffset += literal.length;
    const token = match[0];
    if (source.startsWith(token, sourceOffset)) sourceOffset += token.length;
    else {
      const value = values.get(token);
      if (!value || !source.startsWith(value, sourceOffset)) return undefined;
      edits.push([sourceOffset, sourceOffset + value.length, token]);
      sourceOffset += value.length;
    }
    targetOffset = match.index! + token.length;
  }
  if (source.slice(sourceOffset) !== target.slice(targetOffset)) return undefined;
  return edits.length ? { edits } : null;
}
