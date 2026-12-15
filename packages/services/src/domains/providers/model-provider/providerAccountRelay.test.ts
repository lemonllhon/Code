import { randomUUID as routingUuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ChannelClient, ChannelServer, Emitter, ProxyChannel, type VSBuffer } from "@lcode/rpc";
import {
  ModelConfigRules,
  ProviderConfigMap,
  ProviderRegistryService,
  ProviderTemplateMap,
  createAccountProviderConfigSnapshot,
  parseProviderConfig,
  resolveModelSelectionSpeed,
} from "@lcode/provider";
import {
  PROVIDER_ACCOUNT_RELAY_CHANNEL,
  type ProviderAccountRelayOpen,
  type ProviderRoutingPolicy,
} from "@lcode/shared";
import { ProviderAccounts, type ProviderAccountsOptions } from "./providerAccounts.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { createProviderAccountsSource } from "./providerAccountsSource.js";
import { createProviderAccountRelaySource } from "./providerAccountRelaySource.js";
import { RemoteProviderAccounts } from "./remoteProviderAccounts.js";
import { waitForTicketRelay } from "./remoteProviderRequest.js";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";
import type { DesktopApiKeyRelay } from "./desktopApiKeyRelay.js";
import type { AuthDriver, AuthDriverContext } from "@lcode/provider-node";

const protocols = ["openai-chat-completions", "openai-responses", "anthropic-messages"] as const;
const paths = ["/chat/completions", "/responses", "/messages"] as const;

test("API Key 模型通过同一受信中继首发并保留三协议的响应与 key 选择", async (t) => {
  const sent: string[] = [];
  const { remote, frames, detachProxy, proxy } = await fixture(
    t,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      canRoute: async ({ providerId, modelId }) =>
        providerId === "fixture-api" && modelId === "model",
      send: async (target, request, keyId) => {
        assert.equal(target.providerId, "fixture-api");
        assert.equal(keyId, "fixture-key");
        assert.equal(request.headers.get("authorization"), null);
        assert.equal(request.headers.get("x-api-key"), null);
        assert.deepEqual(await request.json(), { model: "model", stream: true });
        sent.push(target.protocol);
        return new Response("data: result\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      },
    },
  );
  for (const [index, protocol] of protocols.entries()) {
    const target = {
      providerId: "fixture-api",
      modelId: "model",
      protocol,
      endpointKey: "a".repeat(64),
    };
    const ticket = await remote.resolveDesktopApiEgress(target);
    assert.ok(ticket);
    const response = await fetch(ticket.baseURL + paths[index], {
      method: "POST",
      headers: {
        authorization: "Bearer " + ticket.apiKey,
        "x-lcode-api-relay-key-id": "fixture-key",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "model", stream: true }),
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "data: result\n\n");
  }
  assert.deepEqual(sent, [...protocols]);
  const target = {
    providerId: "fixture-api",
    modelId: "model",
    protocol: protocols[0],
    endpointKey: "a".repeat(64),
  };
  const singleUse = await remote.resolveDesktopApiEgress(target);
  assert.ok(singleUse);
  const post = () =>
    fetch(singleUse.baseURL + paths[0], {
      method: "POST",
      headers: {
        authorization: "Bearer " + singleUse.apiKey,
        "x-lcode-api-relay-key-id": "fixture-key",
      },
      body: JSON.stringify({ model: "model", stream: true }),
    });
  const sameTicket = await Promise.all([post(), post()]);
  assert.deepEqual(sameTicket.map(({ status }) => status).sort(), [200, 403]);
  await Promise.all(sameTicket.map((response) => response.text()));
  assert.deepEqual(sent, [...protocols, protocols[0]]);

  const stale = await remote.resolveDesktopApiEgress(target);
  assert.ok(stale);
  detachProxy();
  const detachNew = remote.attach(proxy);
  t.after(detachNew);
  const rejected = await fetch(stale.baseURL + paths[0], {
    method: "POST",
    headers: { authorization: "Bearer " + stale.apiKey },
    body: JSON.stringify({ model: "model" }),
  });
  assert.equal(rejected.status, 502);
  assert.deepEqual((await rejected.json()) as unknown, {
    error: {
      code: "desktop_api_relay_unavailable",
      message: "Desktop model connection unavailable.",
      type: "provider_error",
      diagnostic: { phase: "execute", errorKind: "Error" },
    },
  });
  assert.deepEqual(sent, [...protocols, protocols[0]]);
  assert.equal(
    frames.some((frame) => frame.toString().includes(stale.apiKey)),
    false,
  );
});

async function fixture(
  t: test.TestContext,
  fetchHook?: (request: Request, context: AuthDriverContext) => Promise<Response>,
  routing?: ProviderRoutingPolicy,
  quota?: AuthDriver["quota"],
  readUsage?: ProviderAccountsOptions["readUsage"],
  apiKeyRelay?: DesktopApiKeyRelay,
  remoteClock?: { now: () => number; monotonicNow: () => number },
) {
  const directory = await mkdtemp(join(tmpdir(), "remote-oauth-relay-"));
  const saved = new Map<string, string>();
  const calls: string[] = [];
  const local = new ProviderAccounts({
    readUsage,
    readRouting: async () => routing,
    lockPath: join(directory, "accounts"),
    credentials: {
      load: async (key) => saved.get(key) ?? null,
      save: async (key, value) => {
        saved.set(key, value);
      },
      delete: async (key) => {
        saved.delete(key);
      },
    },
    factory: async (channelId) => {
      const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === channelId);
      return {
        routingSingleAttempt: true,
        methods: async () => [{ id: "login", label: "Fixture", type: "oauth" }],
        authorize: async () => ({
          method: "code",
          complete: async () => ({ type: "oauth", access: `secret-${channelId}`, revision: 0 }),
        }),
        models: async () => [
          {
            id: "fixture-model",
            name: "Fixture",
            protocol: protocols[index % 3]!,
            baseURL: "https://fixture.invalid/v1",
            contextWindow: 200000,
            toolCall: true,
          },
        ],
        checkin: async () => ({ outcome: "claimed", credit: 10, effects: { quotaChanged: true } }),
        ...(quota ? { quota } : {}),
        fetch: async (request, context) => {
          const grant = (await context.read())!;
          assert.equal(grant.access, `secret-${channelId}`);
          await context.write({ ...grant, revision: Number(grant.revision) + 1 });
          assert.equal(new URL(request.url).pathname, `/v1${paths[index % 3]}`);
          assert.equal(request.headers.get("x-lcode-session-id"), null);
          calls.push(channelId);
          if (fetchHook) return fetchHook(request, context);
          const body = new TextEncoder().encode(
            `data: {"channel":"${channelId}","tool_calls":[],"usage":{"total_tokens":7}}\n\ndata: [DONE]\n\n`,
          );
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(body.slice(0, 13));
                controller.enqueue(body.slice(13));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      };
    },
  });
  const source = createProviderAccountRelaySource(local, apiKeyRelay);
  const remote = new RemoteProviderAccounts(remoteClock);
  const toLocal = new Emitter<VSBuffer>();
  const toRemote = new Emitter<VSBuffer>();
  const frames: VSBuffer[] = [];
  const localProtocol = {
    onMessage: toLocal.event,
    send: (frame: VSBuffer) => {
      frames.push(frame);
      queueMicrotask(() => toRemote.fire(frame));
    },
  };
  const remoteProtocol = {
    onMessage: toRemote.event,
    send: (frame: VSBuffer) => {
      frames.push(frame);
      queueMicrotask(() => toLocal.fire(frame));
    },
  };
  const localClient = new ChannelClient(localProtocol);
  const remoteClient = new ChannelClient(remoteProtocol);
  const localServer = new ChannelServer(localProtocol, "trusted-remote", 1000, true);
  localServer.registerChannel(
    PROVIDER_ACCOUNT_RELAY_CHANNEL,
    ProxyChannel.fromService(source.service),
  );
  localClient.onDidInitialize(() => localServer.ready());
  const remoteServer = new ChannelServer(remoteProtocol, "stdio");
  const proxy = ProxyChannel.toService<ProviderAccountRelayService>(
    remoteClient.getChannel(PROVIDER_ACCOUNT_RELAY_CHANNEL),
  );
  const detachProxy = remote.attach(proxy);
  t.after(async () => {
    remote.dispose();
    source.dispose();
    localClient.dispose();
    remoteClient.dispose();
    localServer.dispose();
    remoteServer.dispose();
    await local.dispose();
    toLocal.dispose();
    toRemote.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return { local, remote, source, proxy, detachProxy, saved, frames, calls };
}

test("remote WorkBuddy local usage provenance roundtrips from the original Host and does not change vendor limits", async (t) => {
  let reads = 0;
  const metrics = {
    requestCount: 2,
    successCount: 1,
    errorCount: 1,
    cancelledCount: 0,
    retryCount: 0,
    knownUsageRequests: 1,
    totalTokens: 100,
    inputTokens: 80,
    outputTokens: 20,
    reasoningTokens: 0,
    cacheReadTokens: 60,
    cacheWriteTokens: 0,
    cacheHitRate: 0.75,
    avgDurationMs: 1,
    avgTimeToFirstTokenMs: 1,
  };
  const f = await fixture(
    t,
    undefined,
    undefined,
    async () => ({ windows: [{ name: "Credits", used: 20 }] }),
    async (query) => {
      reads++;
      return {
        source: "agent-db",
        range: "24h",
        generatedAt: 86400_000,
        since: 0,
        until: 86400_000,
        timeZone: "UTC",
        retentionDays: 30,
        summary: metrics,
        daily: [],
        providers: [],
        accounts: [],
        requests: [],
        totalRequests: 2,
        offset: 0,
        limit: 1,
        models: [
          {
            ...metrics,
            providerId: "oauth:workbuddy-ai",
            authChannelId: "workbuddy-ai",
            accountConnectionId: query.connectionId!,
            modelId: query.modelId!,
          },
        ],
      };
    },
  );
  const login = await f.local.startAuthorization({ channelId: "workbuddy-ai", methodId: "login" });
  const account = await f.local.completeAuthorization(login.attemptId, "fixture");
  const quota = await f.remote.getQuota(account.connectionId!);
  assert.equal(quota.windows[0]!.usedPercent, 20);
  const observation = quota.windows.find((window) => window.provenance)!;
  assert.equal(observation.used, 200);
  assert.equal(observation.kind, "informational");
  assert.equal(observation.provenance!.source, "host-usage");
  assert.equal(observation.provenance!.knownRequests, 2);
  assert.equal(observation.remaining, undefined);
  await f.remote.getQuota(account.connectionId!);
  assert.equal(reads, 2);
});

test("remote requests refresh expired quota at the original Host without reopening the account panel", async (t) => {
  let time = Date.parse("2026-10-22T04:00:00Z"),
    reads = 0;
  t.mock.method(Date, "now", () => time);
  const f = await fixture(t, undefined, { version: 1, strategy: "reliable-first" }, async () => {
    reads++;
    return { windows: [{ name: "5 hours", used: 20 }] };
  });
  const login = await f.local.startAuthorization({ channelId: "bigmodel", methodId: "login" });
  const account = await f.local.completeAuthorization(login.attemptId, "fixture");
  await f.remote.getQuota(account.connectionId!);
  time += 60_001;
  for (const attemptId of ["first", "second"]) {
    const auth = await resolveAuth(
      f.remote,
      "bigmodel",
      "fixture-model",
      "openai-chat-completions",
      "remote-session",
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "ssh-workspace",
        remoteSessionId: "attachment",
        sessionId: "remote-session",
        turnId: attemptId,
        attemptId,
      },
    );
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
    });
    await response.text();
    assert.equal(response.status, 200);
  }
  assert.equal(f.calls.length, 2);
  assert.equal(reads, 3, "initial, expired, then the fixture's credential rotation");
  assert.equal(
    f.frames.some((frame) => Buffer.from(frame.buffer).includes(Buffer.from("secret-"))),
    false,
  );
});

