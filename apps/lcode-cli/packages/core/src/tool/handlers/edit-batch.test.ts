import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createFileSystemError,
  EditInputSchema,
  type FileSystemPort,
  type FileSystemWriteTextRequest,
} from "@lcode/contracts";
import { createReadFileStateKey } from "../read-file-state.js";
import type { ToolExecutionContext } from "../types.js";
import { editToolEntry } from "./edit.js";
import { createToolResultDisplay } from "../executor/result-display.js";
import { createToolRegistry } from "../registry.js";
import { createToolExecutor } from "../executor/impl.js";
import { PermissionService } from "../../permission/service.js";

const ROOT = resolve("batch-edit-fixture");
const FILE = join(ROOT, "source.ts");
function fixture(initial = "alpha\nbeta\ngamma\n", file = FILE) {
  let current = initial;
  let revision = { id: "initial", mtimeMs: 1, sizeBytes: Buffer.byteLength(initial) };
  const writes: FileSystemWriteTextRequest[] = [];
  const ctx = {
    toolCallId: "fixture",
    sessionId: "fixture",
    traceId: "fixture",
    workingDirectory: ROOT,
    workspaceRoot: ROOT,
    runtimeScope: "main",
    readFileState: new Map(),
    fileSystemPort: {
      stat: async () => ({
        path: file,
        kind: "file",
        sizeBytes: Buffer.byteLength(current),
        revision,
      }),
      readTextFile: async () => ({
        path: file,
        content: current,
        encoding: "utf8",
        lineEndings: "LF",
        bytesRead: Buffer.byteLength(current),
        sizeBytes: Buffer.byteLength(current),
        truncated: false,
        revision,
      }),
      writeTextFile: async (
        input: FileSystemWriteTextRequest,
        options?: { signal?: AbortSignal },
      ) => {
        options?.signal?.throwIfAborted();
        assert.equal(input.atomic, true);
        if (input.expectedRevision?.id !== revision.id)
          throw createFileSystemError({ code: "stale_write", message: "fixture conflict" });
        writes.push(input);
        current = input.content;
        revision = { id: "updated", mtimeMs: 2, sizeBytes: Buffer.byteLength(current) };
        return { path: file, bytesWritten: Buffer.byteLength(current), revision };
      },
    } as FileSystemPort,
  } as ToolExecutionContext;
  ctx.readFileState!.set(createReadFileStateKey(file, 1, 2), {
    path: file,
    content: "alpha\nbeta",
    readAt: new Date(),
    revisionId: revision.id,
    mtimeMs: 1,
    sizeBytes: Buffer.byteLength(initial),
    offset: 1,
    limit: 2,
    isPartialView: false,
  });
  const run = (additional_edits?: unknown, extra: Record<string, unknown> = {}) =>
    editToolEntry.handler(
      {
        file_path: file,
        old_string: "alpha",
        new_string: "ALPHA",
        ...(additional_edits === undefined ? {} : { additional_edits }),
        ...extra,
      },
      ctx,
    );
  return {
    ctx,
    writes,
    run,
    text: () => current,
    race: () => {
      revision = { ...revision, id: "external", mtimeMs: 2 };
    },
  };
}

test("same-file replacements commit once, retain full diff and update the revision once", async () => {
  const f = fixture();
  const output = (await f.run([{ old_string: "gamma", new_string: "GAMMA" }])) as Record<
    string,
    unknown
  >;
  assert.equal(f.text(), "ALPHA\nbeta\nGAMMA\n");
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0]?.expectedRevision?.id, "initial");
  assert.equal(output.appliedEdits, 2);
  const display = createToolResultDisplay("Edit", output);
  assert.equal(display?.kind, "file_diff");
  const serialized = JSON.stringify(display);
  assert.match(serialized, /\+ALPHA/u);
  assert.match(serialized, /\+GAMMA/u);
  assert.equal([...f.ctx.readFileState!.values()].at(-1)?.revisionId, "updated");
});

test("later replacements see prior staged text and replace_all retains literal dollar handling", async () => {
  const f = fixture("alpha alpha\nbeta\n");
  await f.run([{ old_string: "ALPHA", new_string: "$&", replace_all: true }], {
    replace_all: true,
  });
  assert.equal(f.text(), "$& $&\nbeta\n");
  assert.equal(f.writes.length, 1);
});

test("later not-found, ambiguous and no-change failures leave the entire file unchanged", async () => {
  for (const [old_string, new_string, errorCode] of [
    ["missing", "new", 8],
    ["beta", "beta", 1],
  ] as const) {
    const f = fixture();
    const output = (await f.run([{ old_string, new_string }])) as {
      result: boolean;
      errorCode: number;
      failedEditIndex: number;
      message: string;
    };
    assert.equal(output.result, false);
    assert.equal(output.errorCode, errorCode);
    assert.equal(output.failedEditIndex, 1);
    assert.match(output.message, /2 of 2/u);
    assert.equal(f.text(), "alpha\nbeta\ngamma\n");
    assert.equal(f.writes.length, 0);
  }
  const f = fixture("alpha\nbeta beta\n");
  const output = (await f.run([{ old_string: "beta", new_string: "BETA" }])) as {
    errorCode: number;
  };
  assert.equal(output.errorCode, 9);
  assert.equal(f.writes.length, 0);
});

