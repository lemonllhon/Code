import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createFileSystemError,
  EditOutputSchema,
  WriteOutputSchema,
  type FileSystemPort,
  type LspPort,
  type LspQuery,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "../executor/impl.js";
import { resolveSnapshotTimeoutMs } from "../executor/edit-diagnostic-feedback.js";
import type { ToolExecutorOptions } from "../executor/types.js";
import { createReadFileStateKey } from "../read-file-state.js";
import { createToolRegistry } from "../registry.js";
import { registerBuiltInTools } from "./index.js";

const root = resolve("diagnostics-fixture");
const route = {
  workspaceRoot: root,
  workspaceIdentity: "fixture-identity",
  remoteSessionId: "fixture-remote",
};
const file = join(root, "source.ts");
const initial = "alpha\nbeta\n";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const issue = (message: string, line = 1) => ({
  message,
  severity: 1 as const,
  code: "123",
  source: "ts",
  range: { start: { line, character: 1 }, end: { line, character: 2 } },
});

function fixture(
  options: {
    previewPatch?: string;
    create?: boolean;
    crlf?: boolean;
    path?: string;
    noRead?: boolean;
    conflict?: boolean;
    onWrite?: () => void;
    response?: (value: LspResult, written: boolean, signal?: AbortSignal) => Promise<LspResult>;
    executor?: Partial<ToolExecutorOptions>;
  } = {},
) {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  const target = options.path ?? file;
  const calls: string[] = [];
  const queries: LspQuery[] = [];
  const traces: unknown[] = [];
  const readFileState = new Map();
  const revision = { id: "read", mtimeMs: 1, sizeBytes: initial.length };
  let written = false;
  let text = initial;
  if (!options.noRead && !options.create) {
    readFileState.set(createReadFileStateKey(target, 1, undefined), {
      path: target,
      content: text,
      readAt: new Date(),
      isPartialView: false,
      revisionId: revision.id,
    });
  }
  const read = async () => {
    if (options.create) throw createFileSystemError({ code: "not_found", message: "missing" });
    return {
      path: target,
      kind: "file",
      content: text,
      lineEndings: options.crlf ? "CRLF" : "LF",
      sizeBytes: initial.length,
      revision,
    };
  };
  const fileSystemPort = {
    stat: read,
    readTextFile: read,
    async writeTextFile(request) {
      calls.push("write");
      if (options.conflict) throw createFileSystemError({ code: "stale_write", message: "race" });
      written = true;
      text = request.content;
      options.onWrite?.();
      return { path: target, bytesWritten: text.length, revision: { ...revision, id: "written" } };
    },
  } as FileSystemPort;
  const lspPort: LspPort = {
    availableFor: (path) => path === root,
    async query(request, queryOptions) {
      if (request.operation === "previewRename" && options.previewPatch)
        return previewResult(options.previewPatch);
      calls.push(written ? "after" : "before");
      queries.push(request);
      traces.push(queryOptions?.trace?.traceId);
      const value: LspResult = {
        operation: "diagnostics",
        status: "ok",
        omitted: 0,
        truncated: false,
        version: 1,
        sourceHash: hash(options.crlf ? text.replaceAll("\n", "\r\n") : text),
        diagnostics: written
          ? [issue("moved", 2), issue("added")]
          : [issue("moved"), issue("moved", 2), issue("gone")],
      };
      return options.response ? options.response(value, written, queryOptions?.signal) : value;
    },
  };
  const executor = createToolExecutor({
    registry,
    sessionId: "fixture" as never,
    mode: "yolo",
    permissionService: new PermissionService(),
    workingDirectory: root,
    ...route,
    readFileState,
    fileSystemPort,
    lspPort,
    emitEvent: async () => {},
    ...options.executor,
  });
  const edit = { old_string: options.create ? "" : "alpha", new_string: "header\nALPHA" };
  const write = { content: "header\nALPHA\n" };
  const run = (name: "Edit" | "Write", extra = {}, settings = {}) => {
    const input = { file_path: target, ...(name === "Edit" ? edit : write), ...extra };
    return executor.execute({ id: "change", name, input }, settings);
  };
  return { calls, queries, traces, readFileState, registry, run, executor };
}