test("remote quota recovery preserves unsent/retryAt and reuses the original Host without manual refresh", async (t) => {
  let time = Date.parse("2026-10-25T04:00:00Z"),
    failed = false,
    reads = 0;
  t.mock.method(Date, "now", () => time);
  const f = await fixture(t, undefined, { version: 1, strategy: "reliable-first" }, async () => {
    reads++;
    if (failed) throw new Error("fixture quota unavailable");
    return { windows: [{ id: "short", name: "Allowance", used: 20 }] };
  });
  const login = await f.local.startAuthorization({ channelId: "bigmodel", methodId: "login" });
  const account = await f.local.completeAuthorization(login.attemptId, "fixture");
  await f.remote.getQuota(account.connectionId!);
  const send = async (attemptId: string) => {
    const auth = await resolveAuth(
      f.remote,
      "bigmodel",
      "fixture-model",
      "openai-chat-completions",
      "remote-session",
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "ssh-workspace",
        remoteSessionId: "attachment",
        sessionId: "remote-session",
        turnId: attemptId,
        attemptId,
      },
    );
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
    });
    return { response, body: await response.text() };
  };
  time += 60_001;
  failed = true;
  assert.equal((await send("probe")).response.status, 200);
  const waiting = await send("wait");
  assert.equal(waiting.response.status, 503);
  const error = JSON.parse(waiting.body).error;
  assert.equal(error.routing.code, "route-cooling");
  assert.equal(error.routing.dispatch, "unsent");
  assert.equal(error.retryable, true);
  assert.equal(waiting.response.headers.get("retry-after"), "2");
  assert.equal(f.calls.length, 1);
  time = error.routing.retryAt;
  failed = false;
  assert.equal((await send("recovered")).response.status, 200);
  assert.equal(f.calls.length, 2);
  assert.equal(reads, 4, "initial, failed refresh, fixture token rotation, automatic recovery");
  assert.equal(
    f.frames.some((frame) => Buffer.from(frame.buffer).includes(Buffer.from("secret-"))),
    false,
  );
});

