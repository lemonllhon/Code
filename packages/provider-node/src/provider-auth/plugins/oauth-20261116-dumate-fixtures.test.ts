import assert from "node:assert/strict";
import test from "node:test";
import { createCipheriv } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { account, fixture } from "./backport-test-support.js";

const cookie = "bce-sessionid=fixture-session; bce-user-info=fixture-csrf";
const grant = {
  type: "oauth" as const,
  source: "manual",
  access: "cookie:fixture",
  expires: 0,
  accountId: "fixture-account",
  cookies: [{ name: "bce-sessionid", value: "fixture-session", domain: ".baidu.com" }],
};

test("DuMate reference catalog is explicitly marked fallback without any account network call", async (t) => {
  const f = await fixture(t, "dumate", () => {
    throw new Error("reference catalog must not call the provider");
  });
  const catalog = await f.driver.modelCatalog!(account(grant).context);
  assert.equal(catalog.fallback, true);
  const deepseek = catalog.models.find((m) => m.id === "deepseek-v41-flash");
  assert.ok(deepseek);
  assert.equal(deepseek.contextWindow, 1000000);
  assert.equal(deepseek.images, true);
  assert.equal(f.calls.length, 0);
});

test("DuMate tool result continuation preserves call IDs and finishes in the next permitted turn", async (t) => {
  let posts = 0;
  const f = await fixture(t, "dumate", ({ path, body }) => {
    if (path === "/api/dumate/app/token/get")
      return { json: { code: 0, result: { token: "fixture-gateway" } } };
    posts++;
    const sent = JSON.parse(body);
    if (posts === 1)
      return {
        json: {
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_fixture",
                    type: "function",
                    function: { name: "fixture_tool", arguments: '{"value":7}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      };
    assert.deepEqual(sent.messages[1].tool_calls[0], {
      id: "call_fixture",
      type: "function",
      function: { name: "fixture_tool", arguments: '{"value":7}' },
    });
    assert.deepEqual(sent.messages[2], {
      role: "tool",
      tool_call_id: "call_fixture",
      content: "fixture-result",
    });
    return {
      json: {
        choices: [
          {
            message: { role: "assistant", content: "completed with fixture-result" },
            finish_reason: "stop",
          },
        ],
      },
    };
  });
  const a = account(grant);
  const invoke = (messages: unknown[]) =>
    f.driver.fetch(
      new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "model-text", messages }),
      }),
      a.context,
    );
  const user = { role: "user", content: "fixture tool task" };
  const first = (await (await invoke([user])).json()) as { choices: { message: unknown }[] };
  const final = await invoke([
    user,
    first.choices[0]!.message,
    { role: "tool", tool_call_id: "call_fixture", content: "fixture-result" },
  ]);
  assert.match(await final.text(), /completed with fixture-result/);
  assert.equal(posts, 2);
  assert.equal(f.calls.filter((c) => c.path === "/api/dumate/app/token/get").length, 1);
});

test("DuMate Worker registers three honest methods and validates pasted browser cookies", async (t) => {
  const f = await fixture(t, "dumate", ({ path, headers }) => {
    assert.equal(path, "/api/dumate/user/info");
    assert.match(String(headers.cookie), /bce-sessionid=fixture-session/);
    return {
      json: { code: 0, result: { bceAccountId: "fixture-account", displayName: "Fixture" } },
    };
  });
  assert.ok(f.driver, "dumate must be an implemented channel");
  const methods = await f.driver.methods();
  assert.deepEqual(
    methods.map((m) => m.kind),
    ["local", "browser", "credentials"],
  );
  assert.match(methods[1]!.description!, /manually|Cookie/i);
  for (const id of ["1", "2"]) {
    const challenge = await f.driver.authorize(id, {}, new AbortController().signal);
    assert.equal(challenge.method, "code");
    const connected = await challenge.complete(cookie);
    assert.equal(connected.accountId, "fixture-account");
  }
  const invalid = await f.driver.authorize("2", {}, new AbortController().signal);
  await assert.rejects(invalid.complete("unrelated=fixture; other=fixture"), /bce-sessionid/);
  assert.equal(f.calls.length, 2);
});