test("semantic patch verifies committed text without conflating post-check failures with writes", async () => {
  const patch =
    "*** Begin Patch\n*** Update File: source.ts\n@@\n-alpha\n+ALPHA\n beta\n*** End Patch";
  for (const outcome of ["resolved", "added", "failed", "partial", "cancelled"]) {
    const f = fixture({
      previewPatch: patch,
      response: async (value, written) => {
        if (written && outcome === "failed") throw new Error("server failed");
        if (written && outcome === "cancelled")
          throw Object.assign(new Error(), { code: "cancelled" });
        if (written && outcome === "partial")
          return { ...value, status: "partial", diagnostics: [] };
        if (outcome === "added") return value;
        return written ? { ...value, status: "empty", diagnostics: [] } : value;
      },
    });
    const input = {
      operation: "previewRename",
      file_path: file,
      line: 1,
      character: 1,
      new_name: "ALPHA",
    };
    const preview = await f.executor.execute({ id: "preview", name: "LSP", input });
    const digest = JSON.parse(String(preview.modelContent)).preview.digest;
    assert.notEqual(digest, hash(patch));
    const semantic = {
      operation: input.operation,
      file_path: file,
      line: 1,
      character: 1,
      query: "ALPHA",
      digest,
    };
    const result = await f.executor.execute({
      id: "patch",
      name: "ApplyPatch",
      input: { patch, semantic },
    });
    assert.equal(result.success, true, JSON.stringify(result.error));
    assert.deepEqual(f.calls, ["before", "write", "after"]);
    const expected =
      outcome === "resolved"
        ? /resolved=3/
        : outcome === "added"
          ? /added=1 existing=1 resolved=2/
          : /unverified/i;
    assert.match(String(result.modelContent), expected);
  }
});

function previewResult(patch: string): LspResult {
  return {
    operation: "previewRename",
    status: "ok",
    omitted: 0,
    truncated: false,
    preview: {
      text: "ALPHA",
      patch,
      digest: hash(patch),
      files: [{ file_path: "source.ts", before: hash(initial), after: hash("ALPHA\nbeta\n") }],
    },
  };
}

test("Edit batch and Write compare a single committed version and expose the delta to the model", async () => {
  for (const name of ["Edit", "Write"] as const) {
    const f = fixture({ crlf: true });
    const result = await f.run(
      name,
      name === "Edit" ? { additional_edits: [{ old_string: "beta", new_string: "BETA" }] } : {},
    );
    assert.equal(result.success, true, JSON.stringify(result.error));
    assert.deepEqual(f.calls, ["before", "write", "after"]);
    assert.ok(f.traces[0] && f.traces[0] === f.traces[1]);
    for (const query of f.queries) {
      assert.deepEqual(query, {
        filePath: file,
        operation: "diagnostics",
        includeSourceHash: true,
        position: { line: 0, character: 0 },
        ...route,
      });
    }
    assert.equal(result.display?.kind, "file_diff");
    const data = compared(result.output);
    assert.deepEqual([data.added.count, data.existing.count, data.resolved.count], [1, 1, 2]);
    assert.equal(data.existing.items[0]?.line, 2);
    assert.equal(data.resolved.items[0]?.line, 1);
    assert.equal(data.added.items[0]?.message, "added");
    assert.match(String(result.modelContent), /gone/);
    assert.match(String(result.modelContent), /updated successfully/);
    assert.equal(String(result.modelContent).includes(root), false);
  }
});

function compared(output: unknown) {
  const data = EditOutputSchema.or(WriteOutputSchema).parse(output).diagnostics;
  assert.equal(data?.status, "compared");
  return data;
}

test("creation skips missing file; complete empty results can resolve old diagnostics", async () => {
  for (const name of ["Edit", "Write"] as const) {
    const f = fixture({ create: true });
    const result = await f.run(name);
    assert.deepEqual(f.calls, ["write", "after"]);
    assert.equal(compared(result.output).added.count, 2);
  }
  const f = fixture({
    response: async (data, written) =>
      written ? { ...data, status: "empty", diagnostics: [] } : data,
  });
  const result = await f.run("Edit");
  assert.equal(compared(result.output).resolved.count, 3);
});

