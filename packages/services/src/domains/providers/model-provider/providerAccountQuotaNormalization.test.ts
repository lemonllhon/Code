import assert from "node:assert/strict";
import { test } from "node:test";
import { providerAccountQuotaSchema } from "@lcode/shared";
import { normalizeProviderAccountQuota } from "./providerAccountQuotaNormalization.js";

const now = Date.parse("2026-10-11T04:00:00Z");
const pluginChannels = [
  "bigmodel",
  "zai",
  "chatgpt-api",
  "claude",
  "cline",
  "commandcode-plan",
  "cursor",
  "devin",
  "factory",
  "grok",
  "kiro",
  "minimax-code",
  "minimax-code-global",
  "mimo-app",
  "qoder",
  "qoder-cn",
  "trae-cn",
  "trae-global",
  "workbuddy",
  "workbuddy-ai",
  "zed",
];

for (const channel of pluginChannels) {
  test(`${channel}: all plugin scopes use canonical priority and preserve exclusions`, () => {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        windows: [
          { name: "Scoped", used: 100, models: ["paid", "free"], notModels: ["free"] },
          {
            name: "Canonical",
            used: 100,
            includedModelIds: ["explicit"],
            excludedModelIds: ["explicit-free"],
            models: ["ignored"],
            notModels: ["ignored-free"],
          },
          {
            name: "Empty canonical",
            used: 20,
            includedModelIds: [],
            excludedModelIds: [],
            models: ["ignored"],
            notModels: ["ignored-free"],
          },
        ],
      },
      now,
    );
    assert.deepEqual(result.windows[0]!.includedModelIds, ["paid", "free"]);
    assert.deepEqual(result.windows[0]!.excludedModelIds, ["free"]);
    assert.deepEqual(result.windows[1]!.includedModelIds, ["explicit"]);
    assert.deepEqual(result.windows[1]!.excludedModelIds, ["explicit-free"]);
    assert.deepEqual(result.windows[2]!.includedModelIds, []);
    assert.deepEqual(result.windows[2]!.excludedModelIds, []);
  });

  test(`${channel}: finite incomplete windows recover without weakening a complete exhausted window`, () => {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        windows: [
          {
            name: "Missing",
            limit: 100,
            amount: 20,
            display: "known counts",
            includedModelIds: ["other"],
          },
          { name: "Only limit", limit: 100 },
          { name: "Exhausted", remaining: 0, limit: 100 },
          { name: "Percent zero", used: 0 },
          { name: "Unlimited", unlimited: true },
          { name: "Hint", kind: "informational", display: "hint" },
        ],
      },
      now,
    );
    assert.equal(result.partial, true);
    // amount+limit gives a verifiable remaining value; a limit alone does not.
    assert.equal(result.windows[0]!.quality, "fresh");
    assert.equal(result.windows[1]!.quality, "partial");
    assert.equal(result.windows[2]!.quality, "fresh");
    assert.equal(result.windows[2]!.remaining, 0);
    assert.equal(result.windows[3]!.quality, "fresh");
    assert.equal(result.windows[4]!.quality, "fresh");
    assert.equal(result.windows[5]!.quality, "fresh");
    assert.equal(normalizeProviderAccountQuota(channel, { windows: [] }, now).partial, undefined);
    assert.equal(
      normalizeProviderAccountQuota(channel, { supported: false }, now).partial,
      undefined,
    );
  });
}

for (const [channel, payload] of [
  [
    "codex",
    {
      rate_limit: {
        primary_window: { limit_window_seconds: 18000 },
        secondary_window: { used_percent: 100 },
      },
    },
  ],
  [
    "copilot",
    {
      quota_snapshots: {
        chat: { entitlement: 100 },
        premium_interactions: { entitlement: 100, quota_remaining: 0 },
      },
    },
  ],
  ["gemini", { buckets: [{ modelId: "missing" }, { modelId: "exhausted", remainingFraction: 0 }] }],
] as const) {
  test(`${channel}: native normalization marks missing numbers partial and explicit exhaustion fresh`, () => {
    const result = normalizeProviderAccountQuota(channel, payload, now);
    assert.equal(result.partial, true);
    assert.equal(result.windows[0]!.quality, "partial");
    assert.equal(result.windows[1]!.quality, "fresh");
    assert.equal(result.windows[1]!.usedPercent, 100);
  });
}

