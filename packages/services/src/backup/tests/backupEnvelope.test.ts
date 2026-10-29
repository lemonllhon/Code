import assert from "node:assert/strict";
import test from "node:test";
import { encodeBackupEnvelope } from "../adapters/backupEnvelope.js";

test("Base64 encoding preserves carry across arbitrary cipher chunk boundaries", () => {
  const bytes = Buffer.from(Array.from({ length: 257 }, (_, i) => i % 256));
  for (let length = 0; length <= bytes.length; length++) {
    for (const width of [1, 2, 3, 4, 31, 64]) {
      const chunks = [Buffer.alloc(0)];
      for (let cursor = 0; cursor < length; cursor += width)
        chunks.push(bytes.subarray(cursor, Math.min(cursor + width, length)), Buffer.alloc(0));
      const encoded = encodeBackupEnvelope({ version: 2, keyId: "fixture" }, chunks, "fixture-tag");
      assert.equal(
        encoded.toString(),
        JSON.stringify({
          version: 2,
          keyId: "fixture",
          data: bytes.subarray(0, length).toString("base64"),
          tag: "fixture-tag",
        }),
      );
    }
  }
});