test("remote quota projection preserves per-window quality and does not soften a complete exhausted scope", async (t) => {
  let used = 100;
  const f = await fixture(t, undefined, { version: 1, strategy: "reliable-first" }, async () => ({
    partial: true,
    windows: [
      {
        id: "current",
        name: "Current model",
        used,
        quality: "fresh",
        models: ["fixture-model"],
        expiringAt: "2026-11-01T00:00:00Z",
        expiringAmount: 12,
      },
      { id: "other", name: "Other model", limit: 100, quality: "partial", models: ["other-model"] },
    ],
  }));
  const login = await f.local.startAuthorization({ channelId: "bigmodel", methodId: "login" });
  const account = await f.local.completeAuthorization(login.attemptId, "fixture");
  const quota = await f.remote.getQuota(account.connectionId!);
  assert.equal(quota.partial, true);
  assert.equal(quota.windows[0]!.quality, "fresh");
  assert.equal(quota.windows[0]!.expiringAt, "2026-11-01T00:00:00.000Z");
  assert.equal(quota.windows[0]!.expiringAmount, 12);
  assert.equal(quota.windows[1]!.quality, "partial");
  assert.deepEqual(quota.windows[0]!.includedModelIds, ["fixture-model"]);
  const send = async (attemptId: string) => {
    const auth = await resolveAuth(
      f.remote,
      "bigmodel",
      "fixture-model",
      "openai-chat-completions",
      "remote-session",
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "fixture-remote-workspace",
        remoteSessionId: "attachment",
        sessionId: "remote-session",
        turnId: attemptId,
        attemptId,
      },
    );
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
    });
    await response.text();
    return response;
  };
  const denied = await send("exhausted");
  assert.equal(denied.status, 409);
  assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
  assert.equal(f.calls.length, 0);
  used = 20;
  await f.remote.getQuota(account.connectionId!, true);
  assert.equal((await send("recovered")).status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.frames.some((frame) => Buffer.from(frame.buffer).includes(Buffer.from("secret-"))),
    false,
  );
});

test("enhanced relay negotiates capabilities, returns the actual strategy and sends usage to the original attempt", async (t) => {
  const policy = { version: 1, strategy: "headroom-balance" } as const;
  const workspaceKey = "ssh-测试🧪";
  const f = await fixture(
    t,
    async (_request, context) => {
      assert.equal(
        context.requestSessionKey,
        JSON.stringify([workspaceKey, "attachment", "remote-session"]),
      );
      return new Response("fixture-response");
    },
    policy,
  );
  const login = await f.local.startAuthorization({ channelId: "bigmodel", methodId: "login" });
  await f.local.completeAuthorization(login.attemptId, "fixture");
  const auth = await resolveAuth(
    f.remote,
    "bigmodel",
    "fixture-model",
    "openai-chat-completions",
    JSON.stringify([workspaceKey, "remote-session"]),
    {
      capability: "single-attempt-routing-v1",
      workspaceKey,
      remoteSessionId: "attachment",
      sessionId: "remote-session",
      attemptId: "physical-1",
      turnId: "turn",
    },
  );
  const response = await fetch(auth.baseURL + "/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true }),
  });
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(response.headers.get("x-zcode-routing-strategy"), "share-rotation");
  let replacementFeedback = 0;
  const detachReplacement = f.remote.attach({
    ...f.source.service,
    observeRoutingUsage: async () => {
      replacementFeedback++;
      throw new Error("wrong attempt owner");
    },
  });
  t.after(detachReplacement);
  const feedback = await fetch(auth.baseURL + "/routing/usage", {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ workUnits: 7 }),
  });
  assert.equal(feedback.status, 204);
  assert.equal(
    replacementFeedback,
    0,
    "usage stays with the original request relay after reattach",
  );
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.frames.some((frame) => Buffer.from(frame.buffer).includes(Buffer.from("secret-"))),
    false,
  );
  const old = new RemoteProviderAccounts({ readRouting: async () => policy });
  t.after(() => old.dispose());
  old.attach({ ...f.source.service, getRoutingCapabilities: undefined });
  await assert.rejects(
    resolveAuth(old, "bigmodel", "fixture-model"),
    /routing-capability-required/,
  );
});

test("remote legacy Antigravity CLI requests use the canonical account and relay identity", async (t) => {
  const f = await fixture(t);
  const attempt = await f.remote.startAuthorization({
    channelId: "antigravity-cli",
    methodId: "login",
  });
  await f.remote.completeAuthorization(attempt.attemptId, "fixture");
  const auth = await resolveAuth(f.remote, "agy-cli", "fixture-model");
  const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "antigravity-cli");
  const response = await fetch(`${auth.baseURL}${paths[index % 3]}`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"channel":"antigravity-cli"/u);
  assert.deepEqual(f.calls, ["antigravity-cli"]);
  const view = await f.remote.getView();
  assert.equal(view.accounts.length, 1);
  assert.equal(view.accounts[0]?.channelId, "antigravity-cli");
  assert.equal(f.remote.channelName("agy-cli"), "Antigravity CLI");
});

test("remote public channel commands normalize legacy CLI IDs before owner delegation", async (t) => {
  const f = await fixture(t);
  f.detachProxy();
  const inputs: string[] = [];
  f.remote.attach({
    ...f.source.service,
    startAuthorization: (input) => {
      inputs.push(input.channelId);
      return f.source.service.startAuthorization(input);
    },
    checkinAll: (channel) => {
      inputs.push(channel ?? "all");
      return f.source.service.checkinAll(channel);
    },
  });
  const attempt = await f.remote.startAuthorization({ channelId: "agy-cli", methodId: "login" });
  assert.equal(attempt.channelId, "antigravity-cli");
  await f.remote.completeAuthorization(attempt.attemptId, "fixture");
  await f.remote.checkinAll("agy-cli");
  await f.remote.checkinAll();
  assert.deepEqual(inputs, ["antigravity-cli", "antigravity-cli", "all"]);
});

