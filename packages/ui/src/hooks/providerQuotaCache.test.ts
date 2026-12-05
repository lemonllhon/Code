import assert from "node:assert/strict";
import test from "node:test";
import type { IProviderAccountService, IProviderSettingsService } from "@lcode/services";
import type { ProviderAccountView, ProviderApiQuotaSnapshot } from "@lcode/shared";
import {
  ensureApiProviderQuota,
  ensureOAuthChannelQuotas,
  invalidateApiProviderQuota,
  publishApiQuotaSnapshot,
  publishOAuthAccountView,
  readCachedApiProviderQuota,
  readCachedOAuthChannelEntries,
} from "./providerQuotaCache.js";

test("invalidateApiProviderQuota clears cached snapshot and ignores late in-flight results", async () => {
  let resolveQuota!: (snapshot: ProviderApiQuotaSnapshot) => void;
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const service = {
    getApiKeyQuotas: () =>
      new Promise<ProviderApiQuotaSnapshot>((resolve) => {
        resolveQuota = resolve;
        notifyStarted();
      }),
  } as unknown as IProviderSettingsService;

  const snapshot: ProviderApiQuotaSnapshot = {
    providerId: "api-1",
    supported: true,
    status: "ready",
    totalEnabledKeys: 1,
    truncated: false,
    items: [],
  };
  publishApiQuotaSnapshot(service, "api-1", snapshot);
  assert.equal(readCachedApiProviderQuota(service, "api-1")?.providerId, "api-1");

  invalidateApiProviderQuota(service, "api-1");
  assert.equal(readCachedApiProviderQuota(service, "api-1"), null);

  // 在途查询期间删除供应商并失效缓存后，迟到返回不能重新写入快照。
  const inflight = ensureApiProviderQuota(service, "api-1", { force: true });
  await started;
  invalidateApiProviderQuota(service, "api-1");
  resolveQuota(snapshot);
  await inflight;
  assert.equal(readCachedApiProviderQuota(service, "api-1"), null);
});

test("ensureOAuthChannelQuotas drops removed quota responses when an account is deleted mid-flight", async () => {
  let resolveQuota!: (value: {
    connectionId: string;
    source: "upstream";
    status: "removed";
    stale: false;
    windows: [];
  }) => void;
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const view: ProviderAccountView = {
    revision: 1,
    channels: [{ id: "codex", name: "OpenAI Codex", methods: [] }],
    accounts: [
      {
        connectionId: "acc-1",
        channelId: "codex",
        displayName: "Account 1",
        enabled: true,
        status: "ready",
        models: [],
      },
    ],
  };
  const service = {
    onDidChange: () => ({ dispose: () => {} }),
    getView: async () => view,
    getQuota: () =>
      new Promise((resolve) => {
        resolveQuota = resolve;
        notifyStarted();
      }),
  } as unknown as IProviderAccountService;

  const pending = ensureOAuthChannelQuotas(service, "codex");
  await started;
  publishOAuthAccountView(service, { ...view, revision: 2, accounts: [] });
  resolveQuota({
    connectionId: "acc-1",
    source: "upstream",
    status: "removed",
    stale: false,
    windows: [],
  });
  await pending;
  assert.deepEqual(readCachedOAuthChannelEntries(service, "codex"), []);
});
