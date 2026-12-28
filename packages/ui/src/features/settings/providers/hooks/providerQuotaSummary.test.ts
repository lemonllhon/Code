import assert from "node:assert/strict";
import test from "node:test";
import type {
  ProviderAccount,
  ProviderAccountQuota,
  ProviderApiQuotaSnapshot,
} from "@lcode/shared";
import {
  findModelQuotaBadge,
  formatQuotaResetCountdown,
  formatShortWindowPrefix,
  selectPrimaryOAuthWindow,
  summarizeApiProviderQuota,
  summarizeOAuthChannelQuota,
} from "./providerQuotaSummary.js";

function account(id: string, enabled = true): ProviderAccount {
  return {
    connectionId: id,
    channelId: "codex",
    displayName: id,
    enabled,
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  } as unknown as ProviderAccount;
}

function oauthQuota(
  connectionId: string,
  windows: ProviderAccountQuota["windows"],
  overrides: Partial<ProviderAccountQuota> = {},
): ProviderAccountQuota {
  return {
    connectionId,
    source: "upstream",
    status: "ready",
    windows,
    stale: false,
    ...overrides,
  };
}

test("formatShortWindowPrefix extracts compact period tags across zh-CN and en-US", () => {
  assert.equal(formatShortWindowPrefix({ id: "primary", name: "5 hours" }, "zh-CN"), "5h");
  assert.equal(formatShortWindowPrefix({ id: "weekly", name: "7-day rolling" }, "en-US"), "7d");
  assert.equal(formatShortWindowPrefix({ id: "monthly", name: "Monthly credits" }, "zh-CN"), "月");
  assert.equal(formatShortWindowPrefix({ id: "monthly", name: "Monthly credits" }, "en-US"), "mo");
  assert.equal(
    formatShortWindowPrefix({ id: "premium", name: "Premium requests" }, "en-US"),
    undefined,
  );
});

test("selectPrimaryOAuthWindow prefers model-scoped windows, critical bottlenecks, and shorter periods", () => {
  const shortAndLong = [
    { id: "secondary", name: "7 days", remainingPercent: 80, kind: "rate" as const },
    { id: "primary", name: "5 hours", remainingPercent: 97, kind: "rate" as const },
  ];
  assert.equal(selectPrimaryOAuthWindow(shortAndLong)?.id, "primary");

  const criticalLong = [
    { id: "secondary", name: "7 days", remainingPercent: 8, kind: "rate" as const },
    { id: "primary", name: "5 hours", remainingPercent: 90, kind: "rate" as const },
  ];
  assert.equal(selectPrimaryOAuthWindow(criticalLong)?.id, "secondary");

  const modelScoped = [
    {
      id: "gemini-pro",
      name: "Gemini Pro",
      modelId: "gemini-4-neon",
      remainingPercent: 64,
      kind: "rate" as const,
    },
    {
      id: "claude-pool",
      name: "Claude Pool",
      modelId: "claude-sonnet",
      remainingPercent: 20,
      kind: "rate" as const,
    },
  ];
  assert.equal(selectPrimaryOAuthWindow(modelScoped, "gemini-4-neon")?.id, "gemini-pro");

  // 供应商级摘要（无 modelId）优先账号全局窗口，不被单个子模型的低余量池劫持。
  const mixed = [
    { id: "primary", name: "5 hours", remainingPercent: 95, kind: "rate" as const },
    {
      id: "mini",
      name: "Mini pool",
      includedModelIds: ["codex-mini"],
      remainingPercent: 12,
      kind: "rate" as const,
    },
  ];
  assert.equal(selectPrimaryOAuthWindow(mixed)?.id, "primary");
  assert.equal(selectPrimaryOAuthWindow(mixed, "codex-mini")?.id, "mini");
});

test("Antigravity CLI keeps grouped quota details accessible without assigning Claude usage to Neon", () => {
  const channelId = "antigravity-cli";
  const neon = "gemini-4-neon";
  const pool = { id: "5h", name: "5 hours", pool: "Claude", usedPercent: 100 };
  const unknown = {
    account: { ...account("unknown"), channelId },
    quota: oauthQuota("unknown", [{ ...pool, kind: "informational" }]),
  };
  const scoped = {
    account: { ...account("scoped"), channelId },
    quota: oauthQuota("scoped", [{ ...pool, includedModelIds: ["claude"] }]),
  };
  const filtered = {
    account: { ...account("filtered"), channelId },
    quota: oauthQuota("filtered", [
      { id: "5h", name: "5 hours", kind: "informational", usedPercent: 100 },
    ]),
  };
  for (const entry of [unknown, scoped, filtered]) {
    const badge = summarizeOAuthChannelQuota([entry], "zh-CN", neon)?.badge;
    assert.equal(badge?.primary, "—");
    assert.equal(badge?.severity, "normal");
    assert.equal(badge?.prefix, undefined);
    assert.equal(findModelQuotaBadge([entry], neon, "en-US"), null);
  }
  assert.equal(summarizeOAuthChannelQuota([unknown], "en-US"), null);
  const legacy = { ...unknown, account: { ...unknown.account, channelId: "agy-cli" } };
  assert.equal(summarizeOAuthChannelQuota([legacy], "en-US", neon)?.badge.primary, "—");
  assert.equal(summarizeOAuthChannelQuota([scoped], "en-US")?.badge.primary, "0%");
  const summary = summarizeOAuthChannelQuota([unknown, scoped], "en-US", "claude");
  assert.equal(summary?.selectedConnectionId, "scoped");
  assert.equal(summary?.badge.primary, "0%");
  assert.equal(summary?.badge.severity, "danger");
  assert.equal(
    summarizeOAuthChannelQuota([{ ...unknown, account: account("unknown") }], "en-US", neon),
    null,
  );
});

