import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthDriver } from "@lcode/provider-node";
import type { ProviderAccountView } from "@lcode/shared";
import { Emitter } from "@lcode/rpc";
import { ProviderAccounts } from "./providerAccounts.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { RemoteProviderAccounts } from "./remoteProviderAccounts.js";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";

function createTestDriver(
  fetchImpl: AuthDriver["fetch"] = async () => new Response("ok"),
): AuthDriver {
  return {
    routingSingleAttempt: true,
    methods: async () => [{ id: "login", label: "Login", type: "oauth" }],
    authorize: async () => ({
      method: "code",
      complete: async () => ({ type: "oauth", access: "fixture" }),
    }),
    models: async () => [
      {
        id: "model-a",
        name: "Model A",
        protocol: "openai-chat-completions",
        baseURL: "https://fixture.invalid/v1",
      },
    ],
    fetch: fetchImpl,
  };
}

function createStoredAccount(overrides: {
  connectionId: string;
  channelId: string;
  displayName?: string;
  grant?: Record<string, unknown>;
}) {
  return {
    connectionId: overrides.connectionId,
    channelId: overrides.channelId,
    displayName: overrides.displayName ?? overrides.connectionId,
    enabled: true,
    generation: 1,
    grant: { type: "oauth", ...overrides.grant },
    models: [
      {
        id: "model-a",
        name: "Model A",
        protocol: "openai-chat-completions",
        baseURL: "https://fixture.invalid/v1",
      },
    ],
  };
}

test("ProviderAccountScheduler isolates blockedCount by channel and forgetAccount cleans blocked/recovery state", async () => {
  let now = 1_000;
  const scheduler = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "reliable-first" }),
    { peek: () => undefined },
    { now: () => now },
  );
  const invocation = (attemptId: string) => ({
    capability: "single-attempt-routing-v1" as const,
    attemptId,
    createdAt: now,
    workspaceKey: "ws-1",
    sessionId: "session-1",
    turnId: "turn-1",
  });
  const model = {
    id: "model-a",
    name: "Model A",
    protocol: "openai-chat-completions" as const,
    baseURL: "https://fixture.invalid/v1",
  };

  // 渠道 A 的账号 1 命中 401 永久鉴权阻断，渠道 B 的账号 2 正常执行。
  const accA = { connectionId: "acc-a", generation: 1, routingEpoch: 0, channelId: "codex" };
  const accB = { connectionId: "acc-b", generation: 1, routingEpoch: 0, channelId: "claude" };
  const resA = await scheduler.reserve(
    "codex",
    [{ account: accA, model }],
    new Request("https://fixture.invalid/v1/chat/completions", { method: "POST" }),
    invocation("attempt-a"),
  );
  resA.lease.dispatch();
  resA.finish(accA, new Response("unauthorized", { status: 401 }), false);

  const resB = await scheduler.reserve(
    "claude",
    [{ account: accB, model }],
    new Request("https://fixture.invalid/v1/chat/completions", { method: "POST" }),
    invocation("attempt-b"),
  );
  resB.lease.dispatch();
  resB.finish(accB, new Response("ok", { status: 200 }), true);

  assert.equal(scheduler.readDiagnostics("codex")?.blockedCount, 1);
  assert.equal(
    scheduler.readDiagnostics("claude")?.blockedCount,
    0,
    "blocked account on codex must not inflate claude diagnostics",
  );

  // 同时对 acc-a 制造一次 429 冷却，确认 forgetAccount 一并清理 blocked 与 recovery。
  const accA2 = { connectionId: "acc-a2", generation: 1, routingEpoch: 0, channelId: "codex" };
  const resA2 = await scheduler.reserve(
    "codex",
    [{ account: accA2, model }],
    new Request("https://fixture.invalid/v1/chat/completions", { method: "POST" }),
    invocation("attempt-a2"),
  );
  resA2.lease.dispatch();
  resA2.finish(
    accA2,
    new Response("rate limited", {
      status: 429,
      headers: { "retry-after": "60", "x-lcode-rate-limit-scope": "key" },
    }),
    false,
  );
  assert.equal(scheduler.readDiagnostics("codex")?.recoveryCount, 1);

  scheduler.forgetAccount("acc-a");
  assert.equal(scheduler.readDiagnostics("codex")?.blockedCount, 0);
  assert.equal(
    scheduler.readDiagnostics("codex")?.recoveryCount,
    1,
    "forgetting acc-a keeps acc-a2 cooling state intact",
  );

  scheduler.forgetAccount("acc-a2");
  assert.equal(scheduler.readDiagnostics("codex")?.recoveryCount, 0);
  scheduler.dispose();
});