test("DuMate Worker exposes canonical model IDs, limits, images and reasoning across cold workers", async (t) => {
  const a = account({
    ...grant,
    catalog: {
      alias: {
        id: "deepseek-v41-flash",
        limit: { context: 1000000, output: 384000 },
        modalities: { input: ["text", "image"] },
        tool_call: true,
      },
    },
  });
  for (let i = 0; i < 2; i++) {
    const f = await fixture(t, "dumate", () => {
      throw new Error("catalog must not call a model or claim points");
    });
    assert.ok(f.driver);
    const models = await f.driver.models(a.context);
    const model = models.find((m) => m.id === "deepseek-v41-flash")!;
    assert.ok(model);
    assert.equal(model.contextWindow, 1000000);
    assert.equal(model.maxOutputTokens, 384000);
    assert.equal(model.images, true);
    assert.equal(model.toolCall, true);
    assert.deepEqual(model.reasoningEfforts, ["none", "low", "high", "max"]);
    assert.equal(model.baseURL, "https://dumate-svc.baidu.com/gateway/apis/v1");
    assert.equal(
      models.some((m) => m.id === "alias"),
      false,
    );
  }
});

for (const effort of ["none", "low", "high", "max"]) {
  test(`DuMate Worker ${effort} preserves images and tool SSE with a single model dispatch`, async (t) => {
    const f = await fixture(t, "dumate", ({ path, body, headers }) => {
      if (path === "/api/dumate/app/token/get") {
        assert.ok(headers.cookie);
        return {
          json: {
            code: 0,
            result: { token: "fixture-gateway", expired_at: "2099-01-01T00:00:00Z" },
          },
        };
      }
      assert.equal(path, "/gateway/apis/v1/chat/completions");
      assert.equal(headers.authorization, "Bearer fixture-gateway");
      assert.equal(headers.cookie, undefined);
      const sent = JSON.parse(body);
      assert.equal(sent.enable_thinking, effort !== "none");
      assert.equal(
        sent.reasoning_effort,
        effort === "none" ? undefined : effort === "low" ? "high" : effort,
      );
      assert.equal(sent.messages[0].content[0].type, "image_url");
      assert.equal(sent.tools[0].function.name, "fixture_tool");
      return {
        headers: { "content-type": "text/event-stream" },
        text: 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"fixture_tool","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
      };
    });
    assert.ok(f.driver);
    const response = await f.driver.fetch(
      new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
        method: "POST",
        headers: { Cookie: "untrusted=must-not-leak" },
        body: JSON.stringify({
          model: "deepseek-v41-flash",
          reasoning_effort: effort,
          stream: true,
          messages: [
            {
              role: "user",
              content: [{ type: "image_url", image_url: { url: "data:image/png;base64,fixture" } }],
            },
          ],
          tools: [
            {
              type: "function",
              function: { name: "fixture_tool", parameters: { type: "object", properties: {} } },
            },
          ],
        }),
      }),
      account(grant).context,
    );
    assert.equal(response.status, 200);
    assert.match(await response.text(), /call_fixture/);
    assert.equal(f.calls.length, 2);
  });
}

test("DuMate quota is read-only and an already claimed day performs no claim POST", async (t) => {
  const f = await fixture(t, "dumate", ({ path }) => {
    if (path.startsWith("/api/dumate/points/quota_overview"))
      return {
        json: {
          code: 0,
          result: {
            totalPoints: "1000",
            usedPoints: "250",
            subscription: [{ status: "active", expireDate: 2000000000, totalPoints: "500" }],
          },
        },
      };
    assert.equal(path, "/api/dumate/points/loginBonusInfo");
    return { json: { code: 0, result: { hasIssued: true, totalTimes: 4, totalPoints: 500 } } };
  });
  assert.ok(f.driver);
  const a = account(grant);
  const quota = (await f.driver.quota!(a.context)) as {
    windows?: { used: number }[];
    balance?: string;
  };
  assert.equal(quota.windows?.[0]?.used, 25);
  assert.match(quota.balance!, /750/);
  assert.equal((await f.driver.checkin!(a.context)).outcome, "done");
  assert.equal(
    f.calls.some((c) => c.path === "/api/dumate/points/loginBonus"),
    false,
  );
});

