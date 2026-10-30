import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import { createNodeFileSystemAdapter } from "./index.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-range-bounds-"));
  t.after(async () => {
    assert.ok(relative(tmpdir(), root).startsWith("lcode-range-bounds-"));
    await rm(root, { recursive: true, force: true });
  });
  return join(root, "source.txt");
}

test("large unselected lines are counted without being retained; selected long lines reject", async (t) => {
  const path = await fixture(t),
    file = await open(path, "w");
  try {
    const chunk = Buffer.alloc(1024 * 1024, 120);
    for (let index = 0; index < 20; index++) await file.write(chunk);
    await file.write("\r\nneedle\r\n");
  } finally {
    await file.close();
  }
  const fs = createNodeFileSystemAdapter();
  const result = await fs.readTextFileRange({ path, offsetLine: 1, limitLines: 1 });
  assert.equal(result.content, "needle");
  assert.equal(result.totalLines, 3);
  assert.equal(result.lineEndings, "CRLF");
  await assert.rejects(
    fs.readTextFileRange({ path, limitLines: 1 }),
    /bounded character\/byte slice/,
  );
});

test("range accumulation is bounded before output formatting while normal exact ranges stay intact", async (t) => {
  const path = await fixture(t);
  await writeFile(path, "value\n".repeat(400_000));
  const fs = createNodeFileSystemAdapter();
  await assert.rejects(fs.readTextFileRange({ path, limitLines: 400_000 }), /memory safety budget/);
  const result = await fs.readTextFileRange({ path, offsetLine: 100, limitLines: 3 });
  assert.equal(result.content, "value\nvalue\nvalue");
  assert.equal(result.startLine, 101);
  assert.equal(result.totalLines, 400_001);
  await assert.rejects(
    fs.readTextFileRange({ path, limitLines: 1 }, { signal: AbortSignal.abort() }),
    /cancelled/,
  );
});

test("UTF-16 and CRLF crossing stream chunks retain exact line and revision metadata", async (t) => {
  const path = await fixture(t);
  const text = "中".repeat(40_000) + "\r\n";
  await writeFile(path, Buffer.from("\ufeff" + text.repeat(8) + "target\r\n", "utf16le"));
  const result = await createNodeFileSystemAdapter().readTextFileRange({
    path,
    encoding: "utf16le",
    offsetLine: 8,
    limitLines: 1,
  });
  assert.equal(result.content, "target");
  assert.equal(result.totalLines, 10);
  assert.equal(result.lineEndings, "CRLF");
  assert.ok(result.revision?.id);
});

test("automatic GBK detection after an ASCII prefix remains compatible above 512 KiB", async (t) => {
  const path = await fixture(t);
  await writeFile(
    path,
    Buffer.concat([
      Buffer.from(("a".repeat(200) + "\n").repeat(3000)),
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 10]),
    ]),
  );
  const result = await createNodeFileSystemAdapter().readTextFileRange({
    path,
    offsetLine: 3000,
    limitLines: 1,
  });
  assert.equal(result.content, "中文");
  assert.notEqual(result.encoding, "utf8");
});
