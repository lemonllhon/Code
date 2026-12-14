import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildRemoteWorkspaceIdentity,
  encodeProjectNativeValue,
  type ProjectContextSnapshot,
  type ProjectNativeRequest,
} from "@lcode/shared";
import { createProjectToolRouting, selectProjectToolMember } from "./project-routing.js";
import { resolveWorkspacePath } from "./path-policy.js";
import { createToolExecutor } from "./executor/impl.js";
import { ToolRegistryImpl } from "./registry.js";
import { PermissionService } from "../permission/service.js";
import { createBashToolEntry } from "./handlers/bash.js";
import { readToolEntry } from "./handlers/read.js";

function fixture(): ProjectContextSnapshot {
  const members = ["local", "A", "B"].map((id) => ({
    memberId: id,
    label: id,
    role: "",
    description: "",
    sourcePath: "/app",
    workspacePath: "/app",
    routeToken: id,
    ...(id === "local"
      ? {}
      : {
          workspaceIdentity: buildRemoteWorkspaceIdentity("/app", {
            kind: "ssh",
            host: `${id}.example.test`,
            username: "dev",
          }),
        }),
  }));
  return {
    version: 1,
    projectId: "mixed",
    revision: 1,
    name: "Mixed",
    description: "",
    origin: { workspacePath: "/app" },
    execution: { ...members[2]! },
    members,
  };
}
test("each accepted snapshot resets primary cwd and an older scope cannot write the next scope's cwd", () => {
  let snapshot = fixture();
  const routing = createProjectToolRouting({
    ownerId: "generation",
    snapshot: () => snapshot,
    call: async () => null,
  });
  const oldScope = routing.resolve("Bash", {})!;
  oldScope.setWorkingDirectory!("/app/nested");
  assert.equal(
    oldScope.getWorkingDirectory!(),
    "/app",
    "an admitted tool freezes its cwd before permission",
  );
  assert.equal(routing.resolve("Bash", {})!.getWorkingDirectory!(), "/app/nested");
  snapshot = structuredClone(snapshot);
  const nextScope = routing.resolve("Bash", {})!;
  assert.equal(nextScope.getWorkingDirectory!(), "/app");
  oldScope.setWorkingDirectory!("/app/stale");
  assert.equal(routing.resolve("Bash", {})!.getWorkingDirectory!(), "/app");
});
test("default uses primary device; explicit member resolves same paths; ambiguous and foreign selectors fail closed", () => {
  const snapshot = fixture();
  assert.equal(selectProjectToolMember(snapshot, {}).memberId, "B");
  assert.equal(selectProjectToolMember(snapshot, { projectMemberId: null }).memberId, "B");
  assert.equal(selectProjectToolMember(snapshot, { file_path: "relative.txt" }).memberId, "B");
  assert.equal(
    selectProjectToolMember(snapshot, { projectMemberId: "A", cwd: "/app" }).memberId,
    "A",
  );
  assert.throws(() => selectProjectToolMember(snapshot, { cwd: "/app/src" }), /Ambiguous/);
  assert.throws(
    () => selectProjectToolMember(snapshot, { projectMemberId: "other" }),
    /accepted project/,
  );
  assert.equal(
    resolveWorkspacePath({
      inputPath: "src/file.ts",
      workingDirectory: "/app",
      workspaceRoot: "/app",
      operation: "read",
    }),
    "/app/src/file.ts",
  );
  assert.equal(
    resolveWorkspacePath({
      inputPath: "src/file.ts",
      workingDirectory: "C:\\app",
      workspaceRoot: "C:\\app",
      operation: "read",
    }),
    "C:\\app\\src\\file.ts",
  );
});

