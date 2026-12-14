import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionPort } from "@lcode/contracts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppAdapters } from "./app-adapters.js";
import { withLspInvalidation } from "./lsp-execution.js";

test("invalidate on batch outcome unknown, explicit file invalidation and real background settlement", async () => {
  const reasons: Array<string | undefined> = [];
  const complete = Promise.withResolvers<void>();
  const base = {
    run: async () => ({
      status: "completed",
      exitCode: 0,
      stdout: { text: "", bytes: 0, truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: new Date(),
      completedAt: new Date(),
    }),
    runBatch: async (req: { readOnly?: boolean }) => {
      if (req.readOnly) return { durationMs: 1, results: [] };
      throw Error("outcome_unknown");
    },
    runBashWithBackgroundLifecycle: async () => ({
      kind: "foreground" as const,
      result: {
        status: "completed" as const,
        exitCode: 0,
        stdout: { text: "", bytes: 0, truncated: false },
        stderr: { text: "", bytes: 0, truncated: false },
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    }),
    invalidatePaths: async () => {},
    start: async () => ({ taskId: "bg" }),
    waitForBackgroundTask: () => complete.promise,
  } as unknown as ExecutionPort;
  const port = withLspInvalidation(base, (reason) => {
    reasons.push(reason);
  });
  // 纯只读 Bash / BashBatch / 后台入口不得触发 LSP 失效。
  await port.run({ command: { mode: "shell", command: "git status" }, readOnly: true });
  await port.runBatch!({ jobs: [], readOnly: true });
  await port.start!({ command: { mode: "shell", command: "git log" }, readOnly: true });
  await port.runBashWithBackgroundLifecycle!(
    { command: { mode: "shell", command: "git diff" }, readOnly: true },
    { mode: "auto_on_timeout" },
  );
  assert.deepEqual(reasons, []);

  await assert.rejects(port.runBatch!({ jobs: [] }), /outcome_unknown/);
  await port.invalidatePaths!(["foo.ts"]);
  await port.start!({ command: { mode: "shell", command: "fixture" } });
  assert.deepEqual(reasons, ["shell", "explicit", "shell"]);
  complete.resolve();
  await complete.promise;
  assert.deepEqual(reasons, ["shell", "explicit", "shell", "shell"]);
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
  const app = await setup();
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