test("removeAccount triggers onChannelEmptied only on the last account and ignores cleanup error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-remove-emptied-"));
  const id1 = "00000000-0000-4000-8000-000000000011";
  const id2 = "00000000-0000-4000-8000-000000000012";
  const otherId = "00000000-0000-4000-8000-000000000013";
  let stored = JSON.stringify({
    version: 1,
    accounts: [
      createStoredAccount({ connectionId: id1, channelId: "codex" }),
      createStoredAccount({ connectionId: id2, channelId: "codex" }),
      createStoredAccount({ connectionId: otherId, channelId: "claude" }),
    ],
  });
  const emptied: string[] = [];
  let shouldFailCleanup = false;
  const accounts = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [
      { id: "codex", name: "Codex" },
      { id: "claude", name: "Claude" },
    ],
    credentials: {
      load: async () => stored,
      save: async (_key, value) => {
        stored = value;
      },
      delete: async () => {},
    },
    factory: async () => createTestDriver(),
    onChannelEmptied: async (channelId) => {
      emptied.push(channelId);
      if (shouldFailCleanup) throw new Error("secondary cleanup failure");
    },
  });
  try {
    await accounts.removeAccount(id1);
    assert.deepEqual(emptied, [], "removing 1 of 2 accounts must not empty the channel");

    shouldFailCleanup = true;
    const viewAfterSecond = await accounts.removeAccount(id2);
    assert.deepEqual(emptied, ["codex"]);
    assert.deepEqual(
      viewAfterSecond.accounts.map((item) => item.connectionId),
      [otherId],
      "onChannelEmptied error must not fail committed account removal",
    );
  } finally {
    await accounts.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("removeChannelAccounts atomically removes all accounts of a channel, preserves others, and removes orphan antigravity homes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-remove-channel-"));
  const originalXdgState = process.env.XDG_STATE_HOME;
  const isolatedStateRoot = join(dir, "state");
  process.env.XDG_STATE_HOME = isolatedStateRoot;
  const id1 = "00000000-0000-4000-8000-000000000021";
  const id2 = "00000000-0000-4000-8000-000000000022";
  const otherId = "00000000-0000-4000-8000-000000000023";
  let stored = JSON.stringify({
    version: 1,
    accounts: [
      createStoredAccount({
        connectionId: id1,
        channelId: "antigravity-cli",
        grant: { metadata: { agyHome: "homeaaaa1" } },
      }),
      createStoredAccount({
        connectionId: id2,
        channelId: "agy-cli",
        grant: { metadata: { agyHome: "homebbbb2" } },
      }),
      createStoredAccount({ connectionId: otherId, channelId: "codex" }),
    ],
  });
  let disposedCount = 0;
  const emptied: string[] = [];
  const accounts = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [
      { id: "antigravity-cli", name: "Antigravity CLI" },
      { id: "codex", name: "Codex" },
    ],
    credentials: {
      load: async () => stored,
      save: async (_key, value) => {
        stored = value;
      },
      delete: async () => {},
    },
    factory: async () => ({
      ...createTestDriver(),
      dispose: async () => {
        disposedCount++;
      },
    }),
    onChannelEmptied: async (channelId) => {
      emptied.push(channelId);
    },
  });
  const homeA = join(isolatedStateRoot, "lcode-agy-bridge", "accounts", "homeaaaa1");
  const homeB = join(isolatedStateRoot, "lcode-agy-bridge", "accounts", "homebbbb2");
  try {
    await mkdir(homeA, { recursive: true });
    await mkdir(homeB, { recursive: true });
    await accounts.refreshModels(id1);
    await accounts.refreshModels(id2);
    const view = await accounts.removeChannelAccounts("agy-cli");
    assert.deepEqual(
      view.accounts.map((item) => item.connectionId),
      [otherId],
    );
    assert.deepEqual(emptied, ["antigravity-cli"]);
    assert.ok(disposedCount >= 2);
    await assert.rejects(stat(homeA));
    await assert.rejects(stat(homeB));

    // 幂等二次删除不报错，仍允许清理潜在残留覆盖。
    await accounts.removeChannelAccounts("antigravity-cli");
    assert.deepEqual(emptied, ["antigravity-cli", "antigravity-cli"]);
  } finally {
    if (originalXdgState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = originalXdgState;
    await accounts.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("local removeAccount suppresses self-watch bounce while external window writes still propagate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-self-watch-"));
  const watchFile = join(dir, "credentials.json");
  const id1 = "00000000-0000-4000-8000-000000000031";
  const id2 = "00000000-0000-4000-8000-000000000032";
  const saved = new Map<string, string>([
    [
      "model-provider-oauth-accounts-v1",
      JSON.stringify({
        version: 1,
        accounts: [
          createStoredAccount({ connectionId: id1, channelId: "codex" }),
          createStoredAccount({ connectionId: id2, channelId: "codex" }),
        ],
      }),
    ],
  ]);
  let writes = 0;
  const credentials = {
    load: async (key: string) => saved.get(key) ?? null,
    save: async (key: string, value: string) => {
      saved.set(key, value);
      const temp = join(dir, `credentials-${++writes}.tmp`);
      await writeFile(temp, JSON.stringify([...saved]));
      await rename(temp, watchFile);
    },
    delete: async (key: string) => {
      saved.delete(key);
    },
  };
  await writeFile(watchFile, JSON.stringify([...saved]));
  const first = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    watchFile,
    channels: [{ id: "codex", name: "Codex" }],
    credentials,
    factory: async () => createTestDriver(),
  });
  const second = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    watchFile,
    channels: [{ id: "codex", name: "Codex" }],
    credentials,
    factory: async () => createTestDriver(),
  });
  try {
    await first.getView();
    await second.getView();
    const firstEvents: number[] = [];
    let secondNotified!: () => void;
    const secondReady = new Promise<void>((resolve) => {
      secondNotified = resolve;
    });
    const offFirst = first.onDidChange((view) => firstEvents.push(view.revision));
    const offSecond = second.onDidChange((view) => {
      if (view.accounts.length === 1) secondNotified();
    });
    try {
      await first.removeAccount(id1);
      await secondReady;
      // 给文件系统监听器留出防抖窗口，验证本地写入方没有二次自我回弹。
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal(
        firstEvents.length,
        1,
        `expected exactly one publish on local writer, got revisions ${JSON.stringify(firstEvents)}`,
      );
      assert.equal((await second.getView()).accounts.length, 1);
    } finally {
      offFirst.dispose();
      offSecond.dispose();
    }
  } finally {
    await first.dispose();
    await second.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("RemoteProviderAccounts.removeChannelAccounts uses atomic relay method and falls back for legacy Hosts", async () => {
  const makeRelay = (mode: "atomic" | "omitted" | "method-not-found") => {
    const emitter = new Emitter<ProviderAccountView>();
    let revision = 1;
    let accounts = [
      {
        connectionId: "acc-1",
        channelId: "agy-cli",
        displayName: "A1",
        enabled: true,
        status: "ready" as const,
        models: [],
      },
      {
        connectionId: "acc-2",
        channelId: "agy-cli",
        displayName: "A2",
        enabled: true,
        status: "ready" as const,
        models: [],
      },
      {
        connectionId: "acc-3",
        channelId: "codex",
        displayName: "C1",
        enabled: true,
        status: "ready" as const,
        models: [],
      },
    ];
    const removedIndividually: string[] = [];
    const removedChannels: string[] = [];
    const currentView = (): ProviderAccountView => ({
      revision,
      channels: [
        { id: "agy-cli", name: "Antigravity CLI", methods: [] },
        { id: "codex", name: "Codex", methods: [] },
      ],
      accounts,
    });
    const service = {
      onDidChange: emitter.event,
      getView: async () => currentView(),
      checkinAccount: async () => currentView(),
      checkinAll: async () => currentView(),
      setAutomaticCheckin: async () => currentView(),
      startAuthorization: async () => {
        throw new Error("unused");
      },
      getAuthorization: async () => {
        throw new Error("unused");
      },
      completeAuthorization: async () => {
        throw new Error("unused");
      },
      cancelAuthorization: async () => {
        throw new Error("unused");
      },
      refreshModels: async () => currentView(),
      getQuota: async () => {
        throw new Error("unused");
      },
      setAccountEnabled: async () => currentView(),
      removeAccount: async (id: string) => {
        removedIndividually.push(id);
        accounts = accounts.filter((item) => item.connectionId !== id);
        revision++;
        return currentView();
      },
      ...(mode === "atomic"
        ? {
            removeChannelAccounts: async (channelId: string) => {
              removedChannels.push(channelId);
              accounts = accounts.filter((item) => item.channelId !== channelId);
              revision++;
              return currentView();
            },
          }
        : mode === "method-not-found"
          ? {
              removeChannelAccounts: async () => {
                throw new Error("Method not found: removeChannelAccounts");
              },
            }
          : {}),
      open: async () => {
        throw new Error("unused");
      },
      read: async () => {
        throw new Error("unused");
      },
      cancel: async () => {},
    } as ProviderAccountRelayService;
    return { service, emitter, removedIndividually, removedChannels };
  };

  for (const mode of ["atomic", "omitted", "method-not-found"] as const) {
    const relay = makeRelay(mode);
    const remote = new RemoteProviderAccounts();
    const detach = remote.attach(relay.service);
    try {
      const view = await remote.removeChannelAccounts("antigravity-cli");
      assert.deepEqual(
        view.accounts.map((item) => item.connectionId),
        ["acc-3"],
      );
      if (mode === "atomic") {
        assert.deepEqual(relay.removedChannels, ["agy-cli"]);
        assert.deepEqual(relay.removedIndividually, []);
      } else {
        assert.deepEqual(relay.removedIndividually, ["acc-1", "acc-2"]);
      }
    } finally {
      detach();
      remote.dispose();
      relay.emitter.dispose();
    }
  }
});