test("Copilot keeps explicit finite zero entitlement and distinguishes unreported remaining", () => {
  const complete = normalizeProviderAccountQuota(
    "copilot",
    { quota_snapshots: { chat: { entitlement: 0, quota_remaining: 0 } } },
    now,
  );
  assert.equal(complete.windows.length, 1);
  assert.equal(complete.windows[0]!.remaining, 0);
  assert.equal(complete.windows[0]!.limit, 0);
  assert.equal(complete.windows[0]!.quality, "fresh");
  const missing = normalizeProviderAccountQuota(
    "copilot",
    { quota_snapshots: { chat: { entitlement: 0 } } },
    now,
  );
  assert.equal(missing.windows[0]!.remaining, undefined);
  assert.equal(missing.windows[0]!.quality, "partial");
  assert.equal(missing.partial, true);
});

test("native unlimited and informational reset counts do not create incomplete limiting windows", () => {
  for (const result of [
    normalizeProviderAccountQuota(
      "codex",
      { credits: { unlimited: true }, rate_limit_reset_credits: { available_count: 0 } },
      now,
    ),
    normalizeProviderAccountQuota(
      "copilot",
      { quota_snapshots: { chat: { unlimited: true } } },
      now,
    ),
  ]) {
    assert.equal(result.partial, undefined);
    for (const window of result.windows) assert.equal(window.quality, "fresh");
  }
});

test("malformed native numeric readings remain partial without inventing zero", () => {
  for (const [channel, payload] of [
    ["codex", { rate_limit: { primary_window: { used_percent: "bad" } } }],
    ["copilot", { quota_snapshots: { chat: { entitlement: 100, quota_remaining: "bad" } } }],
    ["gemini", { buckets: [{ modelId: "model", remainingFraction: "bad" }] }],
  ] as const) {
    const result = normalizeProviderAccountQuota(channel, payload, now);
    assert.equal(result.partial, true);
    assert.equal(result.windows[0]!.quality, "partial");
    assert.equal(result.windows[0]!.usedPercent, undefined);
  }
});

test("component failure keeps complete quota trusted but legacy root partial stays conservative", () => {
  for (const payload of [
    { error: "auxiliary failure", windows: [{ name: "Exhausted", used: 100 }] },
    { partial: true, windows: [{ name: "Exhausted", used: 100, quality: "fresh" }] },
  ]) {
    const result = normalizeProviderAccountQuota("cline", payload, now);
    assert.equal(result.partial, true);
    assert.equal(result.windows[0]!.quality, "fresh");
  }
  const legacy = normalizeProviderAccountQuota(
    "cline",
    { partial: true, windows: [{ name: "Exhausted", used: 100 }] },
    now,
  );
  assert.notEqual(legacy.windows[0]!.quality, "fresh");
  const explicitPartial = normalizeProviderAccountQuota(
    "cline",
    { windows: [{ name: "Incomplete source", used: 100, quality: "partial" }] },
    now,
  );
  assert.equal(explicitPartial.windows[0]!.quality, "partial");
  assert.equal(explicitPartial.partial, true);
});

test("strict quota DTO accepts only declared optional window quality", () => {
  const dto = {
    connectionId: "fixture",
    source: "upstream",
    status: "ready",
    stale: false,
    windows: [{ id: "w", name: "Quota", quality: "fresh" }],
  };
  assert.equal(providerAccountQuotaSchema.safeParse(dto).success, true);
  assert.equal(
    providerAccountQuotaSchema.safeParse({
      ...dto,
      windows: [{ ...dto.windows[0], quality: "invented" }],
    }).success,
    false,
  );
});

test("malformed canonical scopes cannot fall back to a broader trusted scope", () => {
  for (const scope of [
    { includedModelIds: null, models: ["model"] },
    { excludedModelIds: [false], notModels: ["model"] },
  ]) {
    const result = normalizeProviderAccountQuota(
      "factory",
      { windows: [{ name: "Quota", used: 0, ...scope }] },
      now,
    );
    assert.equal(result.partial, true);
    assert.equal(result.windows[0]!.quality, "partial");
    assert.equal(result.windows[0]!.includedModelIds, undefined);
  }
});

test("MiMo Token Plan aside is informational only on an explicitly confirmed App billing path", () => {
  for (const quotaBillingPath of ["app", "token-plan", undefined]) {
    const result = normalizeProviderAccountQuota(
      "mimo-app",
      {
        quotaBillingPath,
        windows: [
          { name: "7 days", used: 20 },
          { name: "Token Plan · API key", used: 100, aside: true },
        ],
      },
      now,
    );
    assert.equal(result.windows[1]!.kind === "informational", quotaBillingPath === "app");
  }
  const fallback = normalizeProviderAccountQuota(
    "mimo-app",
    { quotaBillingPath: "token-plan", windows: [{ name: "Token Plan", used: 100 }] },
    now,
  );
  assert.notEqual(fallback.windows[0]!.kind, "informational");
  assert.equal(fallback.windows[0]!.quality, "fresh");
});