test("bound ports retain device, revision payload, binary bytes, failures and background owner after primary changes", async () => {
  const snapshot = fixture();
  const requests: ProjectNativeRequest[] = [];
  const routing = createProjectToolRouting({
    ownerId: "chat",
    snapshot: () => snapshot,
    call: async (request) => {
      requests.push(request);
      if (request.operation.method === "readBinaryFile")
        return encodeProjectNativeValue({
          bytes: new Uint8Array([0, 255]),
          at: new Date("2026-01-01T00:00:00Z"),
        });
      if (request.operation.method === "writeTextFile")
        return encodeProjectNativeValue({
          $nativeFailure: true,
          message: "revision mismatch",
          code: "revision_conflict",
        });
      if (request.operation.method === "runBashWithBackgroundLifecycle")
        return { kind: "backgrounded", task: { taskId: "task-A" } };
      return encodeProjectNativeValue({ exitCode: 17, stdout: { text: request.routeToken } });
    },
  });
  const target = routing.resolve("Bash", { projectMemberId: "A" })!;
  const execution = target.executionPort!;
  await execution.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "test",
        shellOverride: { executable: "C:\\fake.exe", args: [] },
      },
      cwd: "/app",
    } as never,
    { mode: "explicit" },
  );
  snapshot.execution = { ...snapshot.members[0]! };
  const background = await routing.backgroundExecution.getBackgroundTask!("task-A");
  assert.equal((background as unknown as { stdout: { text: string } }).stdout.text, "A");
  await routing.backgroundExecution.cancelBackgroundTask!("task-A");
  assert.equal(requests.at(-1)!.routeToken, "A");
  assert.doesNotMatch(JSON.stringify(requests[0]), /fake.exe/);
  const bytes = await target.fileSystemPort!.readBinaryFile({ path: "/app/file" });
  assert.ok((bytes as unknown as { at: Date }).at instanceof Date);
  await assert.rejects(
    target.fileSystemPort!.writeTextFile({
      path: "/app/file",
      content: "changed",
      expectedRevision: "old",
    } as never),
    { code: "revision_conflict" },
  );
  assert.equal(requests.at(-1)!.routeToken, "A");
});

test("cancellation sends an explicit cancel to the exact native request owner", async () => {
  const snapshot = fixture();
  const requests: ProjectNativeRequest[] = [];
  let finish!: () => void;
  const routing = createProjectToolRouting({
    ownerId: "chat",
    snapshot: () => snapshot,
    call: async (request) => {
      requests.push(request);
      if (request.operation.method === "cancelCall") {
        finish();
        return null;
      }
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return null;
    },
  });
  const controller = new AbortController();
  const running = routing
    .resolve("Bash", {})!
    .executionPort!.run(
      { command: { mode: "argv", file: "fixture" } },
      { signal: controller.signal },
    );
  controller.abort();
  await running;
  assert.equal(requests[1]!.callId, requests[0]!.callId);
  assert.equal(requests[1]!.routeToken, "B");
  assert.equal(requests[1]!.operation.method, "cancelCall");
});

