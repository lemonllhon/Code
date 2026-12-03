import assert from "node:assert/strict";
import test from "node:test";
import { ProviderAccountCatalogs } from "./providerAccountCatalogRefresh.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

function fixture() {
  let now = Date.parse("2026-10-28T00:00:00Z"),
    calls = 0,
    fallback = false;
  let gate: Promise<void> | undefined;
  let catalogError: Error | undefined;
  const rows: StoredAccount[] = [
    {
      connectionId: "a",
      channelId: "fixture",
      displayName: "Fixture",
      enabled: true,
      generation: 1,
      grant: { type: "oauth" },
      models: [],
    },
  ];
  const controllers = new Set<AbortController>();
  const host = {
    read: async () => structuredClone(rows),
    driver: async () => ({
      methods: async () => [],
      authorize: async () => {
        throw new Error("unused");
      },
      models: async () => [],
      fetch: async () => new Response(),
      modelCatalog: async () => {
        calls++;
        await gate;
        if (catalogError) throw catalogError;
        return {
          models: [
            {
              id: fallback ? "fallback" : `model-${calls}`,
              name: "Fixture",
              protocol: "openai-responses" as const,
              baseURL: "https://fixture.invalid",
            },
          ],
          fallback,
        };
      },
    }),
    context: (a: StoredAccount, signal: AbortSignal) => ({
      read: async () => a.grant,
      write: async () => {},
      signal,
      isCurrent: (b: StoredAccount) => a.generation === b.generation,
    }),
    track: () => {
      const c = new AbortController();
      controllers.add(c);
      return c;
    },
    untrack: (_id: string, c: AbortController) => {
      controllers.delete(c);
    },
    withAccountLock: async <T>(_a: StoredAccount, run: () => Promise<T>) => run(),
    mutate: async (update: (a: StoredAccount[]) => void) => {
      update(rows);
    },
    publish: async () => ({ revision: 0, channels: [], accounts: [] }),
    closed: () => false,
  };
  const owner = new ProviderAccountCatalogs(host, () => now);
  return {
    owner,
    rows,
    controllers,
    get calls() {
      return calls;
    },
    fail: (message: string) => {
      catalogError = new Error(message);
    },
    advance: (ms: number) => {
      now += ms;
    },
    fallback: () => {
      fallback = true;
    },
    hold: (promise: Promise<void>) => {
      gate = promise;
    },
  };
}
test("an authoritative empty catalog survives fallback without hiding a new account's initial fallback", async () => {
  const f = fixture();
  const a = f.rows[0]!;
  const b = { ...a, connectionId: "b" };
  f.rows.push(b);
  a.catalogCheckedAt = "2026-10-28T00:00:00.000Z";
  f.fallback();
  await f.owner.refresh("b");
  await f.owner.refresh("a");
  assert.deepEqual(a.models, []);
  assert.equal(b.models[0]?.id, "fallback");
  f.owner.dispose();
});

test("Codex background catalog maintenance is daily while manual refresh remains immediate", async () => {
  const f = fixture();
  f.rows[0]!.channelId = "codex";
  await f.owner.scan();
  f.advance(3600_000);
  await f.owner.scan();
  assert.equal(f.calls, 1);
  await f.owner.refresh("a");
  assert.equal(f.calls, 2);
  f.advance(24 * 3600_000);
  await f.owner.scan();
  assert.equal(f.calls, 3);
  f.owner.dispose();
});

test("a committed gift change cannot be swallowed by a pre-existing catalog flight", async () => {
  const f = fixture();
  let release!: () => void;
  f.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const before = f.owner.refresh("a");
  await new Promise<void>((resolve) => setImmediate(resolve));
  const after = f.owner.refreshAfterChange("a");
  assert.equal(f.calls, 1);
  release();
  await Promise.all([before, after]);
  assert.equal(f.calls, 2);
  assert.equal(f.rows[0]!.models[0]!.id, "model-2");
  f.owner.dispose();
});
test("catalog scans only stale enabled accounts, coalesces manual refresh, and retains successful metadata on fallback", async () => {
  const f = fixture();
  await f.owner.scan();
  assert.equal(f.calls, 1);
  await f.owner.scan();
  assert.equal(f.calls, 1);
  f.advance(45 * 60_000);
  let release!: () => void;
  f.hold(
    new Promise<void>((r) => {
      release = r;
    }),
  );
  const scan = f.owner.scan();
  await new Promise<void>((r) => setImmediate(r));
  const manual = f.owner.refresh("a");
  release();
  await Promise.all([scan, manual]);
  assert.equal(f.calls, 2);
  f.fallback();
  f.advance(45 * 60_000);
  await f.owner.scan();
  assert.equal(f.rows[0]!.models[0]?.id, "model-2");
  f.rows[0]!.enabled = false;
  await f.owner.scan();
  assert.equal(f.calls, 3);
  f.owner.dispose();
});
test("late automatic catalog cannot overwrite a new authorization and dispose stops scanning", async () => {
  const f = fixture();
  let release!: () => void;
  f.hold(
    new Promise<void>((r) => {
      release = r;
    }),
  );
  const scanning = f.owner.scan();
  await new Promise<void>((r) => setImmediate(r));
  f.rows[0]!.generation++;
  release();
  await scanning;
  assert.deepEqual(f.rows[0]!.models, []);
  f.owner.dispose();
  await f.owner.scan();
  assert.equal(f.calls, 1);
});

test("catalog timer starts at two minutes, scans hourly and releases its timer on shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.owner.start();
  f.owner.start();
  t.mock.timers.tick(119_999);
  assert.equal(f.calls, 0);
  t.mock.timers.tick(1);
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(f.calls, 1);
  f.advance(3600_000);
  t.mock.timers.tick(3600_000);
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(f.calls, 2);
  f.owner.dispose();
  f.advance(3600_000);
  t.mock.timers.tick(3600_000);
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(f.calls, 2);
});

test("a timed-out catalog cannot commit even when the driver ignores cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  await f.owner.scan();
  f.advance(45 * 60_000);
  let release!: () => void;
  f.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const scan = f.owner.scan();
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(60_000);
  assert.equal([...f.controllers][0]?.signal.aborted, true);
  release();
  await scan;
  assert.equal(f.rows[0]!.models[0]?.id, "model-1");
  assert.ok(f.rows[0]!.error);
  f.owner.dispose();
});

test("Antigravity verification keeps the last catalog and exposes only the recognized account issue", async (t) => {
  const f = fixture();
  t.after(() => f.owner.dispose());
  const account = f.rows[0]!;
  account.channelId = "antigravity-cli";
  await f.owner.refresh("a");
  const checkedAt = account.catalogCheckedAt;
  f.advance(1000);
  f.fail("agy_verification_required");
  await f.owner.refresh("a");
  assert.equal(account.error, "agy_verification_required");
  assert.equal(account.catalogCheckedAt, checkedAt);
  assert.equal(account.models[0]?.id, "model-1");
  f.fail("unrecognized private upstream text");
  await f.owner.refresh("a");
  assert.equal(account.error, "Unable to load models; keeping the last available catalog.");
});
