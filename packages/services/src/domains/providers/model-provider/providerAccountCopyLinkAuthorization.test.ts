import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAuthDriver, type AuthDriver, type AuthGrant } from "@lcode/provider-node";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { ProviderAccounts } from "./providerAccounts.js";

test("all 29 built-in OAuth channels register authorization methods and offline browser challenges expose copyable https URLs", async () => {
  assert.equal(PROVIDER_AUTH_CHANNELS.length, 29);

  for (const channel of PROVIDER_AUTH_CHANNELS) {
    const driver = await createAuthDriver(channel.id);
    try {
      const methods = await driver.methods();
      assert.ok(methods.length > 0, `${channel.id} must expose at least one authorization method`);
    } finally {
      await driver.dispose?.();
    }
  }

  // 离线可无外部网络直接生成授权链接的渠道必须返回合法 https:// URL 与复制/回调契约标记。
  const offlineUrlChecks: Array<{
    channelId: string;
    methodId: string;
    inputs?: Record<string, string>;
    expectCanPasteCallback?: boolean;
    expectSuppressAutoOpen?: boolean;
  }> = [
    { channelId: "codex", methodId: "browser", expectCanPasteCallback: true },
    {
      channelId: "chatgpt-api",
      methodId: "browser",
      inputs: { hostId: "urn:uuid:00000000-0000-4000-8000-000000000001" },
      expectCanPasteCallback: true,
    },
    { channelId: "gemini", methodId: "browser", expectCanPasteCallback: true },
    { channelId: "trae-cn", methodId: "0", expectCanPasteCallback: true },
    { channelId: "trae-cn", methodId: "1" },
    { channelId: "trae-global", methodId: "0", expectCanPasteCallback: true },
    { channelId: "trae-global", methodId: "1" },
    { channelId: "aws-quick", methodId: "1", expectSuppressAutoOpen: true },
    { channelId: "dumate", methodId: "1" },
    { channelId: "dumate", methodId: "2", expectSuppressAutoOpen: true },
  ];

  for (const item of offlineUrlChecks) {
    const driver = await createAuthDriver(item.channelId);
    const controller = new AbortController();
    try {
      const challenge = await driver.authorize(
        item.methodId,
        item.inputs ?? {},
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      );
      const parsed = new URL(challenge.url ?? "");
      assert.equal(parsed.protocol, "https:", `${item.channelId}:${item.methodId} must use https`);
      if (item.expectCanPasteCallback) {
        assert.equal(
          challenge.canPasteCallback,
          true,
          `${item.channelId}:${item.methodId} must support callback URL pasting`,
        );
      }
      if (item.expectSuppressAutoOpen) {
        assert.equal(
          challenge.suppressAutoOpen,
          true,
          `${item.channelId}:${item.methodId} must suppress forced default browser open`,
        );
      }
    } finally {
      controller.abort();
      await driver.dispose?.();
    }
  }
});

test("ProviderAccounts keeps single-flight completion when user copies link to another browser and pastes loopback callback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "provider-copy-link-auth-"));
  const savedGrants = new Map<string, string>();

  let resolveAutoCompletion!: (grant: AuthGrant) => void;
  const autoCompletion = new Promise<AuthGrant>((resolve) => {
    resolveAutoCompletion = resolve;
  });

  const driver: AuthDriver = {
    methods: async () => [{ id: "browser", label: "Sign in with browser", type: "oauth" }],
    authorize: async () => ({
      url: "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=st-copy",
      method: "auto",
      canPasteCallback: true,
      instructions: "Open the link in any browser.",
      submitCallback: async (value) => {
        const parsed = new URL(value);
        if (parsed.searchParams.get("state") !== "st-copy") {
          throw new Error("OAuth callback state mismatch");
        }
        const code = parsed.searchParams.get("code");
        if (!code) {
          throw new Error("Missing OAuth code");
        }
        resolveAutoCompletion({
          type: "oauth",
          access: `access-${code}`,
          refresh: "refresh-1",
          accountId: "isolated-browser-user@example.test",
        });
      },
      complete: async () => autoCompletion,
    }),
    models: async () => [
      {
        id: "gpt-5",
        name: "GPT-5",
        protocol: "openai-responses",
        baseURL: "https://api.example.test/v1",
        contextWindow: 200_000,
      },
    ],
    fetch: async () => new Response("ok"),
  };

  const owner = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [{ id: "codex", name: "Codex" }],
    credentials: {
      load: async (id) => savedGrants.get(id) ?? null,
      save: async (id, grant) => {
        savedGrants.set(id, grant);
      },
      delete: async (id) => {
        savedGrants.delete(id);
      },
    },
    factory: async () => driver,
  });

  t.after(async () => {
    await owner.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  const started = await owner.startAuthorization({ channelId: "codex", methodId: "browser" });
  assert.equal(started.status, "pending");
  assert.equal(started.method, "auto");
  assert.equal(started.canPasteCallback, true);
  assert.match(started.url ?? "", /^https:\/\/auth\.example\.test\/authorize\?/);

  // 粘贴错误的回调地址时应抛出校验错误，同时保持原授权会话处于 pending 状态供用户重贴。
  await assert.rejects(
    owner.completeAuthorization(
      started.attemptId,
      "http://127.0.0.1:1455/auth/callback?code=bad&state=wrong",
    ),
    /state mismatch/,
  );
  const stillPending = await owner.getAuthorization(started.attemptId);
  assert.equal(stillPending.status, "pending");
  assert.equal(savedGrants.size, 0);

  // 粘贴隔离浏览器重定向出的最终回调 URL，复用同一单飞 completion 落盘且仅保存 1 个账号。
  const completed = await owner.completeAuthorization(
    started.attemptId,
    "http://127.0.0.1:1455/auth/callback?code=isolated-ok&state=st-copy",
  );
  assert.equal(completed.status, "completed");
  assert.ok(completed.connectionId);

  const polled = await owner.getAuthorization(started.attemptId);
  assert.equal(polled.status, "completed");
  assert.equal(polled.connectionId, completed.connectionId);
  assert.equal(savedGrants.size, 1);
  assert.equal((await owner.getView()).accounts.length, 1);
});