test("new remote CLI identity interoperates with a Host that advertises only the legacy wire channel", async (t) => {
  const f = await fixture(t);
  f.detachProxy();
  const inputs: string[] = [];
  const legacyView = (view: Awaited<ReturnType<typeof f.local.getView>>) => ({
    ...view,
    channels: view.channels.map((channel) =>
      channel.id === "antigravity-cli"
        ? { ...channel, id: "agy-cli", name: "Antigravity (local agy CLI)" }
        : channel,
    ),
    accounts: view.accounts.map((account) =>
      account.channelId === "antigravity-cli" ? { ...account, channelId: "agy-cli" } : account,
    ),
  });
  f.remote.attach({
    ...f.source.service,
    getView: async () => legacyView(await f.local.getView()),
    onDidChange: (listener) => f.source.service.onDidChange((view) => listener(legacyView(view))),
    startAuthorization: async (input) => {
      inputs.push(input.channelId);
      assert.equal(input.channelId, "agy-cli");
      const result = await f.source.service.startAuthorization({
        ...input,
        channelId: "antigravity-cli",
      });
      return { ...result, channelId: "agy-cli" };
    },
    checkinAll: (channel) => {
      inputs.push(channel ?? "all");
      assert.equal(channel, "agy-cli");
      return f.source.service.checkinAll("antigravity-cli").then(legacyView);
    },
    open: (input) => {
      inputs.push(input.channelId);
      assert.equal(input.channelId, "agy-cli");
      return f.source.service.open({ ...input, channelId: "antigravity-cli" });
    },
  });
  const attempt = await f.remote.startAuthorization({
    channelId: "antigravity-cli",
    methodId: "login",
  });
  assert.equal(attempt.channelId, "antigravity-cli");
  await f.remote.completeAuthorization(attempt.attemptId, "fixture");
  const view = await f.remote.checkinAll("antigravity-cli");
  assert.equal(view.accounts[0]?.channelId, "antigravity-cli");
  assert.equal(
    view.channels.some((channel) => channel.id === "agy-cli"),
    false,
  );
  assert.equal(
    view.channels.find((channel) => channel.id === "antigravity-cli")?.name,
    "Antigravity CLI",
  );
  const auth = await resolveAuth(f.remote, "antigravity-cli", "fixture-model");
  const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "antigravity-cli");
  const response = await fetch(`${auth.baseURL}${paths[index % 3]}`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model", stream: true }),
  });
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(inputs, ["agy-cli", "agy-cli", "agy-cli"]);
});

test(
  "cancellation while resolving a relay wire channel never dispatches the model request",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    const attempt = await f.local.startAuthorization({
      channelId: "antigravity-cli",
      methodId: "login",
    });
    await f.local.completeAuthorization(attempt.attemptId, "fixture");
    f.detachProxy();
    let holdView = false;
    let opens = 0;
    const entered = deferred<void>();
    const release = deferred<void>();
    const viewResolved = deferred<void>();
    const cancelled = deferred<void>();
    f.remote.attach({
      ...f.source.service,
      getView: async () => {
        if (holdView) {
          entered.resolve();
          await release.promise;
        }
        const view = await f.local.getView();
        if (holdView) viewResolved.resolve();
        return view;
      },
      cancel: async (id) => {
        cancelled.resolve();
        await f.source.service.cancel(id);
      },
      open: (input) => {
        opens++;
        return f.source.service.open(input);
      },
    });
    const auth = await resolveAuth(f.remote, "antigravity-cli", "fixture-model");
    holdView = true;
    const controller = new AbortController();
    const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "antigravity-cli");
    const response = fetch(`${auth.baseURL}${paths[index % 3]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
      signal: controller.signal,
    });
    const rejected = assert.rejects(response, /abort/i);
    await entered.promise;
    controller.abort();
    await cancelled.promise;
    release.resolve();
    await rejected;
    await viewResolved.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(opens, 0);
    assert.equal(f.calls.length, 0);
  },
);

test("remote check-in and automatic settings call the original account owner and project no credentials", async (t) => {
  const f = await fixture(t);
  const attempt = await f.local.startAuthorization({ channelId: "workbuddy", methodId: "login" });
  const result = await f.local.completeAuthorization(attempt.attemptId, "fixture");
  const id = result.connectionId!;
  await f.remote.setAutomaticCheckin(id, true);
  const view = await f.remote.checkinAll("workbuddy");
  assert.equal(view.accounts[0]?.checkin?.result?.credit, 10);
  assert.deepEqual(view.accounts[0]?.checkin?.result?.effects, { quotaChanged: true });
  assert.equal((await f.local.getView()).accounts[0]?.checkin?.automatic, true);
  assert.doesNotMatch(JSON.stringify(view), /secret-|access|baseURL/);
  await f.remote.checkinAccount(id);
});

test("remote Registry selects API plus every OAuth channel and executes all three protocols over bidirectional RPC", async (t) => {
  const f = await fixture(t);
  for (const channel of PROVIDER_AUTH_CHANNELS) {
    const attempt = await f.local.startAuthorization({ channelId: channel.id, methodId: "login" });
    await f.local.completeAuthorization(attempt.attemptId, "fixture");
  }
  const empty = createAccountProviderConfigSnapshot("builtin", ProviderConfigMap.empty());
  const source = createProviderAccountsSource(
    { read: async () => empty, refresh: async () => empty, onDidChange: () => () => {} },
    f.remote,
  );
  const apiModelConfig = (await source.read()).modelRules!.rules()[0]!.config;
  const apiProviders = ProviderConfigMap.empty().setRule({
    providerId: "openai",
    providerName: "OpenAI",
    enabled: true,
    config: parseProviderConfig({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "fixture-api-key" },
      api: { type: "openai-responses", baseUrl: "https://api.invalid/v1" },
      builtinModelIds: ["api-model"],
    }),
  });
  const registry = new ProviderRegistryService({
    configSource: {
      read: async () => ({
        revision: "config",
        lcodeBuiltinRevision: "builtin",
        personalRevision: "personal",
        lcodeBuiltinProviders: apiProviders,
        lcodeBuiltinProviderTemplates: ProviderTemplateMap.empty(),
        personalProviders: ProviderConfigMap.empty(),
        lcodeBuiltinModelRules: new ModelConfigRules([
          {
            type: "provider-model",
            providerId: "openai",
            modelId: "api-model",
            config: apiModelConfig,
          },
        ]),
        personalModels: ModelConfigRules.empty(),
      }),
      onDidChange: () => () => {},
    },
    accountSource: source,
  });
  t.after(() => registry.dispose());
  await registry.start();
  assert.equal(registry.listProviders().length, PROVIDER_AUTH_CHANNELS.length + 1);
  assert.equal(
    registry.validateSelection({
      providerId: "openai",
      modelId: "api-model",
      options: { reasoningLevel: "default", speed: "default" },
    }).ok,
    true,
  );
  for (const [index, channel] of PROVIDER_AUTH_CHANNELS.entries()) {
    const legacy = {
      providerId: `oauth:${channel.id}`,
      modelId: "fixture-model",
      options: { reasoningLevel: "default" },
    };
    const effective = resolveModelSelectionSpeed(registry.getView(), legacy);
    assert.deepEqual(effective.options, { ...legacy.options, speed: "default" }, channel.id);
    assert.equal(registry.validateSelection(effective).ok, true, channel.id);
    assert.equal(
      registry.validateSelection({ ...effective, options: { ...effective.options, speed: "fast" } })
        .ok,
      true,
      channel.id,
    );
    const auth = await resolveAuth(
      f.remote,
      channel.id,
      "fixture-model",
      undefined,
      '["ssh-workspace","remote-session"]',
    );
    const response = await fetch(`${auth.baseURL}${paths[index % 3]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
    });
    assert.equal(response.status, 200, channel.id);
    assert.match(await response.text(), new RegExp(`"channel":"${channel.id}"`));
  }
  assert.equal(f.calls.length, PROVIDER_AUTH_CHANNELS.length);
  assert.equal(
    f.frames.some((frame) => Buffer.from(frame.buffer).includes(Buffer.from("secret-"))),
    false,
  );
  assert.equal((await f.remote.getView()).accounts.length, PROVIDER_AUTH_CHANNELS.length);
});

