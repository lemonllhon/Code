import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  encodeProjectNativeValue,
  decodeProjectNativeValue,
  type ProjectNativeOperation,
} from "@lcode/shared";
import { ProjectNativeServer } from "./project-native-server.js";
import { DaemonExecutionAdapter } from "@lcode/adapters/exec";
import { getDefaultConfigPath } from "@lcode/adapters/config";

test(
  "native endpoint performs actual filesystem and process IO with real exit codes, binary, cancellation and lease cleanup",
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-native-project-"));
    const server = new ProjectNativeServer();
    t.after(async () => {
      await server.close();
      await rm(root, { recursive: true, force: true });
    });
    const call = async (
      port: ProjectNativeOperation["port"],
      method: ProjectNativeOperation["method"],
      args: unknown[],
      callId = crypto.randomUUID(),
    ) =>
      decodeProjectNativeValue(
        await server.call({
          workspace: { workspacePath: root, workspaceKey: root },
          request: {
            ownerId: "source-chat",
            callId,
            routeToken: "verified-by-window",
            operation: { port, method, args: args.map(encodeProjectNativeValue) },
          },
        }),
      );
    assert.equal(await call("execution", "supportsConfirmedBatch", []), true);
    const file = join(root, "test.txt");
    await call("filesystem", "writeTextFile", [
      { path: file, content: "hello\n", createParents: true },
    ]);
    assert.equal(await readFile(file, "utf8"), "hello\n");
    const text = await call("filesystem", "readTextFile", [{ path: file }]);
    assert.equal((text as { content: string }).content, "hello\n");
    await writeFile(join(root, "AGENTS.md"), "Authorized remote directory rule");
    const rules = await call("filesystem", "inspectInstructions", [{ path: root }]);
    assert.equal((rules as { content: string }).content, "Authorized remote directory rule");
    assert.deepEqual(await call("filesystem", "inspectInstructions", [{ path: tmpdir() }]), {
      directory: tmpdir(),
      status: "unavailable",
    });
    const binary = await call("filesystem", "readBinaryFile", [{ path: file }]);
    assert.ok(Object.values(binary as object).some((value) => value instanceof Uint8Array));
    const result = (await call("execution", "run", [
      {
        command: {
          mode: "argv",
          file: process.execPath,
          args: [
            "-e",
            "process.stdout.write(process.cwd());process.stderr.write('full-error');process.exit(17)",
          ],
        },
        cwd: root,
      },
    ])) as {
      exitCode: number;
      stdout: { text: string };
      stderr: { text: string };
      startedAt: Date;
    };
    assert.equal(result.exitCode, 17);
    assert.equal(result.stdout.text, root);
    assert.equal(result.stderr.text, "full-error");
    assert.ok(result.startedAt instanceof Date);
    const started = (await call("execution", "start", [
      {
        command: { mode: "argv", file: process.execPath, args: ["-e", "setInterval(()=>{},1000)"] },
        cwd: root,
      },
    ])) as { taskId: string };
    assert.ok(started.taskId);
    await call("execution", "cancelBackgroundTask", [started.taskId]);
    const stopped = (await call("execution", "waitForBackgroundTask", [started.taskId])) as {
      status: string;
    };
    assert.ok(["cancelled", "failed", "completed"].includes(stopped.status));
    const missing = (await call("filesystem", "readTextFile", [
      { path: join(root, "missing") },
    ])) as { $nativeFailure: boolean; message: string };
    assert.equal(missing.$nativeFailure, true);
    assert.ok(missing.message);
    await assert.rejects(call("filesystem", "run", [{}]), /Unsupported/);
    await call("execution", "close", []);
    await call("execution", "close", []);
    await server.close();
    await assert.rejects(call("filesystem", "stat", [{ path: root }]), /closing/);
    await call("execution", "close", []);
  },
);

test("failed native resource cleanup remains owned for exact-owner retry", async (t) => {
  let attempts = 0;
  t.mock.method(DaemonExecutionAdapter.prototype, "close", async () => {
    attempts++;
    if (attempts === 1) throw new Error("fixture-close-failed");
  });
  const server = new ProjectNativeServer();
  const envelope = {
    workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
    request: {
      ownerId: "retired-runtime",
      callId: "stat",
      routeToken: "verified",
      operation: { port: "filesystem", method: "stat", args: [{ path: process.cwd() }] },
    },
  };
  await server.call(envelope);
  await assert.rejects(server.close(), /cleanup failed/);
  await assert.rejects(server.call(envelope), /closing/);
  await server.close();
  assert.equal(attempts, 2);
});

