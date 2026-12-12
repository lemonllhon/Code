import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionPort } from "@lcode/contracts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppAdapters } from "./app-adapters.js";
import { withLspInvalidation } from "./lsp-execution.js";

test("invalidate on batch outcome unknown, explicit file invalidation and real background settlement", async () => {
  let changes = 0;
  const complete = Promise.withResolvers<void>();
  const base = {
    runBatch: async () => {
      throw Error("outcome_unknown");
    },
    invalidatePaths: async () => {},
    start: async () => ({ taskId: "bg" }),
    waitForBackgroundTask: () => complete.promise,
  } as unknown as ExecutionPort;
  const port = withLspInvalidation(base, () => {
    changes++;
  });
  await assert.rejects(port.runBatch!({ jobs: [] }), /outcome_unknown/);
  await port.invalidatePaths!(["foo.ts"]);
  await port.start!({ command: { mode: "shell", command: "fixture" } });
  assert.equal(changes, 3);
  complete.resolve();
  await complete.promise;
  assert.equal(changes, 4);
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