test("Cursor finite On-demand caps remain limiting even when a legacy adapter sets aside", () => {
  const result = normalizeProviderAccountQuota(
    "cursor",
    {
      windows: [{ name: "On-demand", aside: true, used: 100, amount: 20, limit: 20, unit: "usd" }],
    },
    now,
  );
  assert.notEqual(result.windows[0]!.kind, "informational");
  assert.equal(result.windows[0]!.remaining, 0);
  assert.equal(result.windows[0]!.quality, "fresh");
});

test("aside semantics follow each fixed vendor contract and keep real limits", () => {
  for (const [channel, names] of [
    ["factory", ["5 hours", "Droid Core · 7 days", "Extra usage"]],
    ["cursor", ["Cursor Models", "Other Models", "Total", "Grok Bot", "Grok Bot (trial)"]],
    ["minimax-code", ["Image · 5 hours", "Video · 7 days"]],
    ["minimax-code-global", ["Image · Allowance"]],
  ] as const) {
    const result = normalizeProviderAccountQuota(
      channel,
      { windows: names.map((name) => ({ name, aside: true, used: 100 })) },
      now,
    );
    for (const window of result.windows)
      assert.equal(window.kind, "informational", `${channel}/${window.name}`);
  }
  for (const [channel, name] of [
    ["grok", "Rate limit"],
    ["grok", "On-demand"],
    ["devin", "ACUs"],
    ["custom", "Allowance"],
    ["minimax-code", "7 days"],
    ["minimax-code", "General · 7 days"],
    ["factory", "Custom budget"],
    ["cursor", "Custom budget"],
  ]) {
    const result = normalizeProviderAccountQuota(
      channel!,
      { windows: [{ name, aside: true, used: 100 }] },
      now,
    );
    assert.notEqual(result.windows[0]!.kind, "informational", `${channel}/${name}`);
    assert.equal(result.windows[0]!.usedPercent, 100);
  }
});
test("normalizes Codex windows, explicit zero and credits without exposing account data", () => {
  const result = normalizeProviderAccountQuota(
    "codex",
    {
      plan_type: "plus",
      access_token: "private-token",
      account_id: "private-id",
      credits: { balance: "0", has_credits: false },
      rate_limit: {
        primary_window: {
          used_percent: 25,
          limit_window_seconds: 18000,
          reset_after_seconds: 3600,
        },
        secondary_window: {
          used_percent: 0,
          limit_window_seconds: 604800,
          reset_at: now / 1000 + 86400,
        },
      },
    },
    now,
  );
  assert.equal(result.status, "ready");
  assert.equal(result.plan, "plus");
  assert.equal(result.balance, "0 credits");
  assert.deepEqual(
    result.windows
      .filter((w) => w.id !== "credits")
      .map((w) => [w.usedPercent, w.remainingPercent]),
    [
      [25, 75],
      [0, 100],
    ],
  );
  assert.equal(result.windows[0]!.resetAt, "2026-10-11T05:00:00.000Z");
  assert.deepEqual(
    result.windows.find((w) => w.id === "credits"),
    { id: "credits", name: "Credits", remaining: 0, kind: "informational", quality: "fresh" },
  );
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("normalizes Copilot numeric strings and exhausted pooled premium allowance", () => {
  const result = normalizeProviderAccountQuota(
    "copilot",
    {
      copilot_plan: "business",
      quota_reset_date: "2026-11-01",
      quota_snapshots: {
        chat: { unlimited: true, has_quota: false },
        completions: { entitlement: "400", quota_remaining: "300" },
        premium_interactions: { unlimited: true, has_quota: false },
      },
    },
    now,
  );
  assert.equal(result.windows[0]!.unlimited, true);
  assert.equal(result.windows[0]!.usedPercent, undefined);
  assert.equal(result.windows[1]!.used, 100);
  assert.equal(result.windows[1]!.remainingPercent, 75);
  assert.equal(result.windows[2]!.usedPercent, 100);
  assert.equal(result.windows[2]!.unlimited, undefined);
  assert.equal(result.windows[1]!.resetAt, "2026-11-01T00:00:00.000Z");
});

test("normalizes Gemini model buckets, retaining unknown fractions", () => {
  const gemini = normalizeProviderAccountQuota(
    "gemini",
    {
      buckets: [
        { modelId: "gemini-pro", remainingFraction: 0.75, resetTime: "2026-10-12T00:00:00Z" },
        { modelId: "gemini-flash", resetTime: "2026-10-12T00:00:00Z" },
      ],
    },
    now,
  );
  assert.equal(gemini.windows[0]!.usedPercent, 25);
  assert.equal(gemini.windows[1]!.usedPercent, undefined);
  assert.equal(gemini.windows[1]!.remainingPercent, undefined);
});

test("normalizes every plugin channel's shared usage schema through a bounded whitelist", () => {
  for (const channel of [
    "bigmodel",
    "zai",
    "cline",
    "commandcode-plan",
    "cursor",
    "devin",
    "factory",
    "grok",
    "kiro",
    "minimax-code",
    "minimax-code-global",
    "mimo-app",
    "qoder",
    "qoder-cn",
    "trae-cn",
    "trae-global",
    "workbuddy",
    "workbuddy-ai",
    "zed",
  ]) {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        plan: "Pro",
        user: "private-account",
        balance: "$1.50",
        signIn: "kept",
        metadata: { token: "private-token" },
        windows: [
          {
            name: "Credits",
            used: 25,
            amount: 10,
            limit: 40,
            unit: "credits",
            display: "10 / 40",
            resetSecs: 3600,
            access: "private-token",
          },
        ],
      },
      now,
    );
    assert.equal(result.status, "ready", channel);
    assert.equal(result.windows[0]!.usedPercent, 25, channel);
    assert.equal(result.windows[0]!.used, 10, channel);
    assert.equal(result.windows[0]!.resetAt, "2026-10-11T05:00:00.000Z", channel);
    assert.equal(JSON.stringify(result).includes("private"), false);
    assert.equal(
      providerAccountQuotaSchema.safeParse({
        connectionId: "test",
        source: "upstream",
        stale: false,
        ...result,
      }).success,
      true,
    );
  }
});

