import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { backupJsonChunks, canonicalBackupJsonChunks } from "../domain/backupJson.js";

function legacyCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(legacyCanonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${legacyCanonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

test("backup chunks preserve JSON escaping, ordering and UTF-16 boundaries", () => {
  const text = "x".repeat(65535) + "😀" + '\u0000\u0001\b\f\n\r\t"\\é中\ud800x\udc00';
  const value = { z: [text, undefined, null, true, NaN], b: { absent: undefined, x: 1 }, a: "end" };
  const regular = [...backupJsonChunks(value)];
  assert.equal(regular.join(""), JSON.stringify(value));
  const canonical = [...canonicalBackupJsonChunks(value)];
  const expected = legacyCanonical(value);
  assert.equal(canonical.join(""), expected);
  const hash = createHash("sha256");
  for (const chunk of canonical) hash.update(chunk);
  assert.equal(hash.digest("hex"), createHash("sha256").update(expected).digest("hex"));
  assert.deepEqual(JSON.parse(regular.join("")), JSON.parse(JSON.stringify(value)));
});

test("large backup strings never reach native JSON.stringify in one call", () => {
  const original = JSON.stringify;
  let largest = 0;
  JSON.stringify = ((value: unknown, ...args: unknown[]) => {
    if (typeof value === "string") {
      largest = Math.max(largest, value.length);
      assert.ok(value.length <= 65536, "each string escape must be bounded");
    }
    return Reflect.apply(original, JSON, [value, ...args]);
  }) as typeof JSON.stringify;
  try {
    const value = { content: "a".repeat(3 * 1024 * 1024) };
    assert.equal([...backupJsonChunks(value)].join(""), original(value));
    assert.equal([...canonicalBackupJsonChunks(value)].join(""), original(value));
    assert.equal(largest, 65536);
  } finally {
    JSON.stringify = original;
  }
});

test("ordinary backup JSON preserves toJSON and rejects cycles and BigInt", () => {
  const value = { date: new Date(0), bytes: Buffer.from([0, 255]), missing: undefined };
  assert.equal([...backupJsonChunks(value)].join(""), JSON.stringify(value));
  const cyclic: { next?: unknown } = {};
  cyclic.next = cyclic;
  assert.throws(() => [...backupJsonChunks(cyclic)], TypeError);
  assert.throws(() => [...backupJsonChunks({ value: 1n })], TypeError);
});
