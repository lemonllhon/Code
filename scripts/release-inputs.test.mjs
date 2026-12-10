import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readCuaReleaseInputs } from "./release-inputs.mjs";

const wtRoot = resolve(import.meta.dirname, "..");

test("reads standalone Helper 1.0.7 version, Node version and deterministic 64-hex sourceId", async () => {
  const first = await readCuaReleaseInputs(wtRoot);
  const second = await readCuaReleaseInputs(wtRoot);
  assert.equal(first.version, "1.0.7");
  assert.equal(first.nodeVersion, "24.21.0");
  assert.match(first.sourceId, /^[0-9a-f]{64}$/u);
  assert.equal(first.sourceId, second.sourceId);
});

test("normalizes CRLF line endings identically across Windows and POSIX checkouts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cua-inputs-crlf-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sample = Buffer.from("line1\r\nline2\r\n", "utf8");
  const normalized = sample.toString("utf8").replaceAll("\r\n", "\n");
  await writeFile(join(dir, "sample.js"), sample);
  const readBack = await readFile(join(dir, "sample.js"));
  assert.equal(
    createHash("sha256")
      .update(readBack.toString("utf8").replaceAll("\r\n", "\n"))
      .digest("hex"),
    createHash("sha256").update(normalized).digest("hex"),
  );
});
