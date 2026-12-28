import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthDriver, AuthDriverContext } from "@lcode/provider-node";
import { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { createProviderAccountContext } from "./providerAccountContext.js";
import { ProviderAccounts } from "./providerAccounts.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import type { ProviderAccountQuotaWindow } from "@lcode/shared";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const percent of [95, 100])
  test(`near-cap ${percent}% refreshes through the same flight after 15 seconds`, async () => {
    let calls = 0;
    const f = fixture(async () => {
      calls++;
      return { windows: [{ name: "Credits", used: percent }] };
    });
    try {
      await f.owner.get("a");
      f.advance(14999);
      await f.owner.prepareRouting(["a"], new AbortController().signal);
      assert.equal(calls, 1);
      f.advance(1);
      await Promise.all([
        f.owner.prepareRouting(["a"], new AbortController().signal),
        f.owner.prepareRouting(["a"], new AbortController().signal),
      ]);
      assert.equal(calls, 2);
    } finally {
      f.owner.dispose();
    }
  });
function fixture(
  quota?: AuthDriver["quota"],
  beforeRead?: () => void | Promise<void>,
  observeUsage?: (
    account: StoredAccount,
    signal: AbortSignal,
  ) => Promise<ProviderAccountQuotaWindow | undefined>,
) {
  let time = Date.parse("2026-10-11T04:00:00Z"),
    closed = false;
  const accounts: StoredAccount[] = ["a", "b"].map((connectionId) => ({
    connectionId,
    channelId: "fixture",
    displayName: connectionId,
    enabled: true,
    generation: 1,
    grant: { type: "oauth", access: `private-${connectionId}` },
    models: [],
  }));
  const store = {
    read: async () => {
      await beforeRead?.();
      return structuredClone(accounts);
    },
    mutate: async (update: (rows: StoredAccount[]) => void) => {
      update(accounts);
    },
  };
  const controllers = new Set<AbortController>();
  let fetches = 0,
    locks = 0;
  const driver: AuthDriver = {
    methods: async () => [],
    authorize: async () => {
      throw new Error("unused");
    },
    models: async () => [],
    fetch: async () => {
      fetches++;
      throw new Error("quota must not invoke model inference");
    },
    ...(quota ? { quota } : {}),
  };
  const owner = new ProviderAccountQuotas(
    {
      ...store,
      driver: async () => driver,
      context: (account, signal) => createProviderAccountContext(store, account, signal),
      track: () => {
        const controller = new AbortController();
        controllers.add(controller);
        return controller;
      },
      untrack: (_id, controller) => {
        controllers.delete(controller);
      },
      withAccountLock: async (_account, run) => {
        locks++;
        return run();
      },
      closed: () => closed,
      observeUsage,
    },
    () => time,
  );
  return {
    owner,
    accounts,
    controllers,
    advance: (ms: number) => {
      time += ms;
    },
    close: () => {
      closed = true;
      owner.dispose();
    },
    counts: () => ({ fetches, locks }),
  };
}

test("quota accepts its own captured credential rotation without treating it as reauthorization", async () => {
  const f = fixture(async (context) => {
    await context.read();
    const commit = context.captureRefreshCommit!();
    await commit({ type: "oauth", access: "fixture-next", refresh: "fixture-next-refresh" });
    return { windows: [{ name: "Weekly", used: 20 }] };
  });
  try {
    const result = await f.owner.get("a");
    assert.equal(result.status, "ready");
    assert.equal(result.windows[0]!.usedPercent, 20);
  } finally {
    f.owner.dispose();
  }
});

test("local usage observation cannot evict a vendor hard limit at the public window cap", async () => {
  const f = fixture(
    async () => ({
      windows: Array.from({ length: 100 }, (_, index) => ({
        id: `limit-${index}`,
        name: `Allowance ${index}`,
        used: index === 99 ? 100 : 0,
      })),
    }),
    undefined,
    async () => ({ id: "local", name: "Local", kind: "informational", used: 1 }),
  );
  f.accounts[0]!.channelId = "workbuddy-ai";
  try {
    const result = await f.owner.get("a");
    assert.equal(result.windows.length, 100);
    assert.equal(result.windows.find((w) => w.id === "limit-99")?.usedPercent, 100);
    assert.equal(
      result.windows.some((w) => w.id === "local"),
      false,
    );
  } finally {
    f.owner.dispose();
  }
});

test("a recovery read cannot force-refresh a newer reading after its asynchronous account check", async () => {
  let calls = 0,
    fail = false,
    block = false;
  const began = deferred<void>(),
    pending = deferred<unknown>(),
    checked = deferred<void>(),
    resume = deferred<void>();
  const f = fixture(
    async () => {
      calls++;
      if (fail) throw new Error("fixture unavailable");
      if (calls === 3) {
        began.resolve();
        return pending.promise;
      }
      return { windows: [{ name: "Weekly", used: 20 }] };
    },
    async () => {
      if (block) {
        block = false;
        checked.resolve();
        await resume.promise;
      }
    },
  );
  try {
    await f.owner.get("a");
    // 原读数过期后，检验迟到的自动恢复请求不会再次强刷另一等待者刚取得的新读数。
    f.advance(60_001);
    fail = true;
    await f.owner.get("a", true);
    fail = false;
    f.advance(1000);
    const first = f.owner.prepareRouting(["a"], new AbortController().signal);
    await began.promise;
    block = true;
    const delayed = f.owner.prepareRouting(["a"], new AbortController().signal);
    await checked.promise;
    pending.resolve({ windows: [{ name: "Weekly", used: 30 }] });
    await first;
    resume.resolve();
    await delayed;
    assert.equal(calls, 3);
    assert.equal(f.owner.routingRetryAt(["a"]), undefined);
  } finally {
    resume.resolve();
    pending.resolve({ windows: [] });
    f.close();
  }
});

test("routing projection retains known quota across token rotation but rejects a new authorization epoch", async () => {
  const f = fixture(async () => ({
    windows: [{ id: "weekly", name: "Weekly", used: 100, remaining: 0, limit: 100 }],
  }));
  await f.owner.get("a");
  f.accounts[0]!.generation++;
  assert.equal(f.owner.peek("a", f.accounts[0]!.generation, 0)?.value.windows[0]?.remaining, 0);
  f.accounts[0]!.routingEpoch = 1;
  assert.equal(f.owner.peek("a", f.accounts[0]!.generation, 1), undefined);
  f.close();
});

test("a failed read after token rotation preserves quota facts only within the same authorization epoch", async () => {
  let failed = false;
  const f = fixture(async () => {
    if (failed) throw new Error("fixture-only");
    return { windows: [{ id: "weekly", name: "Weekly", used: 100 }] };
  });
  const original = await f.owner.get("a");
  failed = true;
  f.accounts[0]!.generation++;
  const rotated = await f.owner.get("a");
  assert.equal(rotated.status, "error");
  assert.equal(rotated.stale, true);
  assert.equal(rotated.checkedAt, original.checkedAt);
  assert.equal(rotated.windows[0]?.usedPercent, 100);
  f.accounts[0]!.generation++;
  f.accounts[0]!.routingEpoch = 1;
  const reauthorized = await f.owner.get("a");
  assert.equal(reauthorized.windows.length, 0);
  assert.equal(reauthorized.checkedAt, undefined);
  f.close();
});

test("coalesces per-account reads, reuses TTL, isolates accounts and force refreshes without inference", async () => {
  const pending = deferred<unknown>(),
    began = deferred<void>();
  let calls = 0;
  const f = fixture(async (context) => {
    calls++;
    await context.read();
    began.resolve();
    return pending.promise;
  });
  const first = f.owner.get("a");
  await began.promise;
  const second = f.owner.get("a", true);
  pending.resolve({ windows: [{ name: "Weekly", used: 30 }] });
  const [one, two] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual(one, two);
  one.windows[0]!.usedPercent = 99;
  assert.equal((await f.owner.get("a")).windows[0]!.usedPercent, 30);
  await f.owner.get("b");
  assert.equal(calls, 2);
  await f.owner.get("a", true);
  assert.equal(calls, 3);
  f.advance(60_001);
  await f.owner.get("a");
  assert.equal(calls, 4);
  assert.deepEqual(f.counts(), { fetches: 0, locks: 4 });
  assert.equal(f.controllers.size, 0);
});

test("failed refresh preserves last successful time/windows and sanitizes errors", async () => {
  let fail = false;
  const f = fixture(async () => {
    if (fail) throw new Error("access_token=private-grant");
    return { windows: [{ name: "Weekly", used: 25 }], plan: "Pro" };
  });
  const success = await f.owner.get("a");
  const original = f.owner.peek("a", 1);
  fail = true;
  f.advance(10_000);
  const failure = await f.owner.get("a", true);
  assert.equal(failure.status, "error");
  assert.equal(failure.stale, true);
  assert.equal(failure.checkedAt, success.checkedAt);
  assert.notEqual(failure.attemptedAt, success.attemptedAt);
  assert.equal(failure.windows[0]!.usedPercent, 25);
  assert.equal(failure.error, "request_failed");
  assert.equal(JSON.stringify(failure).includes("private"), false);
  assert.deepEqual(f.owner.peek("a", 1), original);
  f.advance(50_000);
  assert.equal(f.owner.peek("a", 1)?.value.stale, true);
});

test("an early failed refresh cannot extend a near-limit grant past the refresh boundary", async (t) => {
  let calls = 0;
  const f = fixture(async () => {
    if (calls++) throw new Error("fixture unavailable");
    return { windows: [{ name: "Weekly", used: 96 }] };
  });
  t.after(() => f.close());
  await f.owner.get("a");
  f.advance(14_999);
  await f.owner.get("a", true);
  assert.equal(f.owner.peek("a", 1)?.value.stale, false);
  f.advance(1);
  assert.equal(f.owner.peek("a", 1)?.value.stale, true);
});

test("an intervening window reset ends reuse of a valid reading after an early error", async (t) => {
  const start = Date.parse("2026-10-11T04:00:00Z");
  let calls = 0;
  const f = fixture(async () => {
    if (calls++) throw new Error("fixture unavailable");
    return {
      windows: [{ name: "Budget", used: 20, resetsAt: new Date(start + 5_000).toISOString() }],
    };
  });
  t.after(() => f.close());
  const initial = await f.owner.get("a");
  assert.equal(Date.parse(initial.windows[0]!.resetAt!), start + 5_000);
  await f.owner.get("a", true);
  assert.equal(f.owner.routingRetryAt(["a"]), start + 5_000);
  f.advance(5_000);
  assert.equal(f.owner.peek("a", 1)?.value.stale, true);
  await f.owner.prepareRouting(["a"], new AbortController().signal);
  assert.equal(calls, 3);
});

test("a failed final local read releases the flight so manual refresh can recover", async () => {
  let reads = 0,
    calls = 0;
  const f = fixture(
    async () => {
      calls++;
      return { windows: [{ name: "Weekly", used: 25 }] };
    },
    () => {
      if (++reads === 4) throw new Error("private local store read failure");
    },
  );
  const failed = await f.owner.get("a");
  assert.equal(failed.error, "request_failed");
  assert.equal(JSON.stringify(failed).includes("private"), false);
  assert.equal(f.controllers.size, 0);
  const recovered = await f.owner.get("a", true);
  assert.equal(recovered.status, "ready");
  assert.equal(recovered.windows[0]!.usedPercent, 25);
  assert.equal(calls, 2);
});

test("partial current readings retain omitted limiting quota and preserve metadata on a later total failure", async () => {
  let stage = 0;
  const f = fixture(async () => {
    if (stage === 2) throw new Error("private");
    return stage === 0
      ? { windows: [{ name: "Weekly", used: 25 }] }
      : {
          error: "one upstream unavailable",
          balance: "$4",
          plan: "Pro",
          until: "2026-11-01T00:00:00Z",
          renew: "auto",
        };
  });
  await f.owner.get("a");
  stage = 1;
  const partial = await f.owner.get("a", true);
  assert.equal(partial.partial, true);
  assert.equal(partial.stale, false);
  assert.equal(partial.balance, "$4");
  assert.equal(partial.windows.length, 1);
  assert.equal(partial.windows[0]!.usedPercent, 25);
  assert.equal(partial.windows[0]!.quality, "stale");
  stage = 2;
  const failure = await f.owner.get("a", true);
  assert.equal(failure.stale, true);
  assert.equal(failure.partial, true);
  assert.equal(failure.planExpiresAt, "2026-11-01T00:00:00.000Z");
  assert.equal(failure.renewal, "auto");
});

test("partial omission preserves exhausted facts until the same window recovers", async () => {
  let stage = 0;
  const f = fixture(async () =>
    stage === 0
      ? {
          windows: [
            { id: "weekly", name: "Weekly", used: 100, models: ["paid"] },
            { id: "hint", name: "Hint", kind: "informational", display: "hint" },
          ],
        }
      : stage === 1
        ? {
            partial: true,
            balance: "$4",
            windows: [{ id: "other", name: "Other", used: 20, quality: "fresh" }],
          }
        : { windows: [{ id: "weekly", name: "Weekly", used: 20, models: ["paid"] }] },
  );
  try {
    await f.owner.get("a");
    stage = 1;
    const partial = await f.owner.get("a", true);
    assert.equal(partial.partial, true);
    assert.equal(partial.windows.find((w) => w.id === "weekly")?.quality, "stale");
    assert.equal(partial.windows.find((w) => w.id === "weekly")?.usedPercent, 100);
    assert.deepEqual(partial.windows.find((w) => w.id === "weekly")?.includedModelIds, ["paid"]);
    assert.equal(
      partial.windows.some((w) => w.id === "hint"),
      false,
    );
    assert.equal(f.owner.routingRetryAt(["a"]), Date.parse("2026-10-11T04:00:00Z") + 1000);
    stage = 2;
    f.advance(1000);
    await f.owner.prepareRouting(["a"], new AbortController().signal);
    const recovered = await f.owner.get("a");
    assert.equal(recovered.partial, undefined);
    assert.equal(recovered.windows[0]!.quality, "fresh");
    assert.equal(recovered.windows[0]!.usedPercent, 20);
    assert.equal(f.owner.routingRetryAt(["a"]), undefined);
  } finally {
    f.close();
  }
});

test("a conflicting window source cannot overwrite prior exhausted quota as trusted", async () => {
  let stage = 0;
  const f = fixture(async () => ({
    partial: stage > 0,
    windows: [
      {
        id: "shared-id",
        name: stage ? "Other source" : "Original",
        pool: stage ? "Other pool" : "Original pool",
        used: stage ? 0 : 100,
        quality: "fresh",
      },
    ],
  }));
  try {
    await f.owner.get("a");
    stage = 1;
    const result = await f.owner.get("a", true);
    assert.equal(result.partial, true);
    assert.equal(result.windows.length, 1);
    assert.equal(result.windows[0]!.quality, "stale");
    assert.equal(result.windows[0]!.usedPercent, 100);
    assert.equal(result.windows[0]!.pool, "Original pool");
  } finally {
    f.close();
  }
});

test("a complete authoritative read replaces prior sources without sticking to stale facts", async () => {
  let stage = 0;
  const f = fixture(async () => ({
    windows: [
      {
        id: "shared-id",
        name: stage === 1 ? "Other source" : "Original",
        pool: stage === 1 ? "Other pool" : "Original pool",
        used: stage ? 20 : 100,
      },
    ],
  }));
  try {
    await f.owner.get("a");
    stage = 1;
    const conflict = await f.owner.get("a", true);
    assert.equal(conflict.partial, undefined);
    assert.equal(conflict.windows[0]!.usedPercent, 20);
    assert.equal(conflict.windows[0]!.pool, "Other pool");
    assert.equal(conflict.windows[0]!.quality, "fresh");
    assert.equal(f.owner.routingRetryAt(["a"]), undefined);
    stage = 2;
    const recovered = await f.owner.get("a", true);
    assert.equal(recovered.partial, undefined);
    assert.equal(recovered.windows[0]!.usedPercent, 20);
    assert.equal(recovered.windows[0]!.quality, "fresh");
  } finally {
    f.close();
  }
});

test("same-id windows from distinct sources are never merged as trusted facts", async () => {
  const f = fixture(async () => ({
    windows: [
      { id: "duplicate", name: "First", pool: "one", used: 20 },
      { id: "duplicate", name: "Second", pool: "two", used: 100 },
    ],
  }));
  try {
    const result = await f.owner.get("a");
    assert.equal(result.partial, true);
    assert.equal(result.windows.length, 1);
    assert.notEqual(result.windows[0]!.quality, "fresh");
    assert.notEqual(f.owner.routingRetryAt(["a"]), undefined);
  } finally {
    f.close();
  }
});

test("unsupported, unreported, disabled and removed accounts are explicit", async () => {
  const missing = fixture();
  assert.equal((await missing.owner.get("a")).status, "unsupported");
  assert.equal((await missing.owner.get("a")).checkedAt, undefined);
  missing.accounts[0]!.enabled = false;
  assert.equal((await missing.owner.get("a", true)).status, "disabled");
  missing.accounts.splice(0, 1);
  assert.equal((await missing.owner.get("a")).status, "removed");
  assert.equal(missing.counts().locks, 1);
  const empty = fixture(async () => ({ windows: [] }));
  assert.equal((await empty.owner.get("a")).status, "unknown");
  assert.equal((await empty.owner.get("a")).checkedAt, undefined);
});

test("quota credential refresh uses context CAS and accepts only its own new generation", async () => {
  const f = fixture(async (context) => {
    const grant = await context.read();
    await context.write({ ...grant!, access: "private-refreshed" });
    return { windows: [{ name: "Monthly", used: 10 }] };
  });
  assert.equal((await f.owner.get("a")).status, "ready");
  assert.equal(f.accounts[0]!.generation, 2);
  assert.equal((await f.owner.get("a")).status, "ready");
  assert.equal(f.counts().locks, 1);
});

test("external generation changes and account removal reject late readings and grant writes", async () => {
  for (const change of ["generation", "disabled", "removed"] as const) {
    const pending = deferred<unknown>(),
      began = deferred<AuthDriverContext>();
    const f = fixture(async (context) => {
      await context.read();
      began.resolve(context);
      return pending.promise;
    });
    const result = f.owner.get("a");
    const context = await began.promise;
    if (change === "removed") f.accounts.splice(0, 1);
    else {
      f.accounts[0]!.generation++;
      if (change === "disabled") f.accounts[0]!.enabled = false;
    }
    await assert.rejects(context.write({ type: "oauth", access: "private-late" }));
    pending.resolve({ windows: [{ name: "Weekly", used: 10 }] });
    const view = await result;
    assert.equal(view.status, change === "generation" ? "error" : change);
    assert.equal(view.windows.length, 0);
    assert.equal(view.checkedAt, undefined);
  }
});

test("invalidation and disposal release callers even if the old driver ignores abort", async () => {
  const pending = deferred<unknown>(),
    began = deferred<void>();
  const f = fixture(async () => {
    began.resolve();
    return pending.promise;
  });
  const result = f.owner.get("a");
  await began.promise;
  f.close();
  const view = await result;
  assert.equal(view.error, "service_closed");
  pending.resolve({ windows: [{ name: "Old", used: 20 }] });
  assert.equal(f.controllers.size, 0);
});

test("a newer account generation supersedes an in-flight reading without replacing its cache", async () => {
  const pending = deferred<unknown>(),
    began = deferred<void>();
  let calls = 0;
  const f = fixture(async (context) => {
    await context.read();
    if (++calls === 1) {
      began.resolve();
      return pending.promise;
    }
    return { windows: [{ name: "New", used: 70 }] };
  });
  const old = f.owner.get("a");
  await began.promise;
  f.accounts[0]!.generation++;
  const latest = await f.owner.get("a");
  assert.equal(latest.windows[0]!.usedPercent, 70);
  assert.equal((await old).error, "account_changed");
  pending.resolve({ windows: [{ name: "Old", used: 5 }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.owner.get("a")).windows[0]!.usedPercent, 70);
  assert.equal(calls, 2);
});

test("quota timeout returns a bounded error and cannot accept a later credential write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = deferred<unknown>(),
    began = deferred<AuthDriverContext>();
  const f = fixture(async (context) => {
    await context.read();
    began.resolve(context);
    return pending.promise;
  });
  const reading = f.owner.get("a");
  const context = await began.promise;
  t.mock.timers.tick(30_000);
  const view = await reading;
  assert.equal(view.error, "request_failed");
  assert.equal(view.checkedAt, undefined);
  await assert.rejects(context.write({ type: "oauth", access: "private-late" }));
  pending.resolve({ windows: [{ name: "Late", used: 1 }] });
  assert.equal(f.controllers.size, 0);
});

test("ProviderAccounts exposes quota through the real account lifecycle and cancels removal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "provider-quota-"));
  const stored = new Map<string, string>(),
    pending = deferred<unknown>(),
    began = deferred<void>();
  const service = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [{ id: "fixture", name: "Fixture" }],
    credentials: {
      load: async (key) => stored.get(key) ?? null,
      save: async (key, value) => {
        stored.set(key, value);
      },
      delete: async (key) => {
        stored.delete(key);
      },
    },
    factory: async () => ({
      methods: async () => [{ id: "login", label: "Login", type: "oauth" }],
      authorize: async () => ({
        method: "code",
        complete: async () => ({ type: "oauth", access: "fixture-only" }),
      }),
      models: async () => [],
      fetch: async () => {
        throw new Error("must not infer");
      },
      quota: async (context) => {
        await context.read();
        began.resolve();
        return pending.promise;
      },
    }),
  });
  try {
    const login = await service.startAuthorization({ channelId: "fixture", methodId: "login" });
    const completed = await service.completeAuthorization(login.attemptId, "fixture");
    const connectionId = completed.connectionId!;
    const quota = service.getQuota(connectionId);
    await began.promise;
    await service.removeAccount(connectionId);
    assert.equal((await quota).status, "removed");
    pending.resolve({ windows: [{ name: "Late", used: 1 }] });
    assert.equal((await service.getQuota(connectionId)).status, "removed");
  } finally {
    pending.resolve({ windows: [] });
    await service.dispose();
    await new Promise((resolve) => setImmediate(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("an Antigravity manual refresh waits for automatic quota and runs exactly one print query", async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  const modes: boolean[] = [];
  const f = fixture(async (context) => {
    modes.push(context.quotaPrintOnly === true);
    if (modes.length === 1) {
      started.resolve();
      await release.promise;
    }
    return { windows: [{ name: "Quota", used: 20 }] };
  });
  f.accounts[0]!.channelId = "antigravity-cli";
  try {
    const automatic = f.owner.get("a");
    await started.promise;
    const manual = [f.owner.get("a", true), f.owner.get("a", true)];
    release.resolve();
    await Promise.all([automatic, ...manual]);
    assert.deepEqual(modes, [false, true]);
  } finally {
    release.resolve();
    f.owner.dispose();
  }
});