test("distinguishes unsupported, empty, unknown, failed and malformed responses", () => {
  assert.equal(
    normalizeProviderAccountQuota(
      "claude",
      { supported: false, reason: "private", url: "https://private.invalid" },
      now,
    ).status,
    "unsupported",
  );
  assert.equal(
    normalizeProviderAccountQuota("chatgpt-api", { status: "unsupported" }, now).status,
    "unsupported",
  );
  assert.equal(normalizeProviderAccountQuota("zed", { windows: [] }, now).status, "unknown");
  assert.equal(
    normalizeProviderAccountQuota("zed", { plan: "Pro", windows: [] }, now).status,
    "unknown",
  );
  assert.equal(
    normalizeProviderAccountQuota("zed", { windows: [{ name: "Unknown" }] }, now).windows[0]!
      .usedPercent,
    undefined,
  );
  assert.deepEqual(normalizeProviderAccountQuota("zed", { error: "Bearer private-secret" }, now), {
    status: "error",
    windows: [],
    error: "request_failed",
  });
  assert.equal(normalizeProviderAccountQuota("codex", "secret", now).error, "invalid_response");
  const result = normalizeProviderAccountQuota(
    "zed",
    {
      plan: "Bearer private-secret",
      windows: [
        {
          name: "Quota",
          used: NaN,
          amount: Infinity,
          limit: -2,
          resetsAt: "bad",
          display: "access_token=private",
        },
      ],
    },
    now,
  );
  assert.equal(result.status, "unknown");
  assert.equal(result.windows[0]!.usedPercent, undefined);
  assert.equal(result.windows[0]!.limit, undefined);
  assert.equal(result.plan, undefined);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("plugin information rows do not turn placeholder zeros into full allowance", () => {
  for (const [channel, name, display] of [
    ["cline", "Credits", "12 credits used"],
    ["factory", "Extra usage", "$5.00"],
    ["cursor", "On-demand", "$2.00"],
    ["bigmodel", "Gift plans to claim in the ZCode app", "1 · Start Plan"],
    ["zai", "Gift plans to claim in the ZCode app", "1 · Start Plan"],
  ]) {
    const result = normalizeProviderAccountQuota(
      channel!,
      { windows: [{ name, used: 0, aside: true, display }] },
      now,
    );
    assert.equal(result.status, "ready");
    assert.equal(result.windows[0]!.display, display);
    assert.equal(result.windows[0]!.usedPercent, undefined);
    assert.equal(result.windows[0]!.remainingPercent, undefined);
    assert.equal(result.windows[0]!.kind, "informational");
  }
  for (const name of ["Total", "Grok Bot", "Grok Bot (trial)"]) {
    const result = normalizeProviderAccountQuota(
      "cursor",
      { windows: [{ name, used: 100, aside: true }] },
      now,
    );
    assert.equal(result.windows[0]!.kind, "informational");
    assert.equal(result.windows[0]!.usedPercent, 100, "real counters remain visible");
  }
  for (const [channel, window] of [
    ["devin", { name: "ACUs", used: 0, aside: true, display: "0 / 50 ACUs" }],
    ["cline", { name: "Credits", used: 0, amount: 0, limit: 50, aside: true, display: "0 / 50" }],
  ] as const) {
    const result = normalizeProviderAccountQuota(channel, { windows: [window] }, now);
    assert.equal(result.windows[0]!.usedPercent, window.used);
  }
});

for (const channel of ["workbuddy", "workbuddy-ai"])
  test(`${channel} preserves supplier model scopes without treating credit windows as informational`, () => {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        windows: [
          {
            name: "Credits",
            models: ["paid-model", "free-model"],
            notModels: ["free-model"],
            used: 100,
            amount: 560,
            limit: 560,
            unit: "credits",
          },
          { name: "Explicit scope", includedModelIds: ["explicit"], models: ["ignored"] },
        ],
      },
      now,
    );
    assert.deepEqual(result.windows[0]!.includedModelIds, ["paid-model", "free-model"]);
    assert.deepEqual(result.windows[0]!.excludedModelIds, ["free-model"]);
    assert.deepEqual(result.windows[1]!.includedModelIds, ["explicit"]);
    assert.equal(result.windows[0]!.remaining, 0);
    assert.notEqual(result.windows[0]!.kind, "informational");
  });