test("new duplicates do not consume a stationary match and moved diagnostics keep their identity", async () => {
  const f = fixture({
    response: async (data, written) => ({
      ...data,
      diagnostics: written
        ? [issue("duplicate", 1), issue("duplicate", 2), issue("shift", 3)]
        : [issue("duplicate", 2), issue("shift", 1)],
    }),
  });
  const delta = compared((await f.run("Edit")).output);
  assert.deepEqual(
    delta.added.items.map((item) => item.line),
    [1],
  );
  assert.deepEqual(
    delta.existing.items.map((item) => item.line),
    [2, 3],
  );
  assert.equal(delta.resolved.count, 0);
});

test("registration, read permissions, exposure, hooks and target root constrain automatic queries", async () => {
  for (const name of ["LSP", "Read"]) {
    const unregistered = fixture();
    unregistered.registry.unregister(name);
    const denied = fixture({
      executor: {
        permissionService: new PermissionService({
          allowedTools: new Set(),
          disallowedTools: new Set([name]),
        }),
      },
    });
    const hidden = fixture();
    const response = await hidden.run(
      "Write",
      {},
      {
        capabilityRequest: {
          admit: (tool: string) => (tool === name ? "not_exposed" : undefined),
        },
      },
    );
    assert.equal(response.success, true);
    assert.deepEqual(hidden.calls, ["write"]);
    for (const f of [unregistered, denied]) {
      assert.equal((await f.run("Edit")).success, true);
      assert.deepEqual(f.calls, ["write"]);
    }
  }
  const disabled = fixture({
    executor: {
      lspPort: {
        availableFor: () => false,
        query: async () => {
          disabled.calls.push("unexpected");
          throw Error();
        },
      },
    },
  });
  const hook = fixture({
    executor: { hookRunner: { run: async () => ({ additionalContexts: [] }) } },
  });
  const ambiguous = fixture({
    executor: {
      resolveProjectToolScope: (name) => {
        if (name === "LSP") throw Error("ambiguous");
        return { directoryInstructionTarget: { memberId: "selected", memberRoot: root } };
      },
    },
  });
  for (const f of [
    disabled,
    hook,
    ambiguous,
    fixture({ path: resolve(root, "..", "outside.ts") }),
  ]) {
    const result = await f.run("Write");
    assert.equal(result.success, true);
    assert.deepEqual(f.calls, ["write"]);
    if (f === hook) assert.match(String(result.modelContent), /LSP.*diagnostics/);
  }
});

test("project ask and deny rules are rechecked for the same target even in yolo", async () => {
  for (const behavior of ["ask", "deny"]) {
    for (const toolName of ["Read", "LSP"]) {
      for (const revoked of [false, true]) {
        let blocked = !revoked;
        const f = fixture({
          onWrite: () => {
            blocked = true;
          },
          executor: {
            sessionStore: {
              getSession: async () => ({ projectID: "project" }),
              getProjectPermission: async () =>
                blocked
                  ? { version: 1, [behavior]: [{ toolName, ruleContent: "source.ts" }] }
                  : null,
            } as never,
          },
        });
        const result = await f.run("Edit");
        assert.equal(result.success, true);
        assert.deepEqual(f.calls, revoked ? ["before", "write"] : ["write"]);
        assert.doesNotMatch(String(result.modelContent), /gone/);
      }
    }
  }
});

test("invalid reads and failed replacement do not query; failed commit has no after snapshot", async () => {
  for (const name of ["Edit", "Write"] as const) {
    const unread = fixture({ noRead: true });
    assert.equal((await unread.run(name)).success, false);
    assert.deepEqual(unread.calls, []);
    const race = fixture({ conflict: true });
    assert.equal((await race.run(name)).success, false);
    assert.deepEqual(race.calls, ["before", "write"]);
  }
  const f = fixture();
  assert.equal((await f.run("Edit", { old_string: "missing" })).success, false);
  assert.deepEqual(f.calls, []);
});

test("errors, partial data and stale hashes do not imply a clean result or fail a committed write", async () => {
  for (const after of [false, true]) {
    for (const mode of ["error", "partial", "missing", "stale"]) {
      const f = fixture({
        response: async (data, written) => {
          if (written !== after) return data;
          if (mode === "error") throw Error("/private/unexpected");
          if (mode === "partial") return { ...data, status: "partial", truncated: true };
          return { ...data, sourceHash: mode === "missing" ? undefined : hash("old") };
        },
      });
      const result = await f.run("Write");
      assert.equal(result.success, true);
      assert.equal(result.fileMutation?.path, file);
      assert.equal(WriteOutputSchema.parse(result.output).diagnostics?.status, "unavailable");
      assert.doesNotMatch(String(result.modelContent), /private|gone|compared/);
    }
  }
});

