import assert from "node:assert/strict";
import test from "node:test";
import type { IProviderAccountService, IProviderSettingsService } from "@lcode/services";
import type { ProviderAccountView, ProviderApiQuotaSnapshot } from "@lcode/shared";
import {
  ensureApiProviderQuota,
  ensureOAuthChannelQuotas,
  getQuotaCacheSnapshotKey,
  invalidateApiProviderQuota,
  publishApiQuotaSnapshot,
  publishOAuthAccountView,
  publishOAuthQuota,
  readCachedApiProviderQuota,
  readCachedOAuthChannelEntries,
  subscribeQuotaCache,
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

test("publishApiQuotaSnapshot and publishOAuthQuota deduplicate equal payloads without broadcasting", () => {
  const apiService = {} as IProviderSettingsService;
  const oauthService = {} as IProviderAccountService;
  let notifications = 0;
  const dispose = subscribeQuotaCache(oauthService, apiService, () => {
    notifications += 1;
  });
  try {
    const apiSnapshot: ProviderApiQuotaSnapshot = {
      providerId: "deepseek",
      supported: true,
      status: "ready",
      totalEnabledKeys: 1,
      truncated: false,
      items: [{ keyId: "k1", status: "ready", balance: 12.5, currency: "CNY", stale: false }],
    };
    publishApiQuotaSnapshot(apiService, "deepseek", apiSnapshot, 1_000);
    assert.equal(notifications, 1);
    const keyAfterFirst = getQuotaCacheSnapshotKey(oauthService, apiService);

    // 重复发布结构等价快照只刷新 fetchedAt，不得递增版本号或通知全侧栏订阅者。
    publishApiQuotaSnapshot(apiService, "deepseek", structuredClone(apiSnapshot), 2_000);
    assert.equal(notifications, 1);
    assert.equal(getQuotaCacheSnapshotKey(oauthService, apiService), keyAfterFirst);

    publishApiQuotaSnapshot(
      apiService,
      "deepseek",
      {
        ...apiSnapshot,
        items: [{ keyId: "k1", status: "ready", balance: 10.0, currency: "CNY", stale: false }],
      },
      3_000,
    );
    assert.equal(notifications, 2);

    const oauthQuota = {
      connectionId: "acc-1",
      source: "upstream" as const,
      status: "ready" as const,
      stale: false,
      windows: [{ id: "5h", name: "5h", remainingPercent: 80 }],
    };
    publishOAuthQuota(oauthService, "acc-1", oauthQuota, 1_000);
    assert.equal(notifications, 3);
    publishOAuthQuota(oauthService, "acc-1", structuredClone(oauthQuota), 2_000);
    assert.equal(notifications, 3);
    publishOAuthQuota(
      oauthService,
      "acc-1",
      { ...oauthQuota, status: "removed", windows: [] },
      3_000,
    );
    assert.equal(notifications, 4);
    // 已移除的账号再次收到 removed 不再重复广播。
    publishOAuthQuota(
      oauthService,
      "acc-1",
      { ...oauthQuota, status: "removed", windows: [] },
      4_000,
    );
    assert.equal(notifications, 4);
  } finally {
    dispose();
  }
});
