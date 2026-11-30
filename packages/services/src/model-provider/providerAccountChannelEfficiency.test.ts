import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AuthDriver } from "@lcode/provider-node";
import { loadProviderAuthChannels } from "./providerAccountStoreSchema.js";
import { ProviderAccounts } from "./providerAccounts.js";

test("loadProviderAuthChannels bounds concurrent driver creation and awaits retirement", async () => {
  let activeDrivers = 0;
  let maxConcurrentDrivers = 0;
  const retiredOrder: string[] = [];
  const channels = Array.from({ length: 8 }, (_, index) => ({
    id: `ch-${index}`,
    name: `Channel ${index}`,
  }));

  const result = await loadProviderAuthChannels(
    channels,
    async (channelId) => {
      activeDrivers++;
      maxConcurrentDrivers = Math.max(maxConcurrentDrivers, activeDrivers);
      return {
        methods: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return [{ id: "oauth", label: channelId, type: "oauth" }];
        },
        dispose: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          retiredOrder.push(channelId);
          activeDrivers--;
        },
      } as unknown as AuthDriver;
    },
    (driver) => driver.dispose?.(),
    2,
  );

  assert.equal(result.length, 8);
  assert.deepEqual(
    result.map((c) => c.id),
    channels.map((c) => c.id),
  );
  assert.ok(maxConcurrentDrivers <= 2, `expected concurrency <= 2, got ${maxConcurrentDrivers}`);
  assert.equal(activeDrivers, 0);
  assert.equal(retiredOrder.length, 8);
});

test("ProviderAccounts retires idle account drivers and reconstructs on demand", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-driver-idle-"));
  const connectionId = "00000000-0000-4000-8000-000000000009";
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
  let created = 0;
  let disposed = 0;
  const accounts = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    driverIdleTimeoutMs: 40,
    channels: [{ id: "fixture", name: "Fixture" }],
    credentials: {
      load: async () => stored,
      save: async (_k, value) => {
        stored = value;
      },
      delete: async () => {},
    },
    factory: async () => {
      created++;
      return {
        methods: async () => [],
        models: async () => [],
        dispose: async () => {
          disposed++;
        },
      } as unknown as AuthDriver;
    },
  });

  try {
    await accounts.refreshModels(connectionId);
    const createdAfterFirst = created;
    const disposedAfterFirst = disposed;
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(
      disposed > disposedAfterFirst,
      `expected idle driver to be retired (disposed=${disposed}, before=${disposedAfterFirst})`,
    );
    await accounts.refreshModels(connectionId);
    assert.ok(
      created > createdAfterFirst,
      `expected driver to be reconstructed on demand (created=${created}, before=${createdAfterFirst})`,
    );
  } finally {
    await accounts.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