test("LSP wire denies unknown fields and never trusts caller-provided roots", async () => {
  const server = new ProjectNativeServer();
  const request = {
    ownerId: "owner",
    callId: "call",
    routeToken: "bound",
    operation: {
      port: "lsp",
      method: "query",
      args: [
        {
          operation: "hover",
          filePath: "a.ts",
          position: { line: 0, character: 1 },
          workspaceRoot: "/other",
        },
      ],
    },
  };
  await assert.rejects(
    server.call({
      workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
      request,
    }),
  );
  const capabilities = await server.call({
    workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
    request: { ...request, operation: { port: "lsp", method: "capabilities", args: [] } },
  });
  assert.deepEqual((capabilities as { version: number }).version, 1);
  await server.close();
});

test("legacy navigation preserves the v1 response shape and bounded reasons", async () => {
  const server = new ProjectNativeServer(undefined, async () => ({
    extensionsFor: () => [".ts"],
    invalidate() {},
    async close() {},
    async query() {
      return {
        operation: "findReferences",
        status: "partial",
        locations: [],
        sourceHash: "a".repeat(64),
        truncated: true,
        omitted: 0,
        reasons: ["request_limit", "rust_workspace_incomplete"],
      };
    },
  }));
  const call = (extra: Record<string, unknown>) =>
    server.call({
      workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
      request: {
        ownerId: "old",
        routeToken: "a",
        callId: crypto.randomUUID(),
        operation: {
          port: "lsp",
          method: "query",
          args: [
            {
              operation: "findReferences",
              filePath: "a.ts",
              position: { line: 0, character: 0 },
              ...extra,
            },
          ],
        },
      },
    });
  try {
    const base = {
      operation: "findReferences",
      status: "partial",
      locations: [],
      omitted: 0,
      truncated: true,
    };
    assert.deepEqual(await call({}), { ...base, reasons: ["location_limit", "scope_filtered"] });
    assert.deepEqual(await call({ includeSourceHash: true }), {
      ...base,
      reasons: ["request_limit", "rust_workspace_incomplete"],
      sourceHash: "a".repeat(64),
    });
    await assert.rejects(call({ includeSourceHash: "yes" }));
  } finally {
    await server.close();
  }
});

test("LSP uses target identity, coalesces capability loading and drops cancelled completions", async () => {
  let loads = 0,
    closes = 0;
  const running = Promise.withResolvers<void>();
  const server = new ProjectNativeServer(undefined, async () => {
    loads++;
    return {
      extensionsFor: () => [".ts"],
      invalidate() {},
      async close() {
        closes++;
      },
      async query(request, options) {
        assert.equal(request.remoteSessionId, "target-session");
        assert.equal(request.workspaceIdentity, "target-identity");
        assert.equal(request.workspaceRoot, process.cwd());
        running.resolve();
        await new Promise<void>((resolve) =>
          options!.signal!.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {
          operation: "hover",
          status: "ok",
          hover: { text: "stale" },
          truncated: false,
          omitted: 0,
        };
      },
    };
  });
  const call = (method: string, callId: string, args: unknown[] = []) =>
    server.call({
      workspace: {
        workspacePath: process.cwd(),
        workspaceKey: "target-identity",
        workspaceIdentity: "target-identity",
        remoteSessionId: "target-session",
      },
      request: {
        ownerId: "owner",
        callId,
        routeToken: "verified",
        operation: {
          port: method === "cancelCall" || method === "close" ? "execution" : "lsp",
          method,
          args,
        },
      },
    });
  await Promise.all([call("capabilities", "one"), call("capabilities", "two")]);
  assert.equal(loads, 1);
  const query = call("query", "active", [
    { operation: "hover", filePath: "a.ts", position: { line: 0, character: 0 } },
  ]);
  await running.promise;
  await call("cancelCall", "active");
  assert.doesNotMatch(JSON.stringify(await query), /stale/);
  await Promise.all([call("close", "end"), call("close", "sibling")]);
  await assert.rejects(call("capabilities", "late"), /clos/);
  await call("close", "again");
  assert.equal(loads, 1);
  await server.close();
  assert.equal(closes, 1);
});

test("one native owner rechecks the selected root for every capability and query", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-native-lsp-"));
  const env = { LCODE_DATA_BASE_DIR: root };
  const configPath = getDefaultConfigPath(env);
  await mkdir(dirname(configPath), { recursive: true });
  const server = ProjectNativeServer.forProtocol(async () => assert.fail(), env);
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const call = (workspacePath: string, method = "capabilities") =>
    server.call({
      workspace: { workspacePath, workspaceKey: workspacePath, remoteSessionId: "target-session" },
      request: {
        ownerId: "owner",
        callId: crypto.randomUUID(),
        routeToken: "verified",
        operation: {
          port: "lsp",
          method,
          args:
            method === "query"
              ? [{ operation: "hover", filePath: "file.ts", position: { line: 0, character: 0 } }]
              : [],
        },
      },
    });
  const capabilities = async (path: string) =>
    ((await call(path)) as { extensions: string[] }).extensions;
  assert.deepEqual(await capabilities(root), []);
  const entry = join(root, "server.js");
  await writeFile(entry, 'throw Error("unexpected launch")');
  const lsp = {
    enabled: true,
    trustedRoots: [root],
    servers: [
      { id: "ts", command: process.execPath, args: [entry], extensions: { ".ts": "typescript" } },
    ],
  };
  await writeFile(configPath, JSON.stringify({ lsp }));
  assert.deepEqual(await capabilities(root), [".ts"]);
  assert.deepEqual(await capabilities(tmpdir()), []);
  await writeFile(configPath, JSON.stringify({ lsp: { ...lsp, enabled: false } }));
  assert.equal(((await call(root, "query")) as { code: string }).code, "unavailable");
  assert.deepEqual(await capabilities(root), []);
});

