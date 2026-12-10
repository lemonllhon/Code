import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import type { AuthDriver } from "@lcode/provider-node";
import { ProviderAccountRefreshOwner } from "./providerAccountRefreshOwner.js";
import { ProviderAccountDriverCleanup } from "./providerAccountDriverCleanup.js";
import { ProviderAccounts } from "./providerAccounts.js";

test("temporary driver cleanup cannot poison channel reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-channel-close-"));
  let closeCount = 0;
  const accounts = new ProviderAccounts({
    lockPath: join(directory, "credentials"),
    credentials: { load: async () => null, save: async () => {}, delete: async () => {} },
    channels: [{ id: "fixture", name: "Fixture" }],
    factory: async () =>
      ({
        methods: async () => [],
        dispose: async () => {
          if (++closeCount === 1) throw new Error("fixture metadata cleanup");
        },
      }) as unknown as AuthDriver,
  });
  try {
    const first = await accounts.getView();
    assert.deepEqual(first.channels, [
      { id: "fixture", name: "Fixture", methods: [], checkinSupported: false },
    ]);
    assert.deepEqual((await accounts.getView()).channels, first.channels);
  } finally {
    await accounts.dispose();
    await rm(directory, { recursive: true, force: true });
  }
  assert.equal(closeCount, 2, "the Host retries retirement of the original driver");
});

test("account deletion publishes the committed state independently of driver cleanup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-account-remove-"));
  const connectionId = "00000000-0000-4000-8000-000000000001";
  let stored = JSON.stringify({
    version: 1,
    accounts: [
      {
        connectionId,
        channelId: "fixture",
        displayName: "Fixture",
        enabled: true,
        generation: 1,
        grant: { type: "oauth" },
        models: [],
      },
    ],
  });
  let factories = 0;
  let runtimeCloses = 0;
  const accounts = new ProviderAccounts({
    lockPath: join(directory, "credentials"),
    credentials: {
      load: async () => stored,
      save: async (_key, value) => {
        stored = value;
      },
      delete: async () => {},
    },
    channels: [{ id: "fixture", name: "Fixture" }],
    factory: async () => {
      const runtime = ++factories === 1;
      return {
        methods: async () => [],
        models: async () => [],
        dispose: async () => {
          if (runtime && ++runtimeCloses === 1) throw new Error("fixture runtime cleanup");
        },
      } as unknown as AuthDriver;
    },
  });
  try {
    assert.equal((await accounts.refreshModels(connectionId)).accounts.length, 1);
    const published: string[][] = [];
    const subscription = accounts.onDidChange((view) =>
      published.push(view.accounts.map((account) => account.connectionId)),
    );
    try {
      assert.deepEqual((await accounts.removeAccount(connectionId)).accounts, []);
      assert.deepEqual(JSON.parse(stored).accounts, []);
      assert.deepEqual(published, [[]]);
      assert.equal(runtimeCloses, 1);
    } finally {
      subscription.dispose();
    }
  } finally {
    await accounts.dispose();
    await rm(directory, { recursive: true, force: true });
  }
  assert.equal(runtimeCloses, 2);
});

test("two Host account owners keep the original file lock until detached rotation completes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-account-close-"));
  let release!: () => void;
  const rotation = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const first = new ProviderAccountRefreshOwner(join(directory, "credentials"));
  const second = new ProviderAccountRefreshOwner(join(directory, "credentials"));
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const original = first.run("fixture", async () => {
    first.retain("fixture", rotation);
    order.push("first");
    entered();
  });
  await started;
  const replacement = second.run("fixture", async () => {
    order.push("second");
  });
  try {
    await setImmediate();
    assert.deepEqual(order, ["first"]);
    release();
    await Promise.all([original, replacement]);
    assert.deepEqual(order, ["first", "second"]);
  } finally {
    release();
    await Promise.allSettled([original, replacement]);
    await rm(directory, { recursive: true, force: true });
  }
});

test("account cleanup keeps each failure and only retries the original unfinished drivers", async () => {
  let first = 0,
    second = 0;
  const drivers = [
    {
      dispose: async () => {
        first++;
      },
    },
    {
      dispose: async () => {
        if (++second === 1) throw new Error("fixture close");
      },
    },
  ] as AuthDriver[];
  const owner = new ProviderAccountDriverCleanup();
  await assert.rejects(owner.close(drivers), /cleanup failed/);
  await owner.close(drivers);
  await owner.close(drivers);
  assert.equal(first, 1);
  assert.equal(second, 2);
});

test("account cleanup waits for pending construction and observes late retirement failure", async () => {
  const owner = new ProviderAccountDriverCleanup();
  const gate = Promise.withResolvers<void>();
  let activeClosed = false,
    lateCloses = 0,
    closed = false;
  const late = {
    dispose: async () => {
      if (++lateCloses === 1) throw new Error("late cleanup failure");
    },
  } as AuthDriver;
  const creating = owner.construct(async () => {
    await gate.promise;
    await owner.retire(late);
  });
  const constructionFailure = assert.rejects(creating, /late cleanup failure/);
  const closing = owner.close([
    {
      dispose: async () => {
        activeClosed = true;
      },
    } as AuthDriver,
  ]);
  const closeFailure = assert.rejects(closing, /cleanup failed/).then(() => {
    closed = true;
  });
  await setImmediate();
  assert.equal(activeClosed, true);
  assert.equal(closed, false);
  gate.resolve();
  await Promise.all([constructionFailure, closeFailure]);
  await owner.close([]);
  assert.equal(lateCloses, 2);
});
