import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createLspManager } from "@lcode/adapters/lsp";
import type {
  BackgroundExecutionSnapshot,
  ExecutionBatchResult,
  ExecutionPort,
  ExecutionResult,
  LspInvalidationReason,
} from "@lcode/contracts";
import { createAppAdapters } from "./app-adapters.js";
import { withLspInvalidation } from "./lsp-execution.js";

const request = { command: { mode: "shell", command: "fixture" } } as const;
const result: ExecutionResult = {
  status: "completed",
  exitCode: 0,
  stdout: { text: "", bytes: 0, truncated: false },
  stderr: { text: "", bytes: 0, truncated: false },
  durationMs: 1,
  timedOut: false,
  cancelled: false,
  startedAt: new Date(0),
  completedAt: new Date(1),
};
const batch = { durationMs: 1, results: [] };
const task = { taskId: "bg", status: "running", startedAt: new Date(0) } as const;

// 仅响应初始化、hover 和关闭；并发屏障在真实连接登记处，不依赖子进程启动耗时。
const hoverServer = String.raw`
let buffer = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const split = buffer.indexOf("\r\n\r\n");
    if (split < 0) return;
    const end = split + 4 + Number(buffer.subarray(0, split).toString().split(":")[1]);
    if (buffer.length < end) return;
    const { method, id } = JSON.parse(buffer.subarray(split + 4, end));
    buffer = buffer.subarray(end);
    if (method === "exit") process.exit(0);
    if (id === undefined) continue;
    const result = method === "initialize" ? { capabilities: { hoverProvider: true, textDocumentSync: 2 } }
      : method === "textDocument/hover" ? { contents: "ok" } : null;
    const frame = JSON.stringify({ jsonrpc: "2.0", id, result });
    process.stdout.write("Content-Length: " + Buffer.byteLength(frame) + "\r\n\r\n" + frame);
  }
});
`;

for (const mode of ["single", "batch", "other root"] as const) {
  test(`writer B settles during LSP initialization while A is active: ${mode}`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-shell-overlap-")));
    const filePath = join(root, "sample.ts");
    const a = Promise.withResolvers<ExecutionResult>();
    const b = Promise.withResolvers<ExecutionBatchResult>();
    let starts = 0;
    let metas = 0;
    const manager = createLspManager(
      [
        {
          id: "fixture",
          command: process.execPath,
          args: ["-e", hoverServer],
          extensions: { ".ts": "typescript" },
          reuse: false,
        },
      ],
      undefined,
      undefined,
      () => {
        if (++starts === 1) b.resolve(batch);
        return () => {};
      },
    );
    const port = withLspInvalidation(
      { run: () => a.promise, runBatch: () => b.promise },
      (reason, target) => manager.invalidate(target, reason),
    );
    const first = port.run({
      ...request,
      workspaceRoot: mode === "other root" ? join(root, "other") : root,
    });
    const second = port.runBatch!({ jobs: [], workspaceRoot: root });
    t.after(async () => {
      a.resolve(result);
      b.resolve(batch);
      await Promise.all([first, second]);
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });
    await writeFile(filePath, "const x = 1;\nconst y = x;\n");
    const target = { workspaceRoot: root, filePath };
    const hover = { operation: "hover", position: { line: 0, character: 6 } } as const;
    const options = { onMeta: () => metas++ };
    if (mode === "other root") {
      assert.equal((await manager.query({ ...target, ...hover }, options)).hover?.text, "ok");
      assert.equal(starts, 2);
      assert.equal(metas, 1);
    } else {
      const query =
        mode === "single"
          ? manager.query({ ...target, ...hover }, options)
          : manager.queryBatch!(
              {
                ...target,
                items: [hover, { operation: "hover", position: { line: 1, character: 6 } }],
              },
              options,
            );
      await assert.rejects(query, { code: "source_changed" });
      assert.equal(starts, 1);
      assert.equal(metas, 0);
    }
    assert.equal(await second, batch);
  });
}

test("overlapping writes count once even on failure; roots and owners stay isolated", async () => {
  const root = resolve(tmpdir(), "a");
  const other = resolve(tmpdir(), "b");
  const pending = Promise.withResolvers<ExecutionBatchResult>();
  const failure = new Error("outcome_unknown");
  const base: ExecutionPort = {
    run: () => Promise.resolve(result),
    runBatch: () => pending.promise,
    start() {
      throw failure;
    },
    runBashWithBackgroundLifecycle: async () => {
      throw failure;
    },
  };
  const events: Array<[LspInvalidationReason | undefined, string | undefined]> = [];
  const invalidate = (reason?: LspInvalidationReason, target?: string) =>
    events.push([reason, target]);
  const port = withLspInvalidation(base, invalidate);
  const first = port.runBatch!({ jobs: [], workspaceRoot: root });
  await port.run({ ...request, workspaceRoot: other });
  await withLspInvalidation(base, invalidate).run({ ...request, workspaceRoot: root });
  await assert.rejects(port.start!({ ...request, workspaceRoot: root }), failure);
  await assert.rejects(
    port.runBashWithBackgroundLifecycle!(request, { mode: "explicit" }),
    failure,
  );
  pending.reject(failure);
  await assert.rejects(first, failure);
  assert.deepEqual(events, [
    ["shell", other],
    ["shell", root],
    ["explicit", root],
    ["explicit", undefined],
    ["shell", root],
  ]);
});

