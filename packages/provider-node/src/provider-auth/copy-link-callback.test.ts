import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { browserChallenge } from "./native/browser.js";
import { authorizeClaude } from "./native/claude-auth.js";
import { createPluginAuthFixtureDriver } from "./plugins.js";

test("browserChallenge exposes canPasteCallback and accepts localhost <-> 127.0.0.1 callback paste without killing listener on typos", async (t) => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  let exchangedCode = "";
  const challenge = await browserChallenge({
    authorizeURL: "https://accounts.example.test/oauth/authorize",
    parameters: { client_id: "fixture-client" },
    callbackHost: "localhost",
    callbackPath: "/auth/callback",
    signal: controller.signal,
    exchange: async (code) => {
      exchangedCode = code;
      return { type: "oauth", access: `token-${code}`, refresh: "refresh-token" };
    },
  });

  assert.equal(challenge.method, "auto");
  assert.equal(challenge.canPasteCallback, true);
  assert.equal(typeof challenge.submitCallback, "function");

  const authUrl = new URL(challenge.url!);
  const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
  assert.equal(redirect.hostname, "localhost");

  const completion = challenge.complete();
  void completion.catch(() => undefined);

  // 输错 state 或非回调 URL 不得销毁回环监听，原单飞 completion 继续挂起等待合法回调。
  await assert.rejects(
    challenge.submitCallback!("not-a-url"),
    /Paste the complete authorization callback URL/i,
  );
  const badState = new URL(redirect.href);
  badState.searchParams.set("code", "bad");
  badState.searchParams.set("state", "wrong-state");
  await assert.rejects(challenge.submitCallback!(badState.href), /another authorization attempt/i);

  // 用户在指纹浏览器或跨机浏览器授权后得到 127.0.0.1 等价回环地址，粘贴后应直接完成交换。
  const alternateHostCallback = new URL(redirect.href);
  alternateHostCallback.hostname = "127.0.0.1";
  alternateHostCallback.searchParams.set("code", "pasted-code-ok");
  alternateHostCallback.searchParams.set("state", authUrl.searchParams.get("state")!);

  await challenge.submitCallback!(alternateHostCallback.href);
  const grant = await completion;
  assert.equal(exchangedCode, "pasted-code-ok");
  assert.equal(grant.access, "token-pasted-code-ok");
});

test("authorizeClaude exposes copyable URL + canPasteCallback and completes via pasted code#state", async (t) => {
  const controller = new AbortController();
  t.after(() => controller.abort());

  const stubScript = `
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = process.env.FIXTURE_CLAUDE_DIR;
    if (process.argv.includes("status")) {
      process.stdout.write(JSON.stringify({ loggedIn: true, email: "claude-copy@example.test" }));
      process.exit(0);
    }
    process.stdout.write("Open https://claude.ai/oauth/authorize?client_id=c1&state=st-1\\n");
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      buf += chunk;
      if (!buf.includes("\\n")) return;
      const line = buf.trim();
      fs.writeFileSync(
        path.join(dir, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "claude-access-" + line,
            refreshToken: "claude-refresh",
            subscriptionType: "max",
          },
        }),
      );
      process.exit(0);
    });
  `;

  const challenge = await authorizeClaude(controller.signal, (args, dir) =>
    spawn(process.execPath, ["-e", stubScript, ...args], {
      cwd: dir,
      env: { ...process.env, FIXTURE_CLAUDE_DIR: dir },
      stdio: "pipe",
      windowsHide: true,
    }),
  );

  assert.equal(challenge.method, "auto");
  assert.equal(challenge.canPasteCallback, true);
  assert.match(challenge.url ?? "", /^https:\/\/claude\.ai\/oauth\/authorize\?/);

  const completion = challenge.complete();
  void completion.catch(() => undefined);
  await assert.rejects(challenge.submitCallback!("invalid-without-hash"), /code#state/);
  await challenge.submitCallback!("code123#st-1");

  const grant = await completion;
  assert.equal(grant.access, "claude-access-code123#st-1");
  assert.equal(grant.email, "claude-copy@example.test");
});

test("Worker plugins expose copyable URLs, suppressAutoOpen flags, and SSRF-guarded loopback callback pasting", async (t) => {
  // 1. aws-quick method 1: 复制登录链接并粘贴回调地址应携带 suppressAutoOpen，不自动拉起系统默认浏览器。
  const quickDriver = createPluginAuthFixtureDriver("aws-quick", "http://127.0.0.1:1")!;
  t.after(() => quickDriver.dispose?.());
  const quickChallenge = await quickDriver.authorize("1", {}, AbortSignal.timeout(10_000));
  assert.equal(quickChallenge.method, "code");
  assert.equal(quickChallenge.suppressAutoOpen, true);
  assert.match(quickChallenge.url ?? "", /^https:\/\//);

  // 2. dumate method 2: 粘贴请求头 Cookie 仍提供可复制的百度控制台登录链接，并禁止自动弹默认浏览器。
  const dumateDriver = createPluginAuthFixtureDriver("dumate", "http://127.0.0.1:1")!;
  t.after(() => dumateDriver.dispose?.());
  const dumateChallenge = await dumateDriver.authorize("2", {}, AbortSignal.timeout(10_000));
  assert.equal(dumateChallenge.method, "code");
  assert.equal(dumateChallenge.suppressAutoOpen, true);
  assert.match(dumateChallenge.url ?? "", /^https:\/\/login\.bce\.baidu\.com\//);

  // 3. kiro method 0 (portal): Worker 自建本机回环监听，暴露 canPasteCallback 并拦截非自有端口回调。
  const unrelatedServer = createServer((_req, res) => {
    res.statusCode = 200;
    res.end("unrelated-service");
  });
  await new Promise<void>((resolve) => unrelatedServer.listen(0, "127.0.0.1", resolve));
  const unrelatedPort = (unrelatedServer.address() as AddressInfo).port;
  let unrelatedHits = 0;
  unrelatedServer.on("request", () => {
    unrelatedHits += 1;
  });

  const kiroDriver = createPluginAuthFixtureDriver("kiro", "http://127.0.0.1:1")!;
  t.after(async () => {
    await kiroDriver.dispose?.();
    unrelatedServer.closeAllConnections();
    await new Promise<void>((resolve) => unrelatedServer.close(() => resolve()));
  });

  const kiroChallenge = await kiroDriver.authorize(
    "0",
    { loginMethod: "portal" },
    AbortSignal.timeout(10_000),
  );
  assert.equal(kiroChallenge.method, "auto");
  assert.equal(kiroChallenge.canPasteCallback, true);
  assert.equal(typeof kiroChallenge.submitCallback, "function");
  assert.match(kiroChallenge.url ?? "", /^https:\/\/app\.kiro\.dev\//);

  // SSRF 防护：尝试粘贴宿主机其他服务端口必须被拒绝，且不得向该端口发起任何 HTTP 请求。
  await assert.rejects(
    kiroChallenge.submitCallback!(`http://127.0.0.1:${unrelatedPort}/oauth/callback?code=1`),
    /another authorization attempt/i,
  );
  assert.equal(unrelatedHits, 0);
});