for (const status of [401, 429, 503, 302]) {
  test(`DuMate Worker HTTP ${status} never retries the model or follows redirects`, async (t) => {
    const f = await fixture(t, "dumate", ({ path }) =>
      path === "/api/dumate/app/token/get"
        ? { json: { code: 0, result: { token: "fixture-gateway" } } }
        : {
            status,
            text: "fixture refusal",
            headers: { "retry-after": "7", location: "https://outside.invalid/" },
          },
    );
    const response = await f.driver.fetch(
      new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "model-text", messages: [] }),
      }),
      account(grant).context,
    );
    assert.equal(response.status, status === 302 ? 401 : status);
    if (status === 429 || status === 503) assert.equal(await response.text(), "fixture refusal");
    assert.equal(f.calls.filter((c) => c.path === "/gateway/apis/v1/chat/completions").length, 1);
    assert.equal(f.calls.length, 2);
  });
}

test("DuMate failed console session and service outage have different sign-in facts", async (t) => {
  for (const expired of [false, true]) {
    const f = await fixture(t, "dumate", () =>
      expired
        ? { status: 302, headers: { location: "https://login.bce.baidu.com/" } }
        : { status: 503, text: "fixture outage" },
    );
    const statuses: string[] = [];
    const response = await f.driver.fetch(
      new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "model-text", messages: [] }),
      }),
      {
        ...account(grant).context,
        reportSignIn: async (status) => {
          statuses.push(status);
        },
      },
    );
    assert.equal(response.status, expired ? 401 : 502);
    assert.equal(statuses.at(-1), expired ? "expired" : "kept");
    await response.text();
    assert.equal(f.calls.length, 1);
  }
});

test("DuMate cancellation aborts Cookie verification and discards late credentials", async (t) => {
  let release!: () => void, arrived!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  t.after(() => release());
  const f = await fixture(t, "dumate", async () => {
    arrived();
    await pending;
    return { json: { code: 0, result: { bceAccountId: "late" } } };
  });
  const controller = new AbortController();
  const challenge = await f.driver.authorize("1", {}, controller.signal);
  const completed = challenge.complete(cookie);
  const rejected = assert.rejects(completed, /abort|cancel/i);
  await seen;
  controller.abort();
  release();
  await rejected;
});

test("DuMate desktop auth verifies identity, renews the same account and keeps metadata after source removal", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-dumate-worker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function desktop(accountId: string, session: string) {
    const key = Buffer.alloc(32, 7),
      iv = Buffer.alloc(12, 3),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    const bytes = Buffer.concat([
      cipher.update(
        JSON.stringify([
          { name: "bce-sessionid", value: session, domain: ".baidu.com" },
          { name: "bce-user-info", value: "fixture", domain: ".baidu.com" },
        ]),
      ),
      cipher.final(),
    ]);
    await writeFile(join(directory, ".cookie-key"), key);
    await writeFile(
      join(directory, "auth.json"),
      JSON.stringify({
        activeProfileId: "active",
        accountProfiles: [{ profileId: "active", bceAccountId: accountId }],
        cookies: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64"),
      }),
    );
  }
  await desktop("fixture-account", "original");
  const source = join(directory, "qianfan_desk_xdg", "fixture-account", "config", "opencode");
  await mkdir(source, { recursive: true });
  await writeFile(
    join(source, "opencode.json"),
    JSON.stringify({
      provider: {
        QianfanPersonalQuota: {
          apiKey: "must-not-copy",
          models: { alias: { id: "fixture-model", limit: { context: 1000000, output: 384000 } } },
        },
      },
    }),
  );
  const f = await fixture(
    t,
    "dumate",
    ({ path }) => {
      assert.equal(path, "/api/dumate/user/info");
      return { json: { code: 0, result: { bceAccountId: "fixture-account" } } };
    },
    directory,
  );
  const challenge = await f.driver.authorize("0", {}, new AbortController().signal);
  const connected = await challenge.complete();
  assert.equal(connected.accountId, "fixture-account");
  assert.doesNotMatch(JSON.stringify(connected), /must-not-copy/);
  const a = account(connected);
  await desktop("fixture-account", "renewed");
  assert.equal((await f.driver.models(a.context))[0]!.id, "fixture-model");
  assert.match(a.grant().access!, /renewed/);
  assert.equal(a.writes.length, 1);
  await desktop("another-account", "different");
  await assert.rejects(f.driver.models(a.context), /account.*changed/i);
  const statuses: string[] = [];
  const refused = await f.driver.fetch(
    new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "fixture-model", messages: [] }),
    }),
    {
      ...a.context,
      reportSignIn: async (status) => {
        statuses.push(status);
      },
    },
  );
  assert.equal(refused.status, 401);
  assert.equal(statuses.at(-1), "expired");
  await refused.text();
  assert.equal(a.writes.length, 1);
  await rm(join(directory, "auth.json"));
  await rm(join(source, "opencode.json"));
  const cold = await fixture(
    t,
    "dumate",
    () => {
      throw new Error("must not use local proxy");
    },
    directory,
  );
  assert.equal((await cold.driver.models(a.context))[0]!.id, "fixture-model");
});