test("remote account changes use the original local owner and removed accounts reject previously issued tickets", async (t) => {
  const f = await fixture(t);
  const changes: number[] = [];
  const off = f.remote.onDidChange((view) => changes.push(view.accounts.length));
  t.after(() => off.dispose());
  const attempt = await f.remote.startAuthorization({ channelId: "codex", methodId: "login" });
  const complete = await f.remote.completeAuthorization(attempt.attemptId, "fixture");
  assert.equal((await f.local.getView()).accounts.length, 1);
  const auth = await resolveAuth(f.remote, "codex", "fixture-model");
  await f.remote.removeAccount(complete.connectionId!);
  assert.equal((await f.local.getView()).accounts.length, 0);
  await assert.rejects(resolveAuth(f.remote, "codex", "fixture-model"));
  const response = await fetch(`${auth.baseURL}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model" }),
  });
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("x-zcode-routing-reason"), "dispatch-uncertain");
  assert.equal(response.headers.get("x-lcode-oauth-ticket-expired"), null);
  assert.equal(f.calls.length, 0);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(changes.includes(1));
  assert.ok(changes.includes(0));
});

test("private relay rejects arbitrary URLs, auth headers, malformed payloads and unknown request IDs", async (t) => {
  const f = await fixture(t);
  const request: ProviderAccountRelayOpen = {
    requestId: randomUUID(),
    routingInvocation: routingContext(),
    channelId: "codex",
    modelId: "fixture-model",
    protocol: "anthropic-messages",
    body: Buffer.from('{"model":"fixture-model"}').toString("base64"),
    headers: {},
  };
  await assert.rejects(
    f.proxy.open({ ...request, url: "https://arbitrary.invalid" } as typeof request),
  );
  await assert.rejects(
    f.proxy.open({
      ...request,
      headers: { authorization: "untrusted" },
    } as unknown as ProviderAccountRelayOpen),
  );
  await assert.rejects(f.proxy.open({ ...request, body: "%%%" }));
  await assert.rejects(f.proxy.read(randomUUID()));
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function loginCodex(local: ProviderAccounts) {
  const attempt = await local.startAuthorization({ channelId: "codex", methodId: "login" });
  await local.completeAuthorization(attempt.attemptId, "fixture");
}
function request(lane = "fixture"): ProviderAccountRelayOpen {
  return {
    requestId: randomUUID(),
    routingInvocation: routingContext(),
    channelId: "codex",
    modelId: "fixture-model",
    protocol: "anthropic-messages",
    sessionId: '["ssh-workspace","remote-session"]',
    headers: {},
    body: Buffer.from(JSON.stringify({ model: "fixture-model", lane })).toString("base64"),
  };
}

test(
  "cancelling before response headers aborts the original driver and rejects late completion",
  { timeout: 10000 },
  async (t) => {
    const started = deferred<AbortSignal>();
    const aborted = deferred<void>();
    const f = await fixture(t, async (_request, context) => {
      started.resolve(context.signal!);
      await new Promise<void>((resolve) =>
        context.signal!.addEventListener(
          "abort",
          () => {
            aborted.resolve();
            resolve();
          },
          { once: true },
        ),
      );
      return new Response("late response");
    });
    await loginCodex(f.local);
    const input = request();
    const opening = f.proxy.open(input);
    const rejection = assert.rejects(opening, /OAuth relay model request failed/);
    await started.promise;
    await f.proxy.cancel(input.requestId);
    await rejection;
    await aborted.promise;
    await assert.rejects(f.proxy.read(input.requestId));
  },
);

test("relay response chunks preserve large binary contents and duplicate IDs are rejected", async (t) => {
  const bytes = Buffer.alloc(200000, 129);
  const f = await fixture(t, async () => new Response(bytes));
  await loginCodex(f.local);
  const input = request();
  assert.equal((await f.proxy.open(input)).status, 200);
  await assert.rejects(f.proxy.open(input), /unavailable/);
  const received: Buffer[] = [];
  while (true) {
    const chunk = await f.proxy.read(input.requestId);
    if (chunk.done) break;
    const part = Buffer.from(chunk.data, "base64");
    assert.ok(part.length <= 65536);
    received.push(part);
  }
  assert.deepEqual(Buffer.concat(received), bytes);
  await assert.rejects(f.proxy.read(input.requestId));
});

test(
  "closing one connection cancels its stream while the shared local account remains usable",
  { timeout: 10000 },
  async (t) => {
    const aborted = deferred<void>();
    const f = await fixture(t, async (request, context) => {
      const { lane } = (await request.json()) as { lane: string };
      if (lane === "second") return new Response("second succeeds");
      context.signal!.addEventListener("abort", () => aborted.resolve(), { once: true });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first chunk"));
          },
        }),
      );
    });
    await loginCodex(f.local);
    const secondSource = createProviderAccountRelaySource(f.local);
    t.after(() => secondSource.dispose());
    const first = request("first");
    await f.proxy.open(first);
    const firstChunk = await f.proxy.read(first.requestId);
    assert.equal(firstChunk.done, false);
    f.source.dispose();
    await aborted.promise;
    await assert.rejects(f.proxy.read(first.requestId));
    const second = request("second");
    assert.equal((await secondSource.service.open(second)).status, 200);
    let text = "";
    while (true) {
      const chunk = await secondSource.service.read(second.requestId);
      if (chunk.done) break;
      text += Buffer.from(chunk.data, "base64").toString("utf8");
    }
    assert.equal(text, "second succeeds");
    assert.equal((await f.local.getView()).accounts.length, 1);
    const account = JSON.parse(f.saved.get("model-provider-oauth-accounts-v1")!).accounts[0];
    assert.equal(
      account.grant.revision,
      2,
      "both requests refreshed the one local credential owner",
    );
  },
);

test("an unattached or closed remote adapter cannot keep waiting or mint a ticket", async () => {
  const remote = new RemoteProviderAccounts();
  const waiting = assert.rejects(remote.getView(), /closed/);
  remote.dispose();
  await waiting;
  await assert.rejects(resolveAuth(remote, "codex", "fixture-model"), /closed/);
});

test("manually configured OAuth model IDs reuse the original fixed endpoint and disabled accounts remain unavailable", async (t) => {
  const f = await fixture(t);
  await loginCodex(f.local);
  const auth = await resolveAuth(
    f.remote,
    "codex",
    "manually-added",
    undefined,
    '["ssh-workspace","remote-session"]',
  );
  const response = await fetch(`${auth.baseURL}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "manually-added" }),
  });
  assert.equal(response.status, 200);
  await response.text();
  const account = (await f.local.getView()).accounts[0]!;
  await f.local.setAccountEnabled(account.connectionId, false);
  await assert.rejects(resolveAuth(f.remote, "codex", "fixture-model"));
  await assert.rejects(resolveAuth(f.remote, "codex", "manually-added"));
});

