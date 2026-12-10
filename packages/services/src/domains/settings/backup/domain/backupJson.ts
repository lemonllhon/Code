const STRING_CHUNK_SIZE = 64 * 1024;

function* escapedString(value: string): Generator<string> {
  yield '"';
  for (let start = 0; start < value.length; ) {
    let end = Math.min(start + STRING_CHUNK_SIZE, value.length);
    // 分块不能拆开代理对，否则 JSON 转义和分块 UTF-8 哈希都会改变历史指纹。
    if (
      end < value.length &&
      value.charCodeAt(end - 1) >= 0xd800 &&
      value.charCodeAt(end - 1) <= 0xdbff &&
      value.charCodeAt(end) >= 0xdc00 &&
      value.charCodeAt(end) <= 0xdfff
    )
      end--;
    // Git 文件 Base64 可达数百 MiB；只把有界片段交给原生快速序列化。
    yield JSON.stringify(value.slice(start, end)).slice(1, -1);
    start = end;
  }
  yield '"';
}

function normalize(value: unknown, key: string, canonical: boolean): unknown {
  if (canonical) return value;
  if (value !== null && (typeof value === "object" || typeof value === "bigint")) {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") value = toJSON.call(value, key);
  }
  if (value instanceof Number || value instanceof String || value instanceof Boolean)
    return value.valueOf();
  return value;
}

function omitted(value: unknown): boolean {
  return value === undefined || typeof value === "function" || typeof value === "symbol";
}

function* visit(value: unknown, canonical: boolean, ancestors: Set<object>): Generator<string> {
  if (typeof value === "string") {
    yield* escapedString(value);
    return;
  }
  if (value === null || typeof value !== "object") {
    yield JSON.stringify(value) ?? "null";
    return;
  }
  if (ancestors.has(value)) throw new TypeError("Circular backup JSON value");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      yield "[";
      for (let i = 0; i < value.length; i++) {
        if (i) yield ",";
        yield* visit(normalize(value[i], String(i), canonical), canonical, ancestors);
      }
      yield "]";
    } else {
      yield "{";
      const keys = Object.keys(value);
      if (canonical) keys.sort();
      let first = true;
      for (const key of keys) {
        const item = normalize((value as Record<string, unknown>)[key], key, canonical);
        if (canonical ? item === undefined : omitted(item)) continue;
        if (!first) yield ",";
        first = false;
        yield* escapedString(key);
        yield ":";
        yield* visit(item, canonical, ancestors);
      }
      yield "}";
    }
  } finally {
    ancestors.delete(value);
  }
}

function* chunks(value: unknown, canonical: boolean): Generator<string> {
  let pending = "";
  for (const piece of visit(normalize(value, "", canonical), canonical, new Set())) {
    if (pending.length + piece.length > STRING_CHUNK_SIZE) {
      if (pending) yield pending;
      pending = "";
    }
    if (piece.length >= STRING_CHUNK_SIZE) yield piece;
    else pending += piece;
  }
  if (pending) yield pending;
}

export function backupJsonChunks(value: unknown): Iterable<string> {
  return chunks(value, false);
}

export function canonicalBackupJsonChunks(value: unknown): Iterable<string> {
  return chunks(value, true);
}