test("abort during after-query preserves success even if the port ignores cancellation", async () => {
  const controller = new AbortController();
  const f = fixture({
    response: async (data, written) => {
      if (!written) return data;
      controller.abort();
      return new Promise(() => {});
    },
  });
  const result = await f.run("Edit", {}, { signal: controller.signal });
  assert.deepEqual(f.calls, ["before", "write", "after"]);
  assert.equal(result.success, true);
  assert.equal(result.fileMutation?.path, file);
  assert.equal([...f.readFileState.values()].at(-1)?.revisionId, "written");
  assert.doesNotMatch(String(result.modelContent), /gone/);
});

test("bounded samples and counts omit absolute paths while preserving scoped/relative module errors", async () => {
  const f = fixture({
    create: true,
    response: async (data) => ({
      ...data,
      diagnostics: Array.from({ length: 10 }, (_, i) => ({
        ...issue(
          i === 0
            ? "unknown /private/source.ts"
            : i === 1
              ? "Cannot find module '@lcode/shared' or './utils/helper'."
              : "长".repeat(500),
        ),
        code: i === 1 ? "2307" : "file:///private/message",
        source: i === 1 ? "ts" : String.raw`C:\private\server`,
      })),
    }),
  });
  const result = await f.run("Write");
  const delta = compared(result.output);
  assert.equal(delta.added.count, 10);
  assert.equal(delta.added.items.length, 5);
  assert.equal(
    delta.added.items[1]!.message,
    "Cannot find module '@lcode/shared' or './utils/helper'.",
  );
  assert.ok(delta.added.items[2]!.message.length <= 256);
  assert.equal((JSON.stringify(delta) + result.modelContent).includes("private"), false);
});

test("after-query times out independently and releases its read lease; late replies do not change the result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<LspResult>();
  const locks: string[] = [];
  const f = fixture({
    executor: {
      toolOperationAdmission: {
        acquire: async ({ toolName }) => {
          locks.push(toolName);
          return () => {
            locks.push(`release ${toolName}`);
          };
        },
      },
    },
    response: async (data, written, signal) => {
      if (!written) return data;
      waiting.resolve(signal!);
      return late.promise;
    },
  });
  const result = f.run("Write");
  const signal = await waiting.promise;
  t.mock.timers.tick(5_000);
  assert.equal(signal.aborted, true);
  const completed = await result;
  assert.equal(completed.success, true);
  assert.deepEqual(locks, ["Write", "release Write", "LSP", "release LSP"]);
  late.reject(Error("late response"));
  assert.equal(WriteOutputSchema.parse(completed.output).diagnostics?.status, "unavailable");
});

test("resolveSnapshotTimeoutMs assigns tiered diagnostic budgets by language cost", async (t) => {
  for (const standard of ["a.ts", "a.tsx", "a.js", "a.py", "a.go", "a.php", "a.dart", "a.txt"]) {
    assert.equal(resolveSnapshotTimeoutMs(standard), 4_000, standard);
  }
  for (const indexed of ["a.rs", "a.c", "a.h", "a.cpp", "a.hpp", "a.vue", "A.RS", "A.VUE"]) {
    assert.equal(resolveSnapshotTimeoutMs(indexed), 8_000, indexed);
  }
  for (const heavy of ["Main.java", "Program.cs", "APP.JAVA", "SERVICE.CS"]) {
    assert.equal(resolveSnapshotTimeoutMs(heavy), 12_000, heavy);
  }

  // Heavy Java file gets 12s budget: still alive at 5s, aborts after 12s
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<LspResult>();
  const f = fixture({
    path: join(root, "Main.java"),
    response: async (data, written, signal) => {
      if (!written) return data;
      waiting.resolve(signal!);
      return late.promise;
    },
  });
  const result = f.run("Write");
  const signal = await waiting.promise;
  t.mock.timers.tick(5_000);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(7_001);
  assert.equal(signal.aborted, true);
  const completed = await result;
  assert.equal(completed.success, true);
  late.reject(Error("late response"));
  assert.equal(WriteOutputSchema.parse(completed.output).diagnostics?.status, "unavailable");
});