test("summarizeOAuthChannelQuota selects healthiest enabled account and appends account count", () => {
  const summary = summarizeOAuthChannelQuota(
    [
      {
        account: account("acc-exhausted"),
        quota: oauthQuota("acc-exhausted", [
          { id: "primary", name: "5 hours", remainingPercent: 0, kind: "rate" },
        ]),
      },
      {
        account: account("acc-healthy"),
        quota: oauthQuota("acc-healthy", [
          { id: "primary", name: "5 hours", remainingPercent: 97, kind: "rate" },
          { id: "secondary", name: "7 days", remainingPercent: 72, kind: "rate" },
        ]),
      },
      {
        account: account("acc-disabled", false),
        quota: oauthQuota("acc-disabled", [
          { id: "primary", name: "5 hours", remainingPercent: 100, kind: "rate" },
        ]),
      },
    ],
    "zh-CN",
  );
  assert.ok(summary);
  assert.equal(summary.selectedConnectionId, "acc-healthy");
  assert.equal(summary.totalAccounts, 2);
  assert.equal(summary.badge.prefix, "5h");
  assert.equal(summary.badge.primary, "97%");
  assert.equal(summary.badge.countBadge, "· 2");
  assert.equal(summary.badge.text, "5h 97% · 2");
  assert.equal(summary.badge.severity, "normal");
});

test("findModelQuotaBadge returns model-specific remaining badge only for scoped windows", () => {
  const entries = [
    {
      account: account("acc-1"),
      quota: oauthQuota("acc-1", [
        { id: "global", name: "5 hours", remainingPercent: 90, kind: "rate" },
        {
          id: "m1",
          name: "Neon pool",
          includedModelIds: ["gemini-4-neon"],
          remainingPercent: 12,
          kind: "rate",
        },
      ]),
    },
  ];
  const matched = findModelQuotaBadge(entries, "gemini-4-neon", "zh-CN");
  assert.equal(matched?.text, "12%");
  assert.equal(matched?.severity, "warning");
  assert.equal(findModelQuotaBadge(entries, "other-model", "zh-CN"), null);
});

test("summarizeApiProviderQuota aggregates same-currency balances and hides unsupported providers", () => {
  const unsupported: ProviderApiQuotaSnapshot = {
    providerId: "openai",
    supported: false,
    status: "unsupported",
    totalEnabledKeys: 1,
    truncated: false,
    items: [],
  };
  assert.equal(summarizeApiProviderQuota(unsupported, "zh-CN"), null);

  const deepseek: ProviderApiQuotaSnapshot = {
    providerId: "deepseek",
    adapterId: "deepseek",
    supported: true,
    status: "ready",
    totalEnabledKeys: 2,
    truncated: false,
    items: [
      { keyId: "k1", status: "ready", currency: "CNY", balance: 42.5, stale: false },
      { keyId: "k2", status: "ready", currency: "CNY", balance: 17.5, stale: false },
    ],
  };
  const badge = summarizeApiProviderQuota(deepseek, "zh-CN");
  assert.equal(badge?.primary, "¥60");
  assert.equal(badge?.countBadge, "· 2");
  assert.equal(badge?.text, "¥60 · 2");
  assert.equal(badge?.severity, "normal");

  const openrouter: ProviderApiQuotaSnapshot = {
    providerId: "openrouter",
    adapterId: "openrouter",
    supported: true,
    status: "ready",
    totalEnabledKeys: 1,
    truncated: false,
    items: [
      { keyId: "k1", status: "ready", currency: "USD", limit: 100, remaining: 10, stale: false },
    ],
  };
  const orBadge = summarizeApiProviderQuota(openrouter, "en-US");
  assert.equal(orBadge?.primary, "$10");
  assert.equal(orBadge?.severity, "warning");
});

test("formatQuotaResetCountdown renders concise localized countdowns", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.equal(formatQuotaResetCountdown("2026-12-04T12:25:00.000Z", "zh-CN", now), "25m 后重置");
  assert.equal(
    formatQuotaResetCountdown("2026-12-04T15:12:00.000Z", "en-US", now),
    "Resets in 3h 12m",
  );
  assert.equal(formatQuotaResetCountdown("2026-12-07T14:00:00.000Z", "zh-CN", now), "3d 2h 后重置");
});