for (const deposited of [true, false])
  test(`DuMate check-in only reports confirmed credit (${deposited})`, async (t) => {
    let claimed = false;
    const f = await fixture(t, "dumate", ({ path, headers }) => {
      if (path === "/api/dumate/points/loginBonus") {
        assert.equal(headers.csrftoken, "fixture-csrf");
        claimed = true;
        return { json: { code: 0, result: {} } };
      }
      assert.equal(path, "/api/dumate/points/loginBonusInfo");
      return {
        json: {
          code: 0,
          result: {
            hasIssued: claimed && deposited,
            totalPoints: claimed && deposited ? "750" : "500",
            totalTimes: 2,
          },
        },
      };
    });
    const a = account({
      ...grant,
      cookies: [
        { name: "bce-sessionid", value: "fixture", domain: ".baidu.com" },
        { name: "bce-user-info", value: "fixture-csrf", domain: ".baidu.com" },
      ],
    });
    const result = await f.driver.checkin!(a.context);
    assert.equal(result.outcome, deposited ? "claimed" : "inactive");
    assert.equal(result.credit, deposited ? 250 : undefined);
    assert.equal(f.calls.filter((c) => c.path === "/api/dumate/points/loginBonus").length, 1);
  });

test("DuMate console HTTP 401 marks sign-in expired before any model POST", async (t) => {
  const f = await fixture(t, "dumate", () => ({
    status: 401,
    json: { code: 401, message: "unauthorized" },
  }));
  const statuses: string[] = [];
  const response = await f.driver.fetch(
    new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "model-text", messages: [] }),
    }),
    {
      ...account(grant).context,
      reportSignIn: async (status) => {
        statuses.push(status);
      },
    },
  );
  assert.equal(response.status, 401);
  assert.equal(statuses.at(-1), "expired");
  await response.text();
  assert.equal(f.calls.length, 1);
});

test(
  "DuMate concurrent token exchanges keep independent cancellation scopes",
  { timeout: 10000 },
  async (t) => {
    let seen!: () => void, release!: () => void;
    const arrived = new Promise<void>((resolve) => {
      seen = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    let exchanges = 0;
    const f = await fixture(t, "dumate", async ({ path }) => {
      if (path === "/api/dumate/app/token/get") {
        if (++exchanges === 1) {
          seen();
          await pending;
        }
        return { json: { code: 0, result: { token: "fixture-gateway" } } };
      }
      return {
        json: {
          choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        },
      };
    });
    const request = () =>
      new Request("https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "model-text", messages: [] }),
      });
    const controller = new AbortController(),
      a = account(grant);
    const first = f.driver.fetch(request(), { ...a.context, signal: controller.signal });
    const firstDone = assert.rejects(first, /abort|cancel/i);
    await arrived;
    const second = f.driver.fetch(request(), a.context);
    controller.abort();
    release();
    await firstDone;
    const response = await second;
    assert.equal(response.status, 200);
    assert.match(await response.text(), /ok/);
  },
);
