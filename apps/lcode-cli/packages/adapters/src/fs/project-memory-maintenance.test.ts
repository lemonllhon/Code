import assert from "node:assert/strict";
import { link, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES } from "@lcode/contracts";
import { digest, hasCode, memoryFixture } from "./project-memory.test-support.js";

const index = "[Target](target.md)";
const batch = { trace: { traceId: "fixture" as never, turnId: "maintenance" as never } };
async function setup(t: TestContext, text = "a durable fact", destination = text) {
  const { memory, rootDir } = await memoryFixture(t);
  const source = join(rootDir, "source.md");
  await writeFile(source, text);
  await writeFile(join(rootDir, "target.md"), destination);
  await writeFile(join(rootDir, "MEMORY.md"), index);
  const merge = () =>
    memory.maintain(
      {
        rootDir,
        action: "retire_merged",
        fileName: "source.md",
        target: "target.md",
        targetHash: digest(destination),
        expectedHash: digest(text),
        indexHash: digest(index),
      },
      batch,
    );
  return { memory, rootDir, merge, source };
}

test("a verified merge remains recoverable", async (t) => {
  const { memory, rootDir, merge, source } = await setup(t);
  await merge();
  await assert.rejects(readFile(source), { code: "ENOENT" });
  const result = await memory.governance.undoLastConsolidation({ rootDir });
  assert.equal(result.undoneCount, 1);
  assert.equal(await readFile(source, "utf8"), "a durable fact");
});

test("a newly locked target cannot receive a merged note", async (t) => {
  const { memory, rootDir, merge, source } = await setup(t);
  await memory.governance.setLocked({ rootDir, fileName: "target.md", locked: true });
  await assert.rejects(merge, hasCode("stale_write"));
  assert.equal(await readFile(source, "utf8"), "a durable fact");
});

test("rewriting a grown merge destination cannot break undo of the first edit", async (t) => {
  const original = "a".repeat(40 * 1024);
  const added = "b".repeat(30 * 1024);
  const combined = original + "\n\n" + added;
  const { memory, rootDir, merge, source } = await setup(t, added, combined);
  const target = join(rootDir, "target.md");
  await writeFile(target, original);
  const edit = (before: string, content: string) =>
    memory.maintain(
      {
        rootDir,
        fileName: "target.md",
        action: "write",
        expectedHash: digest(before),
        content,
        links: [],
      },
      batch,
    );
  await edit(original, combined);
  await merge();
  await assert.rejects(edit(combined, combined + "\n\nMore."), hasCode("stale_write"));
  assert.equal(await readFile(target, "utf8"), combined);
  assert.equal((await memory.governance.undoLastConsolidation({ rootDir })).undoneCount, 2);
  assert.equal(await readFile(source, "utf8"), added);
  assert.equal(await readFile(target, "utf8"), original);
});

test("refuse retirement if a source cannot fit the undo snapshot", async (t) => {
  const text = "x".repeat(MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES + 1);
  const { merge, source } = await setup(t, text);
  await assert.rejects(merge, hasCode("too_large"));
  assert.equal(await readFile(source, "utf8"), text);
});

test("a near-full batch cannot silently drop earlier snapshots when retiring", async (t) => {
  const text = "x".repeat(MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES);
  const { memory, rootDir, merge, source } = await setup(t, text);
  for (let i = 0; i < 3; i++) {
    const fileName = "other-" + i + ".md";
    await writeFile(join(rootDir, fileName), text);
    await memory.maintain(
      {
        rootDir,
        fileName,
        action: "write",
        content: "updated",
        expectedHash: digest(text),
        links: [],
      },
      batch,
    );
  }
  await assert.rejects(merge, hasCode("too_large"));
  assert.equal(await readFile(source, "utf8"), text);
  assert.equal((await memory.governance.undoLastConsolidation({ rootDir })).undoneCount, 3);
});

test("later writes in the same batch must leave merged notes recoverable", async (t) => {
  const text = "x".repeat(MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES);
  const { memory, rootDir, source, merge } = await setup(t, text);
  await merge();
  async function replace(fileName: string) {
    await writeFile(join(rootDir, fileName), text);
    await memory.maintain(
      {
        rootDir,
        fileName,
        action: "write",
        content: "updated",
        expectedHash: digest(text),
        links: [],
      },
      batch,
    );
  }
  await replace("one.md");
  await replace("two.md");
  await assert.rejects(replace("three.md"), hasCode("too_large"));
  assert.equal(await readFile(join(rootDir, "three.md"), "utf8"), text);
  assert.equal((await memory.governance.undoLastConsolidation({ rootDir })).undoneCount, 3);
  assert.equal(await readFile(source, "utf8"), text);
});

test("an aliased destination cannot be used to retire an active file", async (t) => {
  const { merge, rootDir, source } = await setup(t);
  await link(join(rootDir, "target.md"), join(rootDir, "other.md"));
  await assert.rejects(merge, hasCode("invalid_path"));
  assert.equal(await readFile(source, "utf8"), "a durable fact");
});

for (const fileName of ["target.md", "MEMORY.md"]) {
  test(
    "skip retirement if an earlier edit lacks a recovery snapshot for " + fileName,
    async (t) => {
      const { memory, rootDir, merge, source } = await setup(t);
      const old = "x".repeat(MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES + 1);
      await writeFile(join(rootDir, fileName), old);
      await memory.maintain(
        {
          rootDir,
          fileName,
          action: "write",
          content: fileName === "target.md" ? "a durable fact" : index,
          expectedHash: digest(old),
          links: fileName === "target.md" ? [] : ["target.md"],
        },
        batch,
      );
      await assert.rejects(merge, hasCode("stale_write"));
      assert.equal(await readFile(source, "utf8"), "a durable fact");
    },
  );
}
