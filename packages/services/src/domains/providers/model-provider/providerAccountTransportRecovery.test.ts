import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProviderAccountChannels } from "./providerAccountChannels.js";
import { ProviderAccountDriverCleanup } from "./providerAccountDriverCleanup.js";
import { ProviderAccountTransport } from "./providerAccountTransport.js";
import { defaultLoopbackProbe } from "./providerAccountTransportListener.js";

test("ProviderAccountTransport unpins startup failure and recovers on next issue()", async (t) => {
  let probeCalls = 0;
  const transport = new ProviderAccountTransport(
    async () => new Response("ok"),
    undefined,
    Date.now,
    () => performance.now(),
    false,
    {
      maxBindAttempts: 2,
      async probe(port, secret) {
        probeCalls += 1;
        // 前两次启动探针模拟命中系统受限端口（耗尽首次 issue 的 2 次绑定尝试）
        if (probeCalls <= 2) {
          throw Object.assign(new Error("connect EACCES"), { code: "EACCES" });
        }
        return defaultLoopbackProbe(port, secret);
      },
    },
  );
  t.after(() => transport.dispose());

  await assert.rejects(
    transport.issue("workbuddy", "hy4flashdev-exp1", "openai-chat-completions"),
    /EACCES/,
  );

  // 不应永久缓存拒绝 Promise：下一次 issue() 立即重新绑定并自检通过
  const auth = await transport.issue("workbuddy", "hy4flashdev-exp1", "openai-chat-completions");
  const response = await fetch(`${auth.baseURL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "hy4flashdev-exp1" }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("ProviderAccountTransport retries bind transparently within issue() when first ephemeral port fails self-probe", async (t) => {
  const seenPorts: number[] = [];
  const transport = new ProviderAccountTransport(
    async () => new Response("healed-on-start"),
    undefined,
    Date.now,
    () => performance.now(),
    false,
    {
      maxBindAttempts: 3,
      async probe(port, secret) {
        seenPorts.push(port);
        if (seenPorts.length === 1) {
          throw Object.assign(new Error("connect EACCES"), { code: "EACCES" });
        }
        return defaultLoopbackProbe(port, secret);
      },
    },
  );
  t.after(() => transport.dispose());

  const auth = await transport.issue("workbuddy-ai", "hy4flash-free", "openai-chat-completions");
  assert.equal(seenPorts.length, 2);
  assert.notEqual(seenPorts[0], seenPorts[1]);
  assert.match(auth.baseURL, new RegExp(`:${seenPorts[1]}/v1$`));

  const response = await fetch(`${auth.baseURL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "hy4flash-free" }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "healed-on-start");
});