test("ProjectNativeServer advertises supportsBatch and executes queryBatch in a single call", async () => {
  let batchCalls = 0;
  let invalidations = 0;
  let invalidatedRoot: string | undefined;
  let notifiedPaths: readonly string[] = [];
  const server = new ProjectNativeServer(undefined, async () => ({
    extensionsFor: () => [".ts"],
    invalidate(root) {
      invalidatedRoot = root;
      invalidations++;
    },
    notifyFilesChanged(paths) {
      notifiedPaths = paths;
    },
    async close() {},
    async query() {
      throw new Error("single query must not be used for queryBatch");
    },
    async queryBatch(request) {
      batchCalls++;
      assert.equal(request.workspaceRoot, process.cwd());
      assert.equal(request.workspaceIdentity, "target-id");
      assert.equal(request.remoteSessionId, "target-sess");
      assert.equal(request.items.length, 2);
      return [
        {
          ok: true,
          result: {
            operation: "hover",
            status: "ok",
            hover: { text: "const x: number" },
            sourceHash: "b".repeat(64),
            truncated: false,
            omitted: 0,
          },
        },
        { ok: false, code: "unsupported_operation" },
      ];
    },
  }));
  const call = (
    port: ProjectNativeOperation["port"],
    method: ProjectNativeOperation["method"],
    args: unknown[] = [],
  ) =>
    server.call({
      workspace: {
        workspacePath: process.cwd(),
        workspaceKey: "target-id",
        workspaceIdentity: "target-id",
        remoteSessionId: "target-sess",
      },
      request: {
        ownerId: "batch-owner",
        callId: crypto.randomUUID(),
        routeToken: "verified",
        operation: { port, method, args: args.map(encodeProjectNativeValue) },
      },
    });
  try {
    // Legacy 6.4.4 / 6.4.5 capabilities([]) must receive strict v1 3-key shape without extra keys
    const legacyCaps = (await call("lsp", "capabilities")) as Record<string, unknown>;
    assert.deepEqual(legacyCaps, { version: 1, extensions: [".ts"], supportsBatch: true });

    // 6.4.6 仍只发无参探测；6.4.7 起才主动协商扩展能力。
    const negotiatedCaps = await call("lsp", "capabilities", [{ negotiate: true }]);
    assert.deepEqual(negotiatedCaps, {
      version: 1,
      extensions: [".ts"],
      supportsBatch: true,
      supportsExplicitCharacter: true,
    });

    const outcomes = decodeProjectNativeValue(
      await call("lsp", "queryBatch", [
        {
          filePath: "src/app.ts",
          includeSourceHash: true,
          items: [
            { operation: "hover", position: { line: 0, character: 0 } },
            { operation: "incomingCalls", position: { line: 0, character: 0 } },
          ],
        },
      ]),
    );
    assert.equal(batchCalls, 1);
    assert.equal(Array.isArray(outcomes), true);
    assert.equal((outcomes as unknown[]).length, 2);

    await call("execution", "invalidatePaths", [["src/app.ts"]]);
    assert.deepEqual(notifiedPaths, ["src/app.ts"]);
    assert.equal(invalidations, 0);

    await call("execution", "run", [
      {
        command: { mode: "argv", file: process.execPath, args: ["-e", ""] },
        cwd: process.cwd(),
        workspaceRoot: process.cwd(),
      },
    ]);
    assert.equal(invalidations, 1);
    assert.equal(invalidatedRoot, process.cwd());
  } finally {
    await server.close();
  }
});