test("empty successes and upstream rate-limit responses retain status, headers and body through the relay", async (t) => {
  let calls = 0;
  const f = await fixture(t, async () =>
    ++calls === 1
      ? new Response(null, { status: 204 })
      : new Response('{"error":"fixture rate limit"}', {
          status: 429,
          headers: { "retry-after": "12", "content-type": "application/json" },
        }),
  );
  await loginCodex(f.local);
  for (const status of [204, 429]) {
    const auth = await resolveAuth(
      f.remote,
      "codex",
      "fixture-model",
      undefined,
      '["ssh-workspace","remote-session"]',
    );
    const response = await fetch(`${auth.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model" }),
    });
    assert.equal(response.status, status);
    if (status === 204) assert.equal(await response.text(), "");
    else {
      assert.equal(response.headers.get("retry-after"), "12");
      assert.deepEqual(await response.json(), { error: "fixture rate limit" });
    }
  }
});

test("Codex 402 retains safe recovery facts across remote relay and local HTTP transport", async (t) => {
  const reset = Date.now() + 3600000;
  const body = JSON.stringify({ error: { resets_at: reset / 1000 } });
  const f = await fixture(t, async () => new Response(body, { status: 402 }));
  await loginCodex(f.local);
  const auth = await resolveAuth(
    f.remote,
    "codex",
    "fixture-model",
    undefined,
    '["ssh-workspace","remote-session"]',
  );
  const response = await fetch(`${auth.baseURL}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model" }),
  });
  assert.equal(response.status, 402);
  assert.equal(response.headers.get("x-lcode-credit-exhausted"), "codex");
  assert.equal(response.headers.get("x-lcode-rate-limit-scope"), "key");
  assert.equal(response.headers.get("x-lcode-quota-reset-at"), String(reset));
  assert.equal(await response.text(), body);
});

test("invalid auxiliary recovery headers cannot break a successful remote model response", async (t) => {
  const f = await fixture(
    t,
    async () =>
      new Response("ok", {
        headers: {
          "x-lcode-rate-limit-scope": "unknown",
          "x-lcode-quota-reset-at": "invalid",
          "x-lcode-credit-exhausted": "codex",
        },
      }),
  );
  await loginCodex(f.local);
  const auth = await resolveAuth(f.remote, "codex", "fixture-model");
  const response = await fetch(`${auth.baseURL}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture-model" }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
  assert.equal(response.headers.has("x-lcode-credit-exhausted"), false);
  assert.equal(response.headers.has("x-lcode-rate-limit-scope"), false);
  assert.equal(response.headers.has("x-lcode-quota-reset-at"), false);
});

function routingContext() {
  return {
    capability: "single-attempt-routing-v1" as const,
    workspaceKey: "fixture-workspace",
    sessionId: "fixture-session",
    attemptId: routingUuid(),
    turnId: routingUuid(),
    tokens: { total: 8192, quality: "bound" as const },
  };
}
function resolveAuth(
  service: Pick<ProviderAccounts, "resolveRequestAuth">,
  ...args: Parameters<ProviderAccounts["resolveRequestAuth"]>
) {
  return service.resolveRequestAuth(
    args[0],
    args[1],
    args[2],
    args[3] ?? "fixture-session",
    args[4] ?? routingContext(),
  );
}

test("remote OAuth attachments can reconnect without replacing the account transport", async (t) => {
  const f = await fixture(t);
  f.detachProxy();
  const first = f.remote.attach(f.source.service);
  const original = await f.remote.getView();
  const replacement = { ...f.source.service };
  const second = f.remote.attach(replacement);
  first();
  assert.deepEqual(await f.remote.getView(), original, "old detach cannot remove the replacement");
  second();
  let ready = false;
  const waiting = f.remote.getView().then((view) => {
    ready = true;
    return view;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(ready, false, "offline future calls wait for the relay attachment");
  f.remote.attach(f.source.service);
  assert.deepEqual(await waiting, original);
});

test("closing the newest OAuth attachment falls back to the other live window", async (t) => {
  const f = await fixture(t);
  const newest = f.remote.attach(f.source.service);
  newest();
  assert.deepEqual(await f.remote.getView(), await f.proxy.getView());
});

test(
  "a model request waiting offline resumes on the new attachment without replaying it",
  { timeout: 10_000 },
  async (t) => {
    let requests = 0;
    const f = await fixture(t, async () => {
      requests++;
      return new Response("reattached");
    });
    await loginCodex(f.local);
    const auth = await resolveAuth(f.remote, "codex", "fixture-model");
    f.detachProxy();
    const pending = fetch(`${auth.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model" }),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    assert.equal(requests, 0);
    f.remote.attach(f.source.service);
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "reattached");
    assert.equal(requests, 1);
  },
);

test(
  "a model request waiting for reconnection can still be cancelled",
  { timeout: 10_000 },
  async (t) => {
    let requests = 0;
    const f = await fixture(t, async () => {
      requests++;
      return new Response("must not run");
    });
    await loginCodex(f.local);
    const auth = await resolveAuth(f.remote, "codex", "fixture-model");
    f.detachProxy();
    const controller = new AbortController();
    const pending = fetch(`${auth.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model" }),
      signal: controller.signal,
    });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    controller.abort();
    await rejected;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    f.remote.attach(f.source.service);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    assert.equal(requests, 0, "cancelled wait cannot issue a model POST after reconnect");
  },
);

test("reattachment publishes account changes that happened while offline", async (t) => {
  const f = await fixture(t);
  const original = await f.remote.getView();
  f.detachProxy();
  const expected = { ...original, revision: original.revision + 1 };
  const changes: number[] = [];
  const subscription = f.remote.onDidChange((view) => changes.push(view.revision));
  t.after(() => subscription.dispose());
  f.remote.attach({ ...f.source.service, getView: async () => expected });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(
    changes.includes(expected.revision),
    "the existing Registry must refresh after reconnect",
  );
});

test("a slow account read from a replaced attachment cannot overwrite the new directory", async (t) => {
  const f = await fixture(t);
  const original = await f.remote.getView();
  const oldRead = Promise.withResolvers<typeof original>();
  f.detachProxy();
  f.remote.attach({ ...f.source.service, getView: () => oldRead.promise });
  const pending = f.remote.getView();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const expected = { ...original, revision: original.revision + 1 };
  f.remote.attach({ ...f.source.service, getView: async () => expected });
  oldRead.resolve(original);
  assert.deepEqual(await pending, expected);
});

test("a repeated old detach cannot remove a newer attachment of the same relay", async (t) => {
  const f = await fixture(t);
  f.detachProxy();
  const first = f.remote.attach(f.source.service);
  first();
  f.remote.attach(f.source.service);
  first();
  const result = await Promise.race([
    f.remote.getView().then(() => "ready"),
    new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 50)),
  ]);
  assert.equal(result, "ready");
});

test("a delayed reconnect snapshot cannot roll back a newer account change event", async (t) => {
  const f = await fixture(t);
  const original = await f.remote.getView();
  f.detachProxy();
  const snapshot = Promise.withResolvers<typeof original>();
  const changes = new Emitter<typeof original>();
  t.after(() => changes.dispose());
  const revisions: number[] = [];
  const subscription = f.remote.onDidChange((view) => revisions.push(view.revision));
  t.after(() => subscription.dispose());
  f.remote.attach({
    ...f.source.service,
    onDidChange: changes.event,
    getView: () => snapshot.promise,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const latest = { ...original, revision: original.revision + 2 };
  changes.fire(latest);
  snapshot.resolve(original);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(revisions, [latest.revision]);
});

test("remote clock skew ahead or behind desktop does not trigger attempt-expired and preserves usage feedback", async (t) => {
  let remoteOffsetMs = 60_000;
  const f = await fixture(
    t,
    undefined,
    { version: 1, strategy: "headroom-balance" },
    undefined,
    undefined,
    undefined,
    { now: () => Date.now() + remoteOffsetMs, monotonicNow: () => performance.now() },
  );
  const login = await f.local.startAuthorization({ channelId: "workbuddy-ai", methodId: "login" });
  await f.local.completeAuthorization(login.attemptId, "fixture");
  const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "workbuddy-ai");
  const path = paths[index % 3]!;
  for (const offset of [60_000, -10 * 60_000]) {
    remoteOffsetMs = offset;
    const auth = await resolveAuth(
      f.remote,
      "workbuddy-ai",
      "fixture-model",
      undefined,
      '["ssh-workspace","remote-session"]',
      { ...routingContext(), createdAt: Date.now() + remoteOffsetMs },
    );
    const response = await fetch(`${auth.baseURL}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", stream: true }),
    });
    assert.equal(response.status, 200, `remote offset ${offset}ms should succeed`);
    assert.ok(response.headers.get("x-zcode-routing-strategy"));
    await response.text();
    const feedback = await fetch(`${auth.baseURL}/routing/usage`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ outcome: "success", workUnits: 5 }),
    });
    assert.equal(feedback.status, 204, `usage feedback should succeed for offset ${offset}ms`);
  }
  assert.deepEqual(f.calls, ["workbuddy-ai", "workbuddy-ai"]);
});