test("legacy single input keeps the old result shape and stale/partial states still fail", async () => {
  const f = fixture();
  const output = (await f.run()) as Record<string, unknown>;
  assert.equal(output.oldString, "alpha");
  assert.equal(output.newString, "ALPHA");
  assert.equal(output.appliedEdits, undefined);
  for (const partial of [true, false]) {
    const g = fixture();
    if (partial) [...g.ctx.readFileState!.values()][0]!.isPartialView = true;
    else g.race();
    const failure = (await g.run([{ old_string: "beta", new_string: "BETA" }])) as {
      result: boolean;
      errorCode: number;
    };
    assert.equal(failure.result, false);
    assert.equal(failure.errorCode, partial ? 6 : 7);
    assert.equal(g.writes.length, 0);
  }
});

test("batch validation normalizes empty/null additional_edits while rejecting ignored fields, oversized arrays and excessive UTF-8 before I/O", async () => {
  const base = { file_path: FILE, old_string: "alpha", new_string: "ALPHA" };
  for (const emptyBatch of [[], null]) {
    const parsed = EditInputSchema.safeParse({
      ...base,
      replace_all: null,
      additional_edits: emptyBatch,
    });
    assert.equal(parsed.success, true);
    if (parsed.success) assert.equal(parsed.data.additional_edits, undefined);
  }
  for (const additional_edits of [
    Array.from({ length: 32 }, () => ({ old_string: "x", new_string: "y" })),
    [{ old_string: "x", new_string: "y", unknown: true }],
    [{ old_string: "x", new_string: "界".repeat(400_000) }],
  ]) {
    assert.equal(EditInputSchema.safeParse({ ...base, additional_edits }).success, false);
  }
  assert.equal(EditInputSchema.safeParse({ ...base, ignored_batch: [] }).success, false);
  const f = fixture();
  f.ctx.fileSystemPort!.stat = async () => {
    throw new Error("must validate before I/O");
  };
  await assert.rejects(
    f.run(Array.from({ length: 32 }, () => ({ old_string: "x", new_string: "y" }))),
  );
});

test("cancellation and a write-time revision conflict cannot commit staged replacements", async () => {
  for (const cancel of [true, false]) {
    const f = fixture();
    f.ctx.fileSystemPort!.writeTextFile = async () => {
      if (cancel) throw new DOMException("cancelled", "AbortError");
      throw createFileSystemError({ code: "stale_write", message: "external writer" });
    };
    await assert.rejects(f.run([{ old_string: "beta", new_string: "BETA" }]));
    assert.equal(f.text(), "alpha\nbeta\ngamma\n");
    assert.equal(f.writes.length, 0);
  }
});

test("real executor denial and a revision change during approval cannot commit a batch", async () => {
  for (const deny of [true, false]) {
    const f = fixture();
    let approvals = 0;
    const registry = createToolRegistry();
    registry.register({
      ...editToolEntry,
      metadata: { ...editToolEntry.metadata, needsApproval: true },
      permission: { ...editToolEntry.permission!, alwaysAsk: true, needsApproval: true },
    });
    const executor = createToolExecutor({
      registry,
      sessionId: "fixture" as never,
      permissionService: new PermissionService(),
      getMode: () => "yolo",
      getWorkingDirectory: () => ROOT,
      getWorkspaceRoot: () => ROOT,
      fileSystemPort: f.ctx.fileSystemPort,
      readFileState: f.ctx.readFileState,
      emitEvent: async () => {},
      permissionBroker: {
        requestPermission: async () => {
          approvals++;
          if (!deny) f.race();
          return { decision: deny ? "deny" : "allow" };
        },
      } as never,
    });
    const result = await executor.execute({
      id: "batch",
      name: "Edit",
      input: {
        file_path: FILE,
        old_string: "alpha",
        new_string: "ALPHA",
        additional_edits: [{ old_string: "gamma", new_string: "GAMMA" }],
      },
    });
    assert.equal(result.success, false);
    assert.equal(approvals, 1);
    assert.equal(f.writes.length, 0);
    assert.equal(f.text(), "alpha\nbeta\ngamma\n");
  }
});

test("batch creation uses one expectedMissing write and failed follow-up creation writes nothing", async () => {
  for (const valid of [true, false]) {
    const f = fixture("");
    const writes: FileSystemWriteTextRequest[] = [];
    f.ctx.fileSystemPort!.stat = async () => {
      throw createFileSystemError({ code: "not_found", message: "fixture missing" });
    };
    f.ctx.fileSystemPort!.writeTextFile = async (input) => {
      writes.push(input);
      return { path: FILE, bytesWritten: Buffer.byteLength(input.content) };
    };
    const output = (await f.run([{ old_string: valid ? "seed" : "missing", new_string: "final" }], {
      old_string: "",
      new_string: "seed",
    })) as { result?: boolean };
    assert.equal(writes.length, valid ? 1 : 0);
    if (valid) {
      assert.equal(writes[0]?.expectedMissing, true);
      assert.equal(writes[0]?.content, "final");
    } else assert.equal(output.result, false);
  }
});

test("batch memory edits retain the original one-write origin stamping path", async () => {
  const memoryFile = join(ROOT, "preference.md");
  const initial = "---\nname: fixture\nmetadata:\n  type: feedback\n---\nalpha\nbeta\n";
  const f = fixture(initial, memoryFile);
  f.ctx.memoryRoot = ROOT;
  f.ctx.readFileState!.clear();
  f.ctx.readFileState!.set(createReadFileStateKey(memoryFile, 1, undefined), {
    path: memoryFile,
    content: initial,
    readAt: new Date(),
    revisionId: "initial",
    mtimeMs: 1,
    sizeBytes: Buffer.byteLength(initial),
    isPartialView: false,
  });
  await f.run([{ old_string: "beta", new_string: "BETA" }]);
  assert.equal(f.writes.length, 1);
  assert.match(f.text(), /originSessionId: fixture/u);
  assert.match(f.text(), /type: feedback/u);
  assert.match(f.text(), /ALPHA\nBETA/u);
});
