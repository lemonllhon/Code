import assert from "node:assert/strict";
import test from "node:test";
import type { LspQuery } from "@lcode/contracts";
import type { UserLspManager } from "./discovery.js";
import { createLiveLsp } from "./live.js";

const request: LspQuery = {
  operation: "hover",
  workspaceRoot: process.cwd(),
  workspaceIdentity: "target",
  remoteSessionId: "session-a",
  filePath: "file.ts",
  position: { line: 0, character: 0 },
};
const result = {
  operation: "hover",
  status: "ok",
  hover: { text: "result" },
  truncated: false,
  omitted: 0,
} as const;

function fixture(override: Partial<UserLspManager> = {}) {
  const events: string[] = [];
  const settings = { revision: "a" };
  const live = createLiveLsp(async () => {
    const { revision } = settings;
    if (!revision) return;
    return {
      revision,
      async load() {
        events.push(`load:${revision}`);
        return {
          availableFor: () => true,
          extensionsFor: () => [`.${revision}`],
          async query(input) {
            events.push(`${input.workspaceIdentity}:${input.remoteSessionId}`);
            return result;
          },
          invalidate: (root) => events.push(`invalidate:${root}`),
          async close() {
            events.push(`close:${revision}`);
          },
          ...override,
        };
      },
    };
  });
  return { events, settings, live };
}

test("concurrent admissions share one generation without replacing query identity or invalidation", async () => {
  const { live, settings, events } = fixture();
  await Promise.all([
    live.refresh(),
    live.query(request),
    live.query({ ...request, remoteSessionId: "session-b" }),
  ]);
  live.invalidate(request.workspaceRoot);
  settings.revision = "b";
  await Promise.all([live.refresh(), live.refresh()]);
  assert.deepEqual(live.extensionsFor(request.workspaceRoot), [".b"]);
  await Promise.all([live.close(), live.close()]);
  assert.deepEqual(events, [
    "load:a",
    "target:session-a",
    "target:session-b",
    `invalidate:${request.workspaceRoot}`,
    "close:a",
    "load:b",
    "close:b",
  ]);
  await assert.rejects(live.query(request), { code: "unavailable" });
  assert.deepEqual(live.extensionsFor(request.workspaceRoot), []);
});

test("revoke cancels the old manager; re-enabling the same settings cannot resurrect late results", async () => {
  const running = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const { live, settings, events } = fixture({
    async query(_request, options) {
      running.resolve(options!.signal!);
      await release.promise;
      return result;
    },
  });
  const query = live.query(request);
  const signal = await running.promise;
  settings.revision = "";
  await live.refresh();
  assert.equal(signal.aborted, true);
  assert.deepEqual(events, ["load:a", "close:a"]);
  settings.revision = "a";
  await live.refresh();
  release.resolve();
  await assert.rejects(query, { code: "unavailable" });
  await live.close();
});

test("result admission catches revocation during a query even without another caller", async () => {
  const { live, settings, events } = fixture({
    async query() {
      settings.revision = "";
      return result;
    },
  });
  await assert.rejects(live.query(request), { code: "unavailable" });
  assert.deepEqual(events, ["load:a", "close:a"]);
  await live.close();
});

test("revocation during discovery prevents first launch", async () => {
  let enabled = true;
  let closed = false;
  const live = createLiveLsp(async () =>
    enabled
      ? {
          revision: "initial",
          async load() {
            enabled = false;
            return {
              invalidate() {},
              extensionsFor: () => [".ts"],
              query: async () => assert.fail("stale discovery must not launch a server"),
              async close() {
                closed = true;
              },
            };
          },
        }
      : undefined,
  );
  await assert.rejects(live.query(request), { code: "unavailable" });
  assert.equal(live.availableFor(request.workspaceRoot), false);
  assert.equal(closed, true);
  await live.close();
});

test("a failed replacement keeps the revoked manager for retry but cannot serve queries", async () => {
  let closes = 0;
  const { live, settings, events } = fixture({
    async close() {
      if (++closes === 1) throw Error("busy");
    },
  });
  await live.refresh();
  settings.revision = "b";
  await assert.rejects(live.refresh(), /busy/);
  assert.equal(live.availableFor(request.workspaceRoot), false);
  assert.deepEqual(events, ["load:a"]);
  await live.refresh();
  assert.deepEqual(events, ["load:a", "load:b"]);
  assert.equal(closes, 2);
  await live.close();
});

test("close during discovery prevents late publication and retries failed cleanup", async () => {
  const loading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let closes = 0;
  const live = createLiveLsp(async () => ({
    revision: "a",
    async load() {
      loading.resolve();
      await release.promise;
      return {
        invalidate() {},
        extensionsFor: () => [".ts"],
        query: async () => result,
        async close() {
          if (++closes === 1) throw Error("close failed");
        },
      };
    },
  }));
  const refreshing = live.refresh();
  await loading.promise;
  const closing = live.close();
  release.resolve();
  await refreshing;
  await assert.rejects(closing, /close failed/);
  assert.deepEqual(live.extensionsFor(request.workspaceRoot), []);
  await live.close();
  assert.equal(closes, 2);
});