test("desktop relay source strips skewed createdAt from legacy remote servers and keeps retries idempotent", async (t) => {
  const releaseFirst = deferred<void>();
  let opens = 0;
  const f = await fixture(
    t,
    async () => {
      const current = ++opens;
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: {"open":${current}}\n\n`));
            if (current === 1) await releaseFirst.promise;
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    { version: 1, strategy: "reliable-first" },
  );
  const login = await f.local.startAuthorization({ channelId: "workbuddy-ai", methodId: "login" });
  await f.local.completeAuthorization(login.attemptId, "fixture");
  const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "workbuddy-ai");
  const protocol = protocols[index % 3]!;
  const sharedAttempt = routingContext();
  const buildOpen = (invocation: ReturnType<typeof routingContext> & { createdAt: number }) =>
    ({
      requestId: randomUUID(),
      routingInvocation: invocation,
      channelId: "workbuddy-ai",
      modelId: "fixture-model",
      protocol,
      sessionId: '["ssh-workspace","remote-session"]',
      headers: {},
      body: Buffer.from(JSON.stringify({ model: "fixture-model", stream: true })).toString(
        "base64",
      ),
    }) satisfies ProviderAccountRelayOpen;
  const drain = async (requestId: string) => {
    let text = "";
    while (true) {
      const chunk = await f.proxy.read(requestId);
      if (chunk.done) return text;
      text += Buffer.from(chunk.data, "base64").toString("utf8");
    }
  };

  // 1. 旧远端携带超前 +60s 的 createdAt：桌面跨机边界剥离后正常成功。
  const firstReq = buildOpen({ ...sharedAttempt, createdAt: Date.now() + 60_000 });
  const firstHead = await f.proxy.open(firstReq);
  assert.equal(firstHead.status, 200);

  // 2. 同一 attemptId 携带不同墙钟重复送入：因 createdAt 被剥离而非覆写，fingerprint 一致，
  //    命中原 attempt 并触发 attempt-already-dispatched（而非 attempt-conflict 或 attempt-expired）。
  const duplicateReq = buildOpen({ ...sharedAttempt, createdAt: Date.now() - 10 * 60_000 });
  const duplicateHead = await f.proxy.open(duplicateReq);
  assert.equal(duplicateHead.status, 409);
  assert.equal(duplicateHead.headers["x-zcode-routing-reason"], "attempt-already-dispatched");
  const duplicateBody = JSON.parse(await drain(duplicateReq.requestId)) as {
    error: { code: string };
  };
  assert.equal(duplicateBody.error.code, "attempt-already-dispatched");

  releaseFirst.resolve();
  await drain(firstReq.requestId);
  await f.proxy.observeRoutingUsage!(firstReq.requestId, { outcome: "success", workUnits: 3 });

  // 3. 新 attempt 携带落后 -10min 的 createdAt：同样在桌面跨机边界剥离后正常成功。
  const secondReq = buildOpen({ ...routingContext(), createdAt: Date.now() - 10 * 60_000 });
  const secondHead = await f.proxy.open(secondReq);
  assert.equal(secondHead.status, 200);
  await drain(secondReq.requestId);
  assert.equal(f.calls.length, 2);
});

test(
  "remote OAuth tolerates wall clock jumps and expires a ticket waiting for reconnect",
  { timeout: 10_000 },
  async (t) => {
    let wall = Date.now() + 120_000;
    let elapsed = 0;
    const f = await fixture(
      t,
      undefined,
      { version: 1, strategy: "reliable-first" },
      undefined,
      undefined,
      undefined,
      { now: () => wall, monotonicNow: () => elapsed },
    );
    const login = await f.local.startAuthorization({
      channelId: "workbuddy-ai",
      methodId: "login",
    });
    await f.local.completeAuthorization(login.attemptId, "fixture");
    const index = PROVIDER_AUTH_CHANNELS.findIndex((channel) => channel.id === "workbuddy-ai");
    const path = paths[index % 3]!;
    const authorize = () =>
      resolveAuth(
        f.remote,
        "workbuddy-ai",
        "fixture-model",
        undefined,
        '["ssh-workspace","remote-session"]',
        { ...routingContext(), createdAt: wall },
      );
    const send = (auth: Awaited<ReturnType<typeof authorize>>) =>
      fetch(`${auth.baseURL}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "fixture-model", stream: true }),
      });

    for (const jump of [-10_000, 310_000]) {
      const auth = await authorize();
      wall += jump;
      elapsed += 10_000;
      const response = await send(auth);
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(f.calls.length, 2);
    const offlineAuth = await authorize();
    f.detachProxy();
    const pending = send(offlineAuth);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    assert.equal(f.calls.length, 2);
    elapsed += 300_000;
    f.remote.attach(f.source.service);
    const response = await pending;
    assert.equal(response.status, 409);
    assert.equal(response.headers.get("x-zcode-routing-reason"), "attempt-expired");
    assert.equal(response.headers.get("x-lcode-oauth-ticket-expired"), "1");
    const payload = (await response.json()) as { error: { type: string; routing: object } };
    assert.equal(payload.error.type, "routing_error");
    assert.deepEqual(payload.error.routing, {
      code: "attempt-expired",
      phase: "admission",
      dispatch: "unsent",
    });
    assert.equal(f.calls.length, 2);
  },
);