test("ZCode preserves explicit model membership and marks MCP counters as informational", () => {
  for (const channel of ["zai", "bigmodel"]) {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        windows: [
          { name: "MCP · Month", aside: true, used: 100, amount: 100, limit: 100 },
          { name: "Gift pool", models: ["gift-model"], notModels: ["standard-model"], used: 100 },
          { name: "Plain display label", used: 20 },
        ],
      },
      now,
    );
    assert.equal(result.windows[0]!.kind, "informational");
    assert.equal(result.windows[0]!.remaining, 0, "counters remain visible");
    assert.deepEqual(result.windows[1]!.includedModelIds, ["gift-model"]);
    assert.deepEqual(result.windows[1]!.excludedModelIds, ["standard-model"]);
    assert.equal(result.windows[2]!.includedModelIds, undefined, "do not infer scope from labels");
    assert.equal(
      providerAccountQuotaSchema.safeParse({
        connectionId: "fixture",
        channelId: channel,
        source: "upstream",
        stale: false,
        ...result,
      }).success,
      true,
    );
  }
});

test("WorkBuddy cannot replace windows of different model scopes with the total", () => {
  const window = (name: string, used: number, notModels: string[]) => ({
    name,
    unit: "credits",
    amount: used,
    limit: 100,
    notModels,
  });
  const out = normalizeProviderAccountQuota(
    "workbuddy",
    {
      windows: [
        { ...window("Credits", 100, []), aside: true },
        { ...window("Extra credits", 25, ["deepseek-v4.1-flash"]), aside: true },
        window("Total credits", 60, ["deepseek-v4.1-flash"]),
      ],
    },
    Date.now(),
  );
  const base = out.windows.find((entry) => entry.name === "Credits");
  assert.ok(base);
  assert.notEqual(base.kind, "informational");
  assert.equal(base.remaining, 0);
});

for (const channel of ["minimax-code", "minimax-code-global"]) {
  test(`${channel} shows check-in credits and reset cards while the spent plan remains a routing limit`, () => {
    const result = normalizeProviderAccountQuota(
      channel,
      {
        windows: [
          { name: "Plan", used: 100, amount: 10, limit: 10 },
          {
            id: "minimax-checkin-credits",
            name: "Check-in credits",
            remaining: 4,
            unit: "credits",
            kind: "informational",
          },
        ],
        resets: { count: 2, until: "2026-12-20T00:00:00.000Z" },
      },
      now,
    );
    assert.deepEqual(
      result.windows.map((w) => [w.name, w.remaining, w.kind]),
      [
        ["Plan", 0, undefined],
        ["Check-in credits", 4, "informational"],
        ["Reset cards", 2, "informational"],
      ],
    );
    assert.equal(result.windows[2]!.expiresAt, "2026-12-20T00:00:00.000Z");
  });
}