test("real Bash executor selects device before strict validation and permission, without invoking origin execution", async () => {
  const snapshot = fixture();
  const requests: ProjectNativeRequest[] = [];
  const registry = new ToolRegistryImpl();
  registry.register(createBashToolEntry({ embeddedSearchEnabled: false }));
  const routing = createProjectToolRouting({
    ownerId: "chat-native-generation",
    snapshot: () => snapshot,
    call: async (request) => {
      requests.push(request);
      return encodeProjectNativeValue({
        kind: "foreground",
        result: {
          status: "completed",
          exitCode: 0,
          stdout: { text: request.routeToken, bytes: 1, truncated: false },
          stderr: { text: "", bytes: 0, truncated: false },
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
    },
  });
  const executor = createToolExecutor({
    registry,
    sessionId: "chat" as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: () => "C:\\origin",
    getWorkspaceRoot: () => "C:\\origin",
    resolveProjectToolScope: routing.resolve,
    executionPort: {
      run: async () => {
        throw new Error("origin must not execute");
      },
    },
  });
  const explicit = await executor.execute({
    id: "explicit",
    name: "Bash",
    input: { command: "pwd", description: "Inspect selected folder", projectMemberId: "A" },
  });
  assert.equal(explicit.success, true, JSON.stringify(explicit));
  assert.equal(requests[0]!.routeToken, "A");
  const defaultCall = await executor.execute({
    id: "default",
    name: "Bash",
    input: { command: "pwd", description: "Inspect primary folder", projectMemberId: null },
  });
  assert.equal(defaultCall.success, true, JSON.stringify(defaultCall));
  assert.equal(requests[1]!.routeToken, "B");
  const ambiguous = await executor.execute({
    id: "ambiguous",
    name: "Bash",
    input: { command: "pwd", cwd: "/app", description: "Ambiguous directory" },
  });
  assert.equal(ambiguous.success, false);
  assert.equal(requests.length, 2);
  for (const projectMemberId of ["local", "A", "local", "B"]) {
    const result = await executor.execute({
      id: `same-chat-${projectMemberId}-${requests.length}`,
      name: "Bash",
      input: { command: "pwd", projectMemberId },
    });
    assert.equal(result.success, true);
    assert.equal(requests.at(-1)!.routeToken, projectMemberId);
  }
});

test("one frozen scope can read and write between local and remote members in either direction", async () => {
  const snapshot = fixture();
  const contents = new Map([
    ["local", "local-v1"],
    ["A", "remote-v1"],
    ["B", "independent-device"],
  ]);
  const seen: string[] = [];
  const routing = createProjectToolRouting({
    ownerId: "same-chat",
    snapshot: () => snapshot,
    call: async (request) => {
      seen.push(`${request.routeToken}:${request.operation.method}`);
      const args = request.operation.args[0] as { path: string; content?: string };
      assert.equal(args.path, "/app/file.txt");
      if (request.operation.method === "readTextFile")
        return { content: contents.get(request.routeToken)! };
      if (request.operation.method === "writeTextFile") {
        contents.set(request.routeToken, args.content!);
        return null;
      }
      throw new Error("Unexpected operation");
    },
  });
  const copy = async (source: string, destination: string) => {
    const input = routing.resolve("Read", { projectMemberId: source })!.fileSystemPort!;
    const output = routing.resolve("Write", { projectMemberId: destination })!.fileSystemPort!;
    const text = await input.readTextFile({ path: "/app/file.txt" });
    await output.writeTextFile({ path: "/app/file.txt", content: text.content });
  };
  await copy("local", "A");
  assert.equal(contents.get("A"), "local-v1");
  contents.set("A", "remote-v2");
  await copy("A", "local");
  assert.equal(contents.get("local"), "remote-v2");
  assert.equal(contents.get("B"), "independent-device");
  await copy("A", "B");
  contents.set("B", "other-remote-v3");
  await copy("B", "A");
  assert.equal(contents.get("A"), "other-remote-v3");
  assert.equal(contents.get("local"), "remote-v2");
  assert.deepEqual(seen, [
    "local:readTextFile",
    "A:writeTextFile",
    "A:readTextFile",
    "local:writeTextFile",
    "A:readTextFile",
    "B:writeTextFile",
    "B:readTextFile",
    "A:writeTextFile",
  ]);
  assert.equal(
    routing.resolve("Bash", {})!.workspaceIdentity,
    snapshot.execution.workspaceIdentity,
  );
});

test("strict-provider null selector preserves standalone CLI native execution without a project router", async () => {
  const registry = new ToolRegistryImpl();
  registry.register(createBashToolEntry({ embeddedSearchEnabled: false }));
  let calls = 0;
  const result = {
    status: "completed" as const,
    exitCode: 0,
    stdout: { text: "local", bytes: 5, truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    startedAt: new Date(),
    completedAt: new Date(),
  };
  const executor = createToolExecutor({
    registry,
    sessionId: "standalone" as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: () => process.cwd(),
    getWorkspaceRoot: () => process.cwd(),
    executionPort: {
      run: async () => {
        calls++;
        return result;
      },
      runBashWithBackgroundLifecycle: async () => {
        calls++;
        return { kind: "foreground", result };
      },
    },
  });
  const outcome = await executor.execute({
    id: "no-project",
    name: "Bash",
    input: { command: "pwd", projectMemberId: null },
  });
  assert.equal(outcome.success, true, JSON.stringify(outcome));
  assert.equal(calls, 1);
});

test("image Read uses the selected device's bytes and rejects unsupported routing before IO", async () => {
  const snapshot = fixture();
  const requests: ProjectNativeRequest[] = [];
  const pixels = new Uint8Array([137, 80, 78, 71]);
  const routing = createProjectToolRouting({
    ownerId: "image-fixture",
    snapshot: () => snapshot,
    call: async (request) => {
      requests.push(request);
      assert.equal(request.operation.method, "readBinaryFile");
      return encodeProjectNativeValue({ content: pixels, sizeBytes: pixels.byteLength });
    },
  });
  const registry = new ToolRegistryImpl();
  registry.register(readToolEntry);
  const options = {
    registry,
    sessionId: "image-fixture" as never,
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getMode: () => "yolo" as const,
    getWorkingDirectory: () => "/app",
    getWorkspaceRoot: () => "/app",
    resolveProjectToolScope: routing.resolve,
    fileSystemPort: {
      readBinaryFile: async () => {
        throw new Error("origin IO must not run");
      },
    } as never,
    imageProcessorPort: {
      prepareForModel: async () => ({
        data: pixels,
        mediaType: "image/png",
        width: 1,
        height: 1,
        originalWidth: 1,
        originalHeight: 1,
        transformedSizeBytes: pixels.byteLength,
        resized: false,
        compressed: false,
        strategy: "none",
      }),
    } as never,
  };
  const executor = createToolExecutor(options);
  const result = await executor.execute({
    id: "image",
    name: "Read",
    input: { file_path: "/app/sample.png", projectMemberId: "A" },
  });
  assert.equal(result.success, true, JSON.stringify(result.error));
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.routeToken, "A");
  assert.equal(
    (result.output as { base64: string }).base64,
    Buffer.from(pixels).toString("base64"),
  );
  assert.match(JSON.stringify(result.modelContent), /image/);
  for (const resolveProjectToolScope of [undefined, () => undefined]) {
    const unavailable = createToolExecutor({ ...options, resolveProjectToolScope });
    const denied = await unavailable.execute({
      id: "unavailable",
      name: "Read",
      input: { file_path: "/app/sample.png", projectMemberId: "A" },
    });
    assert.equal(denied.success, false);
    assert.match(denied.error!.message, /routing is unavailable/);
  }
  assert.equal(
    requests.length,
    1,
    "unavailable selectors must not silently fall back to origin IO",
  );
});

test("read evidence survives a route token rotation and isolates same paths on different devices", () => {
  let snapshot = fixture();
  const routing = createProjectToolRouting({
    ownerId: "fixture",
    snapshot: () => snapshot,
    call: async () => null,
  });
  const get = (id: string) => routing.resolve("Read", { projectMemberId: id })!.readFileState!;
  const original = get("A");
  snapshot = structuredClone(snapshot);
  snapshot.members[1]!.routeToken = "rotated";
  assert.equal(get("A"), original);
  assert.notEqual(get("B"), original);
});

test("remote batch only runs on a target that confirms dispatch semantics", async () => {
  for (const supported of [false, true]) {
    const methods: string[] = [];
    const snapshot = fixture();
    const routing = createProjectToolRouting({
      ownerId: "batch",
      snapshot: () => snapshot,
      call: async (request) => {
        assert.equal(request.routeToken, "A");
        methods.push(request.operation.method);
        if (request.operation.method === "supportsConfirmedBatch") return supported;
        return encodeProjectNativeValue(undefined);
      },
    });
    const port = routing.resolve("BashBatch", { projectMemberId: "A" })!.executionPort!;
    await assert.rejects(
      port.runBatch!({ jobs: [{ id: "one", command: "echo one" }] }),
      supported ? /outcome_unknown/ : /upgrade or reconnect/,
    );
    assert.deepEqual(
      methods,
      supported ? ["supportsConfirmedBatch", "runBatch"] : ["supportsConfirmedBatch"],
    );
  }
});

test("remote batch cancellation after dispatch needs a terminal reply", async () => {
  const controller = new AbortController();
  const routing = createProjectToolRouting({
    ownerId: "batch",
    snapshot: () => fixture(),
    call: async ({ operation }) => {
      if (operation.method === "supportsConfirmedBatch") return true;
      if (operation.method === "cancelCall") return null;
      controller.abort();
      throw controller.signal.reason;
    },
  });
  const port = routing.resolve("BashBatch", { projectMemberId: "A" })!.executionPort!;
  await assert.rejects(
    port.runBatch!({ jobs: [{ id: "a", command: "echo a" }] }, { signal: controller.signal }),
    { code: "outcome_unknown" },
  );
});

test("LSP uses only the selected target and rejects stale replies", async () => {
  let snapshot = fixture();
  const routing = createProjectToolRouting({
    ownerId: "lsp",
    snapshot: () => snapshot,
    call: async (request) => {
      assert.equal(request.routeToken, "A");
      assert.equal(request.operation.port, "lsp");
      assert.equal(request.operation.method, "query");
      assert.deepEqual(request.operation.args, [
        { operation: "hover", filePath: "/app/a.ts", position: { line: 0, character: 0 } },
      ]);
      snapshot = structuredClone(snapshot);
      return { operation: "hover", status: "empty", hover: null, omitted: 0, truncated: false };
    },
  });
  const port = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  await assert.rejects(
    port.query({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      position: { line: 0, character: 0 },
      operation: "hover",
    }),
    /stale/i,
  );
});

test("Rust navigation opts into typed coverage on the selected target", async () => {
  const snapshot = fixture();
  const routing = createProjectToolRouting({
    ownerId: "rust",
    snapshot: () => snapshot,
    call: async ({ operation, routeToken }) => {
      assert.equal(routeToken, "A");
      assert.deepEqual(operation.args, [
        {
          operation: "findReferences",
          filePath: "lib.rs",
          position: { line: 0, character: 0 },
          includeSourceHash: true,
        },
      ]);
      return {
        operation: "findReferences",
        status: "partial",
        locations: [],
        truncated: false,
        omitted: 0,
        reasons: ["rust_workspace_incomplete"],
      };
    },
  });
  const port = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  const result = await port.query({
    operation: "findReferences",
    workspaceRoot: "/app",
    filePath: "lib.rs",
    position: { line: 0, character: 0 },
  });
  assert.deepEqual(result.reasons, ["rust_workspace_incomplete"]);
});

test("LSP requests source identity for revision-bound navigation", async () => {
  const snapshot = fixture();
  const routing = createProjectToolRouting({
    ownerId: "lsp-batch",
    snapshot: () => snapshot,
    call: async ({ operation }) => {
      assert.deepEqual(operation.args, [
        {
          operation: "hover",
          filePath: "a.ts",
          position: { line: 0, character: 0 },
          includeSourceHash: true,
        },
      ]);
      return {
        operation: "hover",
        hover: null,
        status: "empty",
        omitted: 0,
        truncated: false,
        sourceHash: "a".repeat(64),
      };
    },
  });
  const port = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  const output = await port.query({
    operation: "hover",
    filePath: "a.ts",
    position: { line: 0, character: 0 },
    workspaceRoot: "/app",
    includeSourceHash: true,
  });
  assert.equal(output.sourceHash, "a".repeat(64));
});

test("same project route observes target LSP grants and revocations on the next probe", async () => {
  const snapshot = fixture();
  let enabled = false;
  const routing = createProjectToolRouting({
    ownerId: "lsp-live",
    snapshot: () => snapshot,
    call: async ({ operation }) => {
      assert.equal(operation.method, "capabilities");
      return { version: 1, extensions: enabled ? [".ts"] : [] };
    },
  });
  for (enabled of [false, true, false]) {
    assert.equal(await routing.probeLsp(snapshot, new AbortController().signal), enabled);
  }
});

test("LSP cancellation interrupts a stalled target and uses the same call ID", async () => {
  const snapshot = fixture();
  const calls: ProjectNativeRequest[] = [];
  const routing = createProjectToolRouting({
    ownerId: "chat",
    snapshot: () => snapshot,
    call: async (request) => {
      calls.push(request);
      if (request.operation.method === "cancelCall") return null;
      return new Promise<never>(() => {});
    },
  });
  const abort = new AbortController();
  const probe = routing.probeLsp(snapshot, abort.signal);
  abort.abort();
  await assert.rejects(probe, { name: "AbortError" });
  for (const member of snapshot.members) {
    const pair = calls.filter((call) => call.routeToken === member.routeToken);
    assert.equal(pair.length, 2);
    assert.equal(pair[0]!.callId, pair[1]!.callId);
  }
});

test("project routing exposes queryBatch only when target advertises supportsBatch and guards stale replies", async () => {
  let snapshot = fixture();
  let supportsBatch = false;
  const methods: string[] = [];
  const routing = createProjectToolRouting({
    ownerId: "lsp-batch-route",
    snapshot: () => snapshot,
    call: async ({ operation, routeToken }) => {
      methods.push(`${routeToken}:${operation.method}`);
      if (operation.method === "capabilities") {
        return supportsBatch
          ? { version: 1, extensions: [".ts"], supportsBatch: true }
          : { version: 1, extensions: [".ts"] };
      }
      assert.equal(operation.method, "queryBatch");
      const reqItems = (operation.args[0] as { items: unknown[] }).items;
      return [
        {
          ok: true,
          result: {
            operation: "hover",
            status: "ok",
            hover: { text: "number" },
            sourceHash: "c".repeat(64),
            truncated: false,
            omitted: 0,
          },
        },
        { ok: false, code: "unsupported_operation" },
      ].slice(0, reqItems.length);
    },
  });

  // Older target without supportsBatch: lspPort.queryBatch is omitted for sequential fallback
  assert.equal(await routing.probeLsp(snapshot, new AbortController().signal), true);
  assert.equal(routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!.queryBatch, undefined);

  // Newer target advertising supportsBatch: queryBatch executes in one RPC
  supportsBatch = true;
  assert.equal(await routing.probeLsp(snapshot, new AbortController().signal), true);
  const port = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  assert.ok(port.queryBatch);
  const outcomes = await port.queryBatch({
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    includeSourceHash: true,
    items: [
      { operation: "hover", position: { line: 0, character: 0 } },
      { operation: "incomingCalls", position: { line: 0, character: 0 } },
    ],
  });
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0]!.ok, true);
  assert.deepEqual(outcomes[1], { ok: false, code: "unsupported_operation" });
  assert.ok(methods.includes("A:queryBatch"));

  // Stale snapshot after queryBatch started must reject
  const stalePort = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  snapshot = structuredClone(snapshot);
  await assert.rejects(
    stalePort.queryBatch!({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      items: [{ operation: "hover", position: { line: 0, character: 0 } }],
    }),
    /stale/i,
  );
});

test("project routing negotiates explicitCharacter bidirectionally and disambiguates duplicate line-start symbols on legacy 6.4.4/6.4.5 targets", async () => {
  const snapshot = fixture();
  let targetVersion: "6.4.4" | "6.4.5" | "6.4.6" | "6.4.7" = "6.4.4";
  const seenLspPayloads: unknown[] = [];
  const capArgsLog: unknown[][] = [];
  let binaryReadCount = 0;
  let fileBytes = Buffer.from("let uniqueSym = 1;\nfoo.foo;\n  foo.foo;", "utf8");
  let serverHashOverride: string | undefined;
  const currentTextHash = () =>
    serverHashOverride ??
    createHash("sha256")
      .update(new TextDecoder("utf-8", { fatal: true }).decode(fileBytes))
      .digest("hex");
  const routing = createProjectToolRouting({
    ownerId: "lsp-compat",
    snapshot: () => snapshot,
    call: async ({ operation }) => {
      if (operation.port === "filesystem" && operation.method === "readBinaryFile") {
        binaryReadCount++;
        const req = operation.args[0] as { path: string };
        return encodeProjectNativeValue({
          path: req.path,
          content: new Uint8Array(fileBytes),
          bytesRead: fileBytes.length,
          sizeBytes: fileBytes.length,
        });
      }
      if (operation.method === "capabilities") {
        capArgsLog.push(operation.args);
        if (targetVersion !== "6.4.7" && operation.args.length > 0) {
          throw new Error("Invalid project native LSP operation");
        }
        if (targetVersion === "6.4.7") {
          return {
            version: 1,
            extensions: [".ts"],
            supportsBatch: true,
            supportsExplicitCharacter: true,
            futureExperimentalFlag: true,
          };
        }
        return targetVersion === "6.4.6"
          ? {
              version: 1,
              extensions: [".ts"],
              supportsBatch: true,
              supportsExplicitCharacter: true,
            }
          : { version: 1, extensions: [".ts"], supportsBatch: true };
      }
      const payload = operation.args[0] as Record<string, unknown>;
      seenLspPayloads.push(payload);
      // 模拟 6.4.4 严格对象校验：不接受 explicitCharacter
      if (targetVersion === "6.4.4") {
        if ("explicitCharacter" in payload)
          throw new Error('Unrecognized key: "explicitCharacter"');
        const items = payload.items as Array<Record<string, unknown>> | undefined;
        if (items?.some((item) => "explicitCharacter" in item)) {
          throw new Error('Unrecognized key: "explicitCharacter"');
        }
      }
      const withHash = payload.includeSourceHash === true ? { sourceHash: currentTextHash() } : {};
      if (operation.method === "queryBatch") {
        const items = payload.items as Array<unknown>;
        return items.map(() => ({
          ok: true,
          result: {
            operation: "hover",
            status: "ok",
            hover: { text: "ok" },
            truncated: false,
            omitted: 0,
            ...withHash,
          },
        }));
      }
      return {
        operation: "hover",
        status: "ok",
        hover: { text: "ok" },
        truncated: false,
        omitted: 0,
        ...withHash,
      };
    },
  });

  // 1. Current client -> 6.4.4 target: falls back from [{ negotiate: true }] to [], strips explicitCharacter, resolves unique symbol, strips unsolicited sourceHash, and rejects foo.foo
  assert.equal(await routing.probeLsp(snapshot, new AbortController().signal), true);
  assert.ok(capArgsLog.some((args) => args.length === 1));
  assert.ok(capArgsLog.some((args) => args.length === 0));

  const port644 = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  const singleRes = await port644.query({
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    operation: "hover",
    position: { line: 0, character: 0 },
    symbolName: "uniqueSym",
    explicitCharacter: false,
  });
  assert.equal(singleRes.status, "ok");
  assert.equal(singleRes.sourceHash, undefined, "unsolicited sourceHash must be stripped");
  assert.equal((seenLspPayloads[0] as { includeSourceHash?: boolean }).includeSourceHash, true);
  assert.equal("explicitCharacter" in (seenLspPayloads[0] as Record<string, unknown>), false);
  assert.deepEqual((seenLspPayloads[0] as { position: unknown }).position, {
    line: 0,
    character: 4,
  });

  // UTF-8 BOM + standalone CR line endings must compute exact line/column matching documents.ts
  fileBytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("let bomSym = 1;\rlet crSym = 2;", "utf8"),
  ]);
  const bomRes = await port644.query({
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    operation: "hover",
    position: { line: 0, character: 0 },
    symbolName: "bomSym",
    explicitCharacter: false,
  });
  assert.equal(bomRes.status, "ok");
  assert.deepEqual((seenLspPayloads.at(-1) as { position: unknown }).position, {
    line: 0,
    character: 4,
  });
  const crRes = await port644.query({
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    operation: "hover",
    position: { line: 1, character: 0 },
    symbolName: "crSym",
    explicitCharacter: false,
  });
  assert.equal(crRes.status, "ok");
  assert.deepEqual((seenLspPayloads.at(-1) as { position: unknown }).position, {
    line: 1,
    character: 4,
  });

  // T1 -> T2 snapshot mismatch between client disambiguation and remote LSP query MUST reject source_changed
  serverHashOverride = "0".repeat(64);
  await assert.rejects(
    port644.query({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      operation: "hover",
      position: { line: 0, character: 0 },
      symbolName: "bomSym",
      explicitCharacter: false,
    }),
    { code: "source_changed" },
  );
  serverHashOverride = undefined;
  fileBytes = Buffer.from("let uniqueSym = 1;\nfoo.foo;\n  foo.foo;", "utf8");

  // Line-start foo.foo without explicit column on 6.4.4 MUST reject with invalid_position
  await assert.rejects(
    port644.query({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      operation: "hover",
      position: { line: 1, character: 0 },
      symbolName: "foo",
      explicitCharacter: false,
    }),
    { code: "invalid_position" },
  );

  // 2. Current client -> 6.4.5 target: line-start foo.foo without column MUST also reject instead of silently picking first foo,
  // and multi-line batch shares ONE atomic readBinaryFile snapshot + enforces sourceHash match!
  targetVersion = "6.4.5";
  assert.equal(await routing.probeLsp(snapshot, new AbortController().signal), true);
  const port645 = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  await assert.rejects(
    port645.query({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      operation: "hover",
      position: { line: 1, character: 0 },
      symbolName: "foo",
      explicitCharacter: false,
    }),
    { code: "invalid_position" },
  );
  const readsBeforeBatch = binaryReadCount;
  const mixedBatch = await port645.queryBatch!({
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    items: [
      {
        operation: "hover",
        position: { line: 0, character: 0 },
        symbolName: "uniqueSym",
        explicitCharacter: false,
      },
      {
        operation: "goToDefinition",
        position: { line: 1, character: 0 },
        symbolName: "foo",
        explicitCharacter: false,
      },
    ],
  });
  assert.equal(
    binaryReadCount - readsBeforeBatch,
    1,
    "multi-item legacy batch must share a single atomic readBinaryFile snapshot",
  );
  assert.equal(mixedBatch.length, 2);
  assert.equal(mixedBatch[0]!.ok, true);
  assert.equal(mixedBatch[0]!.ok ? mixedBatch[0]!.result.sourceHash : "x", undefined);
  assert.deepEqual(mixedBatch[1], { ok: false, code: "invalid_position" });

  // Batch snapshot mismatch must also reject source_changed
  serverHashOverride = "f".repeat(64);
  await assert.rejects(
    port645.queryBatch!({
      workspaceRoot: "/app",
      filePath: "/app/a.ts",
      items: [
        {
          operation: "hover",
          position: { line: 0, character: 0 },
          symbolName: "uniqueSym",
          explicitCharacter: false,
        },
      ],
    }),
    { code: "source_changed" },
  );
  serverHashOverride = undefined;

  // 6.4.6 的无参响应不能证明中继支持列标志，仍须在源端拒绝歧义。
  const duplicate = {
    workspaceRoot: "/app",
    filePath: "/app/a.ts",
    operation: "hover" as const,
    position: { line: 1, character: 0 },
    symbolName: "foo",
    explicitCharacter: false,
  };
  targetVersion = "6.4.6";
  assert.ok(await routing.probeLsp(snapshot, new AbortController().signal));
  const port646 = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  await assert.rejects(port646.query(duplicate), { code: "invalid_position" });

  // 协商成功后由目标消歧，保留显式 false 和符号名，不预读。
  targetVersion = "6.4.7";
  assert.ok(await routing.probeLsp(snapshot, new AbortController().signal));
  const readsBeforeModern = binaryReadCount;
  const modernPort = routing.resolve("LSP", { projectMemberId: "A" })!.lspPort!;
  await modernPort.query(duplicate);
  assert.equal(binaryReadCount, readsBeforeModern);
  const { workspaceRoot: _root, ...wire } = duplicate;
  assert.deepEqual(seenLspPayloads.at(-1), wire);
});
