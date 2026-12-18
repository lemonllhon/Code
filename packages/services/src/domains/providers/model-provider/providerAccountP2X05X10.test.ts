import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProviderRegistry, type Provider } from "@lcode/provider";
import { parseOAuthPluginRisk, readPackageJsonProviderRisk } from "./oauthPluginRisk.js";
import { stageOAuthPlugin } from "./oauthPluginPackage.js";
import { ProviderAccounts } from "./providerAccounts.js";
import { projectProviderAccount, type StoredAccount } from "./providerAccountStoreSchema.js";
import {
  resolveClaudeSignInExpiresAt,
  resolveCodexCreditsPool,
} from "./providerAccountAuthProjection.js";
import {
  normalizeProviderAccountQuota,
  lastSuccessfulReading,
} from "./providerAccountQuotaNormalization.js";
import { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { createProviderCatalogClient } from "./providerCatalogClient.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function fakeJwt(payload: Record<string, unknown>): string {
  return `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
}

function makeAccount(overrides: Partial<StoredAccount>): StoredAccount {
  return {
    connectionId: "11111111-1111-4111-8111-111111111111",
    channelId: "claude",
    displayName: "user@example.com",
    enabled: true,
    generation: 1,
    grant: { type: "oauth" },
    models: [],
    ...overrides,
  };
}

test("X05 Claude 30-day sign-in warning enforces 7-day window, 3-day skew, and omits expired rows", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const claudeAccount = (
    refreshTokenExpiresAt: number | undefined,
    expiresAt = now + 3600_000,
    authorizationStatus?: StoredAccount["authorizationStatus"],
  ) =>
    makeAccount({
      channelId: "claude",
      authorizationStatus,
      grant: {
        type: "oauth",
        claudeCredentials: {
          claudeAiOauth: {
            refreshToken: "rt_fixture",
            expiresAt,
            ...(refreshTokenExpiresAt !== undefined ? { refreshTokenExpiresAt } : {}),
          },
        },
      },
    });

  // Within 7 days -> surfaced on both account projection and helper.
  const in5Days = now + 5 * DAY_MS;
  assert.equal(
    projectProviderAccount(claudeAccount(in5Days), false, now).signInExpiresAt,
    new Date(in5Days).toISOString(),
  );
  // Already past expiry -> surfaced.
  const past1h = now - 3600_000;
  assert.equal(
    resolveClaudeSignInExpiresAt(claudeAccount(past1h), now),
    new Date(past1h).toISOString(),
  );
  // Beyond 7 days -> omitted.
  assert.equal(resolveClaudeSignInExpiresAt(claudeAccount(now + 8 * DAY_MS), now), undefined);
  // Access token outlasts refreshTokenExpiresAt by > 3 days (skew rule) -> omitted.
  assert.equal(
    resolveClaudeSignInExpiresAt(claudeAccount(in5Days, in5Days + 4 * DAY_MS), now),
    undefined,
  );
  // Missing refreshTokenExpiresAt -> omitted.
  assert.equal(resolveClaudeSignInExpiresAt(claudeAccount(undefined), now), undefined);
  // Already signed out (expired) -> omitted so row says signed out only.
  assert.equal(
    resolveClaudeSignInExpiresAt(claudeAccount(in5Days, now + 3600_000, "expired"), now),
    undefined,
  );
});

test("X05 Codex shared workspace creditsPool is opaque, groups 2+ seats, and never leaks workspace id", async () => {
  const seatA = makeAccount({
    connectionId: "11111111-1111-4111-8111-111111111111",
    channelId: "codex",
    displayName: "a@example.com",
    grant: { type: "oauth", accountId: "ws-secret-team-99" },
  });
  const seatB = makeAccount({
    connectionId: "22222222-2222-4222-8222-222222222222",
    channelId: "codex",
    displayName: "b@example.com",
    grant: {
      type: "oauth",
      idToken: fakeJwt({
        "https://api.openai.com/auth": { chatgpt_account_id: "ws-secret-team-99" },
      }),
    },
  });
  const seatSolo = makeAccount({
    connectionId: "33333333-3333-4333-8333-333333333333",
    channelId: "codex",
    displayName: "solo@example.com",
    grant: { type: "oauth", accountId: "ws-solo-1" },
  });
  const accounts = [seatA, seatB, seatSolo];

  const poolA = resolveCodexCreditsPool(seatA, accounts);
  const poolB = resolveCodexCreditsPool(seatB, accounts);
  assert.ok(poolA && poolA.startsWith("codex-pool-"));
  assert.equal(poolA, poolB);
  assert.equal(poolA.includes("ws-secret-team-99"), false);
  assert.equal(resolveCodexCreditsPool(seatSolo, accounts), undefined);

  const quotas = new ProviderAccountQuotas(
    {
      read: async () => accounts,
      driver: async () => ({
        routingSingleAttempt: true,
        methods: async () => [],
        models: async () => [],
        authorize: async () => {
          throw new Error("unused");
        },
        fetch: async () => new Response(),
        quota: async () => ({ credits: { balance: 16723.7 }, plan_type: "team" }),
      }),
      context: () => ({ read: async () => ({ type: "oauth" }), write: async () => {} }),
      track: () => new AbortController(),
      untrack: () => {},
      withAccountLock: async (_a, op) => op(),
      closed: () => false,
    },
    () => Date.parse("2026-12-18T12:00:00.000Z"),
  );
  const qA = await quotas.get(seatA.connectionId);
  const qB = await quotas.get(seatB.connectionId);
  const qSolo = await quotas.get(seatSolo.connectionId);
  assert.equal(qA.creditsPool, poolA);
  assert.equal(qB.creditsPool, poolA);
  assert.equal(qSolo.creditsPool, undefined);
  assert.equal(JSON.stringify([qA, qB, qSolo]).includes("ws-secret-team-99"), false);
});

test("X05 MiniMax resetCards trims ids, drops >200 char ids without truncation, sorts by until, and retains on error", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const reading = normalizeProviderAccountQuota(
    "minimax-code",
    {
      windows: [{ name: "5 hours", used: 20 }],
      resets: {
        count: 3,
        each: [
          { id: `  ${"x".repeat(201)}  `, window: "weekly" },
          { id: "  card-later  ", until: "2031-01-02T00:00:00.000Z", window: "fiveHour" },
          { id: "card-soon", until: 1924992000, window: "fiveHour" },
        ],
      },
    },
    now,
  );
  assert.deepEqual(reading.resetCards, [
    { id: "card-soon", until: "2031-01-01T00:00:00.000Z", window: "fiveHour" },
    { id: "card-later", until: "2031-01-02T00:00:00.000Z", window: "fiveHour" },
    { window: "weekly" },
  ]);
  const fallback = lastSuccessfulReading({
    connectionId: "c1",
    source: "upstream",
    status: "ready",
    windows: reading.windows,
    stale: false,
    checkedAt: new Date(now).toISOString(),
    resetCards: reading.resetCards,
  });
  assert.deepEqual(fallback.resetCards, reading.resetCards);
});

test("X05 Gemini bare ID resolves models/<id> on miss while exact bare ID wins, and catalog reads model.name", async () => {
  const makeModel = (modelId: string) =>
    ({
      modelId,
      config: { optionSpecs: { reasoningLevel: { values: ["off"] } } },
    }) as unknown as Provider["models"][number];
  const registry = new ProviderRegistry([
    {
      providerId: "google",
      providerName: "Google AI Studio",
      config: {} as Provider["config"],
      models: [makeModel("models/gemini-3.5-flash")],
    },
    {
      providerId: "relay",
      providerName: "Relay",
      config: {} as Provider["config"],
      models: [makeModel("gemini-3.5-flash"), makeModel("models/gemini-3.5-flash")],
    },
  ]);

  assert.equal(registry.getModel("google", "gemini-3.5-flash")?.modelId, "models/gemini-3.5-flash");
  assert.equal(
    registry.getModel("google", "models/gemini-3.5-flash")?.modelId,
    "models/gemini-3.5-flash",
  );
  assert.equal(registry.getModel("google", "other/gemini-3.5-flash"), undefined);
  assert.equal(registry.getModel("relay", "gemini-3.5-flash")?.modelId, "gemini-3.5-flash");

  const client = createProviderCatalogClient(async () =>
    Response.json({ models: [{ name: "models/gemini-2.5-flash" }] }),
  );
  try {
    const catalog = await client.listModels({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "k", apiKeys: [{ id: "k", apiKey: "k", enabled: true }] },
      api: {
        type: "openai-chat-completions",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      },
    });
    assert.deepEqual(catalog.models, ["models/gemini-2.5-flash"]);
  } finally {
    await client.disposeAndWait?.();
  }
});

test("X10-oauth: risk parser filters Bidi/control chars, caps 300 code points, and surfaces through local OAuth plugins", async (t) => {
  assert.deepEqual(parseOAuthPluginRisk(true), { risk: true });
  assert.deepEqual(parseOAuthPluginRisk(false), { risk: false });
  assert.deepEqual(parseOAuthPluginRisk("   "), { risk: false });
  assert.deepEqual(parseOAuthPluginRisk(123), { risk: false });
  assert.deepEqual(parseOAuthPluginRisk("line 1\n  line 2"), {
    risk: true,
    riskNote: "line 1 line 2",
  });
  // Bidi override or control char keeps risk=true while discarding spoofed text.
  assert.deepEqual(parseOAuthPluginRisk("safe \u202E text"), { risk: true });
  assert.deepEqual(parseOAuthPluginRisk("bad\u0007bell"), { risk: true });
  const longNote = parseOAuthPluginRisk("界".repeat(320));
  assert.equal(longNote.risk, true);
  assert.equal(Array.from(longNote.riskNote!).length, 300);
  assert.ok(longNote.riskNote!.endsWith("…"));

  // package.json compatibility reader
  assert.deepEqual(
    readPackageJsonProviderRisk(
      JSON.stringify({ magpie: { providers: { demo: { risk: "Vendor bans accounts" } } } }),
      "demo",
    ),
    { risk: true, riskNote: "Vendor bans accounts" },
  );

  const dir = await mkdtemp(join(tmpdir(), "lcode-oauth-risk-"));
  const source = join(dir, "src");
  const root = join(dir, "plugins");
  let service: ProviderAccounts | undefined;
  t.after(async () => {
    await service?.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(source, { recursive: true });
  await writeFile(
    join(source, "lcode-oauth.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "risk-demo",
      name: "Risk Demo",
      version: "1.0.0",
      entry: "index.mjs",
      files: ["index.mjs"],
    }),
  );
  await writeFile(
    join(source, "package.json"),
    JSON.stringify({
      magpie: { providers: { "risk-demo": { risk: "Spoof\u202Etext" } } },
    }),
  );
  await writeFile(
    join(source, "index.mjs"),
    `export function createDriver() {
      return {
        routingSingleAttempt: true,
        methods: async () => [{ id: "login", label: "Login", type: "oauth" }],
        authorize: async () => ({ method: "code", complete: async () => ({ type: "oauth", identityKey: "k" }) }),
        models: async () => [],
        fetch: async () => new Response("ok"),
      };
    }`,
  );
  let seenConfirm: { risk?: boolean; riskNote?: string } | undefined;
  const ticket = await stageOAuthPlugin(source, root, async (info) => {
    seenConfirm = { risk: info.risk, riskNote: info.riskNote };
    return true;
  });
  assert.ok(ticket);
  assert.deepEqual(seenConfirm, { risk: true, riskNote: undefined });

  service = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    oauthPluginRoot: root,
    channels: [],
    credentials: { load: async () => null, save: async () => {}, delete: async () => {} },
  });
  const view = await service.importOAuthPlugin(ticket);
  assert.equal(view.channels[0]?.risk, true);
  assert.equal(view.channels[0]?.riskNote, undefined);
});