test("ProviderAccountTransport rebinds when listener closes unexpectedly and keeps unexpired tickets usable", async (t) => {
  const servers: Server[] = [];
  const transport = new ProviderAccountTransport(
    async () => new Response("after-close-rebind"),
    undefined,
    Date.now,
    () => performance.now(),
    false,
    {
      createServer(listener) {
        const srv = createServer(listener);
        servers.push(srv);
        return srv;
      },
    },
  );
  t.after(() => transport.dispose());

  const auth1 = await transport.issue("plugin-lemon-codex", "gpt-6.2-astra", "openai-responses");
  assert.equal(servers.length, 1);

  // 模拟底层回环 Server 非预期关闭
  await new Promise<void>((resolve) => servers[0]!.close(() => resolve()));
  assert.equal(servers[0]!.listening, false);

  const auth2 = await transport.issue("plugin-lemon-codex", "gpt-6.2-astra", "openai-responses");
  assert.equal(servers.length, 2);
  assert.notEqual(auth1.baseURL, auth2.baseURL);

  // 原先未消费且仍在 TTL 内的票据 auth1 在新监听器上依然有效
  const res1 = await fetch(`${auth2.baseURL}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth1.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-6.2-astra" }),
  });
  assert.equal(res1.status, 200);
  assert.equal(await res1.text(), "after-close-rebind");
});

test("ProviderAccountTransport detects silent unreachable port via on-demand probe when issued ticket never arrived, without redundant probes in healthy steady state", async (t) => {
  const warnLogs: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnLogs.push(args));

  let realClock = 1_000;
  let poisonedPort: number | undefined;
  let probeCount = 0;

  const transport = new ProviderAccountTransport(
    async () => new Response("steady-ok"),
    undefined,
    Date.now,
    () => performance.now(),
    false,
    {
      probeDebounceMs: 50,
      realNow: () => realClock,
      async probe(port, secret) {
        probeCount += 1;
        if (port === poisonedPort) {
          throw Object.assign(new Error("connect EACCES private-secret-path-should-not-log"), {
            name: "SocketError",
            code: "EACCES",
          });
        }
        return defaultLoopbackProbe(port, secret);
      },
    },
  );
  t.after(() => transport.dispose());

  // 1. 首次启动：仅执行 1 次启动自检
  const auth1 = await transport.issue("aws-quick", "smart", "openai-chat-completions");
  assert.equal(probeCount, 1);

  // 2. 正常请求送达监听器后，unansweredIssues 归零；推进时间后再次 issue 零额外探针开销
  const ok1 = await fetch(`${auth1.baseURL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth1.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "smart" }),
  });
  assert.equal(ok1.status, 200);
  await ok1.text();

  realClock += 500;
  const auth2 = await transport.issue("aws-quick", "smart", "openai-chat-completions");
  assert.equal(auth2.baseURL, auth1.baseURL);
  assert.equal(probeCount, 1, "有真实入站流量时不应触发额外健康探针");

  // 3. 模拟 auth2 因系统端口静默失联而从未到达监听器（server.listening 仍为 true）
  const port1 = Number(new URL(auth1.baseURL).port);
  poisonedPort = port1;
  realClock += 60;

  // 下一次重试调用 issue()：检测到 unansweredIssues > 0 且超过防抖窗口，探针失败后自动热重绑新端口
  const auth3 = await transport.issue("aws-quick", "smart", "openai-chat-completions");
  assert.notEqual(auth3.baseURL, auth1.baseURL);
  assert.equal(probeCount, 3, "应执行 1 次旧端口健康探针 + 1 次新端口启动自检");

  const ok3 = await fetch(`${auth3.baseURL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth3.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "smart" }),
  });
  assert.equal(ok3.status, 200);
  assert.equal(await ok3.text(), "steady-ok");

  const serializedWarns = JSON.stringify(warnLogs);
  assert.match(serializedWarns, /health-probe-failed/);
  assert.match(serializedWarns, /EACCES/);
  assert.doesNotMatch(serializedWarns, /private-secret-path-should-not-log/);
  assert.doesNotMatch(serializedWarns, new RegExp(auth2.apiKey));
  assert.doesNotMatch(serializedWarns, new RegExp(auth3.apiKey));
});

test("ProviderAccountTransport rejects issue() cleanly after dispose()", async () => {
  const transport = new ProviderAccountTransport(async () => new Response("ok"));
  transport.dispose();
  await assert.rejects(
    transport.issue("workbuddy", "hy4flashdev-exp1", "openai-chat-completions"),
    /OAuth transport closed/,
  );
});

test("ProviderAccountChannels heals transiently unavailable channels without re-probing healthy ones and unpins probe rejections", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-channels-unpin-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const attemptsByChannel = new Map<string, number>();
  const cleanup = new ProviderAccountDriverCleanup();
  let failConstructOnce = true;
  const originalConstruct = cleanup.construct.bind(cleanup);
  cleanup.construct = (<T>(op: () => Promise<T>): Promise<T> => {
    if (failConstructOnce) {
      failConstructOnce = false;
      return Promise.reject(new Error("transient cleanup construct rejection"));
    }
    return originalConstruct(op);
  }) as typeof cleanup.construct;

  const channels = new ProviderAccountChannels(
    {
      credentials: {
        load: async () => null,
        save: async () => undefined,
        delete: async () => undefined,
      },
      lockPath: join(dir, "accounts.lock"),
      channels: [
        { id: "codex", name: "OpenAI Codex" },
        { id: "workbuddy", name: "WorkBuddy" },
      ],
      async factory(channelId) {
        const count = (attemptsByChannel.get(channelId) ?? 0) + 1;
        attemptsByChannel.set(channelId, count);
        if (channelId === "workbuddy" && count === 1) {
          throw new Error("transient worker spawn failure");
        }
        return {
          methods: async () => [
            { id: "browser", label: "Sign in", type: "oauth", kind: "browser" },
          ],
          authorize: async () => {
            throw new Error("unused");
          },
          models: async () => [],
          fetch: async () => new Response("ok"),
          ...(channelId === "workbuddy"
            ? { checkin: async () => ({ outcome: "done" as const }) }
            : {}),
        };
      },
    },
    cleanup,
    async () => undefined,
    async () => undefined,
  );
  t.after(async () => {
    channels.dispose();
    await cleanup.close([]);
  });

  // 1. 整体探测 Promise 拒绝时解钉 #builtins
  await assert.rejects(channels.channels(true), /transient cleanup construct rejection/);

  // 2. 单渠道瞬态失败时首次返回 error 态，但不钉死 supportsCheckin 与后续增量自愈
  const first = await channels.channels(true);
  assert.equal(first?.find((item) => item.id === "codex")?.error, undefined);
  assert.equal(
    first?.find((item) => item.id === "workbuddy")?.error,
    "Authorization driver unavailable",
  );
  assert.equal(await channels.supportsCheckin("workbuddy"), true);

  // 3. 再次加载时仅增量重探失败的 workbuddy，不重复探测已健康的 codex
  const second = await channels.channels(true);
  assert.equal(second?.find((item) => item.id === "workbuddy")?.error, undefined);
  assert.equal(second?.find((item) => item.id === "workbuddy")?.methods.length, 1);
  assert.equal(attemptsByChannel.get("codex"), 1);
  assert.equal(attemptsByChannel.get("workbuddy"), 3); // 1(失败) + 1(supportsCheckin 兜底探测) + 1(增量自愈)
});