test("a lost OAuth relay open acknowledgement is terminal and cannot become an expiry proof", async (t) => {
  const f = await fixture(t);
  await loginCodex(f.local);
  let attempts = 0;
  const close = f.remote.attach({
    ...f.source.service,
    async open() {
      attempts++;
      throw new Error("fixture lost acknowledgement");
    },
  });
  t.after(close);
  const ticket = await resolveAuth(f.remote, "codex", "fixture-model");
  const send = () =>
    fetch(`${ticket.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${ticket.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model" }),
    });
  const response = await send();
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("x-lcode-oauth-ticket-expired"), null);
  const body = (await response.json()) as { error: { routing: object } };
  assert.deepEqual(body.error.routing, {
    code: "dispatch-uncertain",
    phase: "dispatch",
    dispatch: "uncertain",
  });
  assert.equal((await send()).status, 403);
  assert.equal(attempts, 1);
});

test("relay forwards Desktop Host expiry proof only to a peer that requests the extension", async (t) => {
  const f = await fixture(t);
  await loginCodex(f.local);
  const listening = Promise.withResolvers<void>();
  const original = f.local.resolveRequestAuth.bind(f.local);
  const { createServer } = await import("node:http");
  const http = createServer((_, res) => {
    res.writeHead(409, {
      "content-type": "application/json",
      "x-zcode-routing-reason": "attempt-expired",
      "x-lcode-oauth-ticket-expired": "1",
    });
    res.end(
      JSON.stringify({
        error: {
          code: "attempt-expired",
          routing: {
            code: "attempt-expired",
            phase: "admission",
            dispatch: "unsent",
          },
        },
      }),
    );
  });
  http.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  t.after(() => http.close());
  const address = http.address();
  assert.ok(address && typeof address === "object");
  const proofURL = `http://127.0.0.1:${address.port}`;
  t.mock.method(f.local, "resolveRequestAuth", async (...args: Parameters<typeof original>) => ({
    ...(await original(...args)),
    baseURL: proofURL,
  }));

  for (const proof of [false, true]) {
    const input = request();
    const head = await f.proxy.open({
      ...input,
      ...(proof ? { oauthTicketExpiryProof: true } : {}),
    });
    assert.equal(head.status, 409);
    assert.equal(head.headers["x-zcode-routing-reason"], "attempt-expired");
    assert.equal(head.headers["x-lcode-oauth-ticket-expired"], proof ? "1" : undefined);
    while (!(await f.proxy.read(input.requestId)).done) {
      /* drain response */
    }
  }
  const send = async () => {
    const relayed = await resolveAuth(f.remote, "codex", "fixture-model");
    const response = await fetch(`${relayed.baseURL}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${relayed.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture-model" }),
    });
    assert.equal(response.status, 409);
    const proof = response.headers.get("x-lcode-oauth-ticket-expired");
    await response.json();
    return proof;
  };
  assert.equal(await send(), "1");

  const closeLegacy = f.remote.attach({
    ...f.source.service,
    getRoutingCapabilities: async () => ["single-attempt-routing-v1"],
    open(input) {
      assert.equal(input.oauthTicketExpiryProof, undefined);
      return f.source.service.open(input);
    },
  });
  t.after(closeLegacy);
  assert.equal(await send(), null);
  assert.equal(f.calls.length, 0);
});

test("offline ticket wait stops at its remaining deadline even when no relay attaches", async () => {
  const started = performance.now();
  const remainingMs = () => 5 - (performance.now() - started);
  const wait = waitForTicketRelay(
    () => new Promise<never>(() => {}),
    new AbortController().signal,
    (stage) => {
      assert.equal(stage, "relay-wait");
      if (remainingMs() <= 0) throw new Error("fixture expired");
    },
    remainingMs,
  );
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(wait, /fixture expired/);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("offline ticket wait re-arms when the OS millisecond timer wakes slightly before monotonic expiry", async () => {
  // 确定性复现 Linux/Windows libuv uv_now() 整数毫秒截断提前 <=1ms 唤醒：
  // 首次定时器唤醒时 remainingMs 仍 > 0（assertFresh 未到期），必须重排等待而非直接抛出 TimeoutError。
  let remaining = 2;
  let assertCalls = 0;
  const remainingMs = () => remaining;
  const wait = waitForTicketRelay(
    () => new Promise<never>(() => {}),
    new AbortController().signal,
    (stage) => {
      assert.equal(stage, "relay-wait");
      assertCalls += 1;
      if (assertCalls === 2) {
        // 首次定时器唤醒时模拟仅提前 0.3ms，尚未跨越单调过期边界。
        remaining = 0.3;
        return;
      }
      if (assertCalls >= 3) {
        remaining = 0;
        throw new Error("fixture expired");
      }
    },
    remainingMs,
  );
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(wait, /fixture expired/);
    assert.equal(assertCalls, 3);
  } finally {
    clearTimeout(keepAlive);
  }
});
