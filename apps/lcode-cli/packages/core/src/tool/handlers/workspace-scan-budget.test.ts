import assert from "node:assert/strict";
import { basename, resolve } from "node:path";
import test from "node:test";
import type { LspPort } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { formatLspResult } from "./lsp-format.js";
import { lspToolEntry } from "./lsp.js";

function page(offset: number, total: number): LspResult {
  const count = Math.min(total - offset, 50);
  const omitted = total - offset - count;
  return {
    operation: "diagnostics",
    sourceHash: "a".repeat(64),
    version: 1,
    status: omitted ? "partial" : "ok",
    diagnostics: Array.from({ length: count }, (_, i) => {
      const point = { line: offset + i + 1, character: 1 };
      return {
        message: "issue",
        severity: 1,
        range: { start: point, end: point },
      };
    }),
    omitted,
    truncated: omitted > 0,
    ...(omitted ? { reasons: ["location_limit"] } : {}),
  };
}

function scan(query: LspPort["query"], files: string[], offset = 0) {
  const controller = new AbortController();
  const context = {
    sessionId: "scan-" + files.join(","),
    workspaceRoot: resolve("."),
    workingDirectory: resolve("."),
    remoteSessionId: "remote-scan",
    abortSignal: controller.signal,
    allowLspRead: async () => true,
    lspPort: { query },
  } as unknown as ToolExecutionContext;
  const run = async () =>
    (await lspToolEntry.handler(
      { operation: "workspaceDiagnostics", file_path: files[0], files, offset },
      context,
    )) as LspResult;
  return { run, context, controller };
}

test("cold sorted pages cover the requested window without fetching unrelated tail pages", async () => {
  const pages: number[] = [];
  const { run } = scan(
    async (request, options) => {
      const offset = request.offset ?? 0;
      options?.onMeta?.({ serverId: "basedpyright", reused: false });
      if (basename(request.filePath) === "before.py") return page(0, 5);
      pages.push(offset);
      return page(offset, 600);
    },
    ["many.py", "before.py"],
    50,
  );
  const result = await run();
  assert.deepEqual(pages, [0, 50, 100]);
  assert.equal(result.workspace?.items[0]?.range.start.line, 46);
  assert.equal(result.workspace?.items.length, 100);
  assert.equal(result.status, "partial");
  assert.equal(result.omitted, 455);
  assert.equal(result.workspace?.comparison, undefined);
  assert.deepEqual(result.reasons, ["location_limit"]);
});

test("revoked cold files contribute neither rows nor omitted counts", async () => {
  let checks = 0;
  const { context, run } = scan(
    async (request, options) => {
      options?.onMeta?.({ serverId: "basedpyright", reused: false });
      return page(request.offset ?? 0, 500);
    },
    ["revoked.py"],
  );
  context.allowLspRead = async () => ++checks < 3;
  const result = await run();
  assert.equal(result.status, "partial");
  assert.deepEqual(result.workspace?.files, []);
  assert.equal(result.omitted, 0);
});

test("budget expiry stops the active query only, verifies retained leases and revokes the baseline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let expire = false;
  let verified = 0;
  let released = 0;
  const { run } = scan(
    async (request, options) => {
      if (expire && basename(request.filePath) === "second.py") {
        t.mock.timers.tick(52_000);
        assert.ok(options?.signal?.aborted);
        options.signal.throwIfAborted();
      }
      options?.onMeta?.({ serverId: "basedpyright", reused: true });
      options?.retainDelivery?.({
        isCurrent: () => !options.signal?.aborted,
        async verifySource() {
          verified++;
        },
        release() {
          released++;
        },
      });
      return page(0, 1);
    },
    ["first.py", "second.py", "third.py"],
  );
  await run();
  expire = true;
  verified = released = 0;
  const result = await run();
  assert.equal(result.status, "partial");
  assert.deepEqual(result.workspace?.files, ["first.py"]);
  assert.ok(result.reasons?.includes("workspace_incomplete"));
  assert.ok(result.reasons?.includes("request_limit"));
  assert.equal(verified, 1);
  assert.equal(released, 1);
  const displayed = JSON.parse(formatLspResult(result));
  assert.match(displayed.guidance, /file #2/i);
  assert.equal(result.workspace?.comparison, undefined);
  expire = false;
  assert.equal((await run()).workspace?.comparison, undefined);
});

for (const expiredAt of ["next page", "overlap"]) {
  test(`deadline during ${expiredAt} preserves only previously checked pages`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let n = 0;
    const { run } = scan(
      async ({ offset = 0 }, options) => {
        if (++n === (expiredAt === "next page" ? 2 : 3)) {
          t.mock.timers.tick(52_000);
          options?.signal?.throwIfAborted();
        }
        const result = page(offset, 125);
        if (offset === 50) result.diagnostics![0] = page(0, 50).diagnostics![49]!;
        return result;
      },
      ["interrupted.py"],
    );
    const result = await run();
    assert.ok(result.reasons?.includes("request_limit"));
    assert.equal(result.workspace?.items.length, 50);
    assert.equal(result.omitted, 75);
    assert.doesNotMatch(JSON.parse(formatLspResult(result)).guidance, /next offset=/);
  });
}

test("parent cancellation wins even if it races the local budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { run, controller } = scan(async () => {
    t.mock.timers.tick(52_000);
    controller.abort();
    return page(0, 1);
  }, ["cancel.py"]);
  await assert.rejects(run(), /LSP cancelled/);
});

test("late delivery after the deadline releases its lease without changing the report", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let released = 0;
  let deliver: (() => void) | undefined;
  const { run } = scan(
    async (_, options) => {
      t.mock.timers.tick(52_000);
      await new Promise<void>((resolveLate) => {
        deliver = resolveLate;
      });
      options?.retainDelivery?.({
        async verifySource() {
          assert.fail("late lease must not reach verification");
        },
        isCurrent: () => true,
        release() {
          released++;
        },
      });
      return page(0, 1);
    },
    ["late.py"],
  );
  const result = await run();
  deliver?.();
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(released, 1);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.workspace?.files, []);
});

test("expired scan still rejects a stale earlier lease", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let valid = true;
  let released = 0;
  const { run } = scan(
    async (request, options) => {
      if (basename(request.filePath) === "expire.py") {
        valid = false;
        t.mock.timers.tick(52_000);
        options?.signal?.throwIfAborted();
      }
      options?.retainDelivery?.({
        async verifySource() {},
        isCurrent: () => valid,
        release() {
          released++;
        },
      });
      return page(0, 1);
    },
    ["stale.py", "expire.py"],
  );
  await assert.rejects(run(), /LSP source_changed/);
  assert.equal(released, 1);
});
