import assert from "node:assert/strict";
import test from "node:test";
import { createFileSystemError } from "@lcode/contracts";
import { createExplicitMaintenanceTool } from "./explicit-maintenance-tool.js";

function fixture(
  options: { joint?: boolean; readOnly?: boolean; onlyInAlternate?: ReadonlySet<string> } = {},
  failure?: Error,
) {
  const pages: [number, string | undefined][] = [];
  const tool = createExplicitMaintenanceTool({
    ...options,
    root: "/fixture/active",
    turnId: "turn",
    session: "history",
    inventory: {
      status: "present",
      entries: [{ fileName: "note.md", kind: "file", sizeBytes: 6 }],
    },
    readPage: async ({ offset = 0, expectedHash }) => {
      pages.push([offset, expectedHash]);
      if (failure) throw failure;
      return {
        content: offset ? "文" : "中",
        hash: "v1",
        offset,
        sizeBytes: 6,
        bytesRead: 3,
        nextOffset: offset ? undefined : 3,
      };
    },
    maintain: async () => assert.fail("unexpected write"),
  });
  const run = (call: object) =>
    tool.handler(call, { turnId: "turn", abortSignal: new AbortController().signal } as never);
  return { tool, run, pages };
}

test("joint maintenance advertises exactly its admitted actions and keeps strict argument validation", async () => {
  const { tool, run, pages } = fixture({ joint: true });
  const schema = JSON.stringify(tool.inputSchema);
  for (const action of ["read", "session", "write", "retire_merged"])
    assert.ok(schema.includes(JSON.stringify(action)));
  assert.doesNotMatch(schema, /delete_empty|retire_invalid|reason/);
  const description = tool.metadata.description;
  assert.match(description, /relative fileName/);
  assert.match(description, /alternate.*names.*sizes/i);
  assert.match(description, /session.*nextSessionOffset/);
  assert.match(description, /nextOffset/);
  assert.match(description, /retire_merged.*target/);
  assert.doesNotMatch(description, /delete_empty|retire_invalid/);
  await assert.rejects(run({ action: "read", target: "note.md" }), /fileName/);
  await assert.rejects(
    run({ action: "write", fileName: "note.md", content: "x", reason: "y" }),
    /reason/,
  );
  await assert.rejects(run({ action: "delete_empty", fileName: "note.md" }), /action/);
  assert.equal(pages.length, 0);
  const full = fixture().tool;
  assert.match(JSON.stringify(full.inputSchema), /delete_empty/);
  assert.match(JSON.stringify(full.inputSchema), /retire_invalid/);
});

test("plan review advertises only session and read, and rejects writes before execution", async () => {
  const { tool, run } = fixture({ joint: true, readOnly: true });
  assert.doesNotMatch(
    JSON.stringify(tool.inputSchema),
    /"write"|retire_|delete_empty|content|target/,
  );
  assert.doesNotMatch(tool.metadata.description, /write|retire_|delete_empty/i);
  await assert.rejects(run({ action: "write", fileName: "new.md", content: "x" }), /action/);
  await run({ action: "session" });
  await run({ action: "read", fileName: "note.md" });
});

test("file pagination identifies the first page, the actual byte cursor, and EOF without extra reads", async () => {
  const { run, pages } = fixture({ joint: true });
  const read = (offset: number) => run({ action: "read", fileName: "note.md", offset });
  await assert.rejects(read(10), /offset 0/);
  await read(0);
  await assert.rejects(read(1), /nextOffset.*3/);
  await read(3);
  await assert.rejects(read(6), /end of file/i);
  assert.deepEqual(pages, [
    [0, undefined],
    [3, "v1"],
  ]);
});

test("alternate-only inventory names never cause an active store probe", async () => {
  const { run, pages } = fixture({ joint: true, onlyInAlternate: new Set(["legacy.md"]) });
  await assert.rejects(run({ action: "read", fileName: "legacy.md" }), /alternateDiff/);
  assert.deepEqual(pages, []);
});

test("unsafe paths and missing unlisted files explain active-only reads without disclosing paths", async () => {
  for (const failure of [
    createFileSystemError({ code: "not_found", message: "missing /fixture/path" }),
    Object.assign(new Error("missing /fixture/path"), { code: "ENOENT" }),
  ]) {
    const { run, pages } = fixture({ joint: true }, failure);
    for (const fileName of [
      "/fixture/other/note.md",
      "C:/fixture/note.md",
      "../other/note.md",
      "AGENTS.md",
      "old-only.md",
    ])
      await assert.rejects(run({ action: "read", fileName }), (error: Error) => {
        if (fileName !== "old-only.md") assert.match(error.message, /^Unsafe memory path:/);
        assert.match(error.message, /activeInventory/);
        assert.match(error.message, /alternate/i);
        assert.match(error.message, /AGENTS\.md/);
        assert.doesNotMatch(error.message, /fixture|note\.md/);
        return true;
      });
    assert.equal(pages.length, 1);
    await assert.rejects(
      run({ action: "read", fileName: "note.md" }),
      (error) => error === failure,
    );
  }
  const denied = createFileSystemError({ code: "permission_denied", message: "denied" });
  await assert.rejects(
    fixture({}, denied).run({ action: "read", fileName: "missing.md" }),
    (error) => error === denied,
  );
});