test("read-only calls never count or invalidate, and file invalidation stays explicit", async () => {
  const reasons: Array<string | undefined> = [];
  const read = Promise.withResolvers<ExecutionResult>();
  const port = withLspInvalidation(
    {
      run: (req) => (req.readOnly ? read.promise : Promise.resolve(result)),
      runBatch: async (req) => {
        if (req.readOnly) return batch;
        throw Error("outcome_unknown");
      },
      runBashWithBackgroundLifecycle: async () => ({ kind: "foreground", result }),
      invalidatePaths: async () => {},
      start: async () => task,
      waitForBackgroundTask: async () => assert.fail("must not track a read-only task"),
    },
    (reason) => reasons.push(reason),
  );
  const pending = port.run({ ...request, readOnly: true });
  await port.runBatch!({ jobs: [], readOnly: true });
  await port.start!({ ...request, readOnly: true });
  await port.runBashWithBackgroundLifecycle!(
    { ...request, readOnly: true },
    { mode: "auto_on_timeout" },
  );
  assert.deepEqual(reasons, []);
  await assert.rejects(port.runBatch!({ jobs: [] }), /outcome_unknown/);
  await port.invalidatePaths!(["foo.ts"]);
  await port.runBashWithBackgroundLifecycle!(request, { mode: "auto_on_timeout" });
  read.resolve(result);
  await pending;
  assert.deepEqual(reasons, ["shell", "explicit", "shell"]);
});

test("background start and promotion hold their counts through real settlement", async () => {
  const first = Promise.withResolvers<BackgroundExecutionSnapshot>();
  const second = Promise.withResolvers<BackgroundExecutionSnapshot>();
  const reasons: Array<string | undefined> = [];
  const port = withLspInvalidation(
    {
      run: async () => result,
      start: async () => task,
      runBashWithBackgroundLifecycle: async () => ({
        kind: "backgrounded",
        task: { ...task, taskId: "promoted" },
      }),
      waitForBackgroundTask: (id) => (id === task.taskId ? first.promise : second.promise),
    },
    (reason) => reasons.push(reason),
  );
  await port.start!(request);
  await port.runBashWithBackgroundLifecycle!(request, { mode: "auto_on_timeout" });
  await port.run(request);
  assert.deepEqual(reasons, ["explicit", "explicit", "explicit"]);
  first.resolve({ ...task, status: "cancelled" });
  await first.promise;
  await port.run(request);
  assert.deepEqual(reasons.slice(3), ["explicit", "explicit"]);
  second.resolve({ ...task, taskId: "promoted", status: "completed", result });
  await second.promise;
  assert.deepEqual(reasons.slice(5), ["shell"]);
});

test("unobservable background exits invalidate hard without leaking a writer", async () => {
  for (const waitForBackgroundTask of [
    undefined,
    async () => undefined,
    async () => {
      throw Error("lost");
    },
  ]) {
    const reasons: Array<string | undefined> = [];
    const port = withLspInvalidation(
      {
        run: async () => result,
        start: async () => task,
        waitForBackgroundTask,
      },
      (reason) => reasons.push(reason),
    );
    assert.equal(await port.start!(request), task);
    await port.run(request);
    assert.deepEqual(
      reasons,
      waitForBackgroundTask ? ["explicit", "explicit", "shell"] : ["explicit", "shell"],
    );
  }
});

test("app keeps a disabled live port, honors skip and never owns an injected LSP", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-app-lsp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userConfigPath = join(root, "user.json");
  const setup = (options = {}) =>
    createAppAdapters(
      {
        workingDirectory: root,
        options: {
          userConfigPath,
          httpClientPort: {},
          executionPort: {},
          fileSystemPort: {},
          artifactStore: {},
          inputHistoryStore: {},
          ...options,
        },
        configResult: {
          config: { permission: { allowedTools: [], disallowedTools: [] } },
          sources: { user: { loaded: false } },
        },
        logger: { debug() {}, warn() {} },
        startupTimer: { mark() {} },
      } as never,
      {
        storageRoot: root,
        cliStorageRoot: root,
        configuredMcpServers: {},
        runtimeConfig: { mcp: { enabled: false } },
      } as never,
    );
  const app = await setup({ executionPort: { run: async () => result } });
  assert.ok(app.lspPort?.refresh);
  assert.equal(app.lspPort.availableFor?.(root), false);
  await writeFile(
    userConfigPath,
    JSON.stringify({
      lsp: {
        enabled: true,
        trustedRoots: [root],
        servers: [
          {
            id: "ts",
            command: process.execPath,
            args: [userConfigPath],
            extensions: { ".ts": "typescript" },
          },
        ],
      },
    }),
  );
  await app.lspPort.refresh();
  assert.equal(app.lspPort.availableFor?.(root), true);
  const roots: Array<string | undefined> = [];
  const active = app.lspPort as import("@lcode/contracts").LspManager;
  const invalidate = active.invalidate;
  active.invalidate = (target, reason) => {
    roots.push(target);
    invalidate(target, reason);
  };
  await app.executionPort.run({ ...request, workspaceRoot: root });
  assert.deepEqual(roots, [root]);
  await app.closeOwnedLsp!();
  assert.equal(app.lspPort.availableFor?.(root), false);
  assert.equal((await setup({ skipUserConfig: true })).lspPort, undefined);
  const injected = {
    async query() {
      assert.fail();
    },
  };
  const external = await setup({ lspPort: injected });
  assert.equal(external.lspPort, injected);
  assert.equal(external.closeOwnedLsp, undefined);
});
