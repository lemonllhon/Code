import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { FrameReader } from "./connection.js";
import { translateResult } from "./documents.js";

const signal = new AbortController().signal;
const span = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 1 } });

test("LSP protocol bounds headers and payloads and preserves split UTF-8 and coalesced frames", () => {
  const body = JSON.stringify({ message: "正文😀" });
  const frame = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  const reader = new FrameReader();
  const values: unknown[] = [];
  const collect = (value: unknown) => values.push(value);
  for (const byte of frame) reader.push(Buffer.from([byte]), collect);
  reader.push(Buffer.concat([frame, frame]), collect);
  assert.deepEqual(values, Array(3).fill(JSON.parse(body)));
  for (const header of [
    "Content-Length: 16000001",
    "Content-Length: 0",
    "Content-Length: 1\r\nContent-Length: 1",
    "A".repeat(8192),
  ]) {
    assert.throws(() => new FrameReader().push(Buffer.from(`${header}\r\n\r\n`), collect), {
      code: "protocol_error",
    });
  }
});

test("navigation sorts before truncation, deduplicates, counts only readable results and rejects malformed spans", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "结果.ts");
  await writeFile(file, "x\n".repeat(101));
  const uri = pathToFileURL(file).href;
  const items = Array.from({ length: 101 }, (_, index) => ({ uri, range: span(100 - index) }));
  const hidden = { uri: "https://example.invalid/hidden", range: span(0) };
  const result = await translateResult(
    "findReferences",
    [hidden, ...items, items[0]],
    root,
    signal,
  );
  assert.equal(result.locations?.length, 100);
  assert.equal(result.locations?.[0]?.range.start.line, 1);
  assert.equal(result.locations?.at(-1)?.range.start.line, 100);
  assert.equal(result.omitted, 1);
  assert.deepEqual(result.reasons, ["scope_filtered", "location_limit"]);
  const filtered = await translateResult("goToDefinition", [hidden], root, signal);
  assert.equal(filtered.status, "partial");
  assert.equal(filtered.omitted, 0);
  assert.equal(filtered.truncated, false);
  assert.doesNotMatch(JSON.stringify(filtered), /hidden/);
  await assert.rejects(translateResult("goToDefinition", { uri, range: span(-1) }, root, signal), {
    code: "malformed_response",
  });
  await assert.rejects(translateResult("findReferences", items[0], root, signal), {
    code: "malformed_response",
  });
});

test("hover preserves signatures but never forwards source URIs from the target host", async () => {
  const text =
    "int Reader.read()\n\nSource: *[workspace_hash](file:///private/source/Reader.java#1)*\n[jar](jdt://contents/private/lib.jar)";
  const result = await translateResult(
    "hover",
    { contents: { kind: "markdown", value: text } },
    "",
    signal,
  );
  assert.match(result.hover!.text, /Reader\.read/u);
  assert.doesNotMatch(result.hover!.text, /file:|jdt:|private|workspace_hash/iu);
});

test("hover bounds Unicode and JSON expansion, empty and malformed responses remain distinct", async () => {
  for (const text of ["始" + "🌏".repeat(16000), "\u0001".repeat(30000)]) {
    const result = await translateResult(
      "hover",
      { contents: { kind: "markdown", value: text } },
      "",
      signal,
    );
    assert.equal(result.status, "partial");
    assert.equal(result.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
    assert.doesNotMatch(result.hover!.text, /[\uD800-\uDBFF]$/u);
  }
  assert.equal((await translateResult("hover", { contents: [] }, "", signal)).status, "empty");
  await assert.rejects(translateResult("hover", { contents: 42 }, "", signal), {
    code: "malformed_response",
  });
});
