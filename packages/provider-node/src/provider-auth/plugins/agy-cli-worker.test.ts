import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  copyFile,
  chmod,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPluginAuthFixtureDriver } from "../plugins.js";
import type { AuthGrant, AuthDriverContext, AuthDriverNetworkOptions } from "../driver.js";
import { sseData } from "./vendor-test-support.js";

async function setup(
  t: import("node:test").TestContext,
  channel = "antigravity-cli",
  options?: AuthDriverNetworkOptions,
  fixtureOrigin = "http://127.0.0.1:1",
) {
  const root = await mkdtemp(join(tmpdir(), "lcode-agy 测试-"));
  const script = join(root, "fake-agy.mjs");
  await copyFile(new URL("./agy-cli-fixture.mjs", import.meta.url), script);
  const command = join(root, process.platform === "win32" ? "agy.cmd" : "agy");
  await writeFile(
    command,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "%~dp0fake-agy.mjs" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
  );
  await chmod(command, 0o700);
  const home = join(root, "state/lcode-agy-bridge/accounts/aabbccdd");
  const token = join(home, ".gemini/antigravity-cli/antigravity-oauth-token");
  await mkdir(join(home, ".gemini/antigravity-cli"), { recursive: true });
  const saveIdentity = (email: string) =>
    writeFile(
      token,
      JSON.stringify({
        token: {
          access_token: "fixture",
          refresh_token: "fixture-refresh",
          expiry: "2030-01-01T00:00:00Z",
        },
        auth_method: "consumer",
        id_token_email: email,
      }),
    );
  await saveIdentity("first@example.test");
  const grant: AuthGrant = {
    type: "api",
    key: "agy:aabbccdd",
    accountId: "first@example.test",
    metadata: { agyHome: "aabbccdd" },
  };
  const context: AuthDriverContext = {
    routingSingleAttempt: true,
    requestSessionKey: "fixture-workspace/remote/session",
    read: async () => grant,
    write: async () => assert.fail("no grant writes in inference"),
  };
  let driver = createPluginAuthFixtureDriver(channel, fixtureOrigin, undefined, root, options)!;
  assert.ok(driver, `${channel} must resolve to the bundled Antigravity CLI driver`);
  t.after(async () => {
    await driver.dispose?.();
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.startsWith("lcode-agy-mcp-")),
      [],
    );
    await rm(root, { recursive: true, force: true });
  });
  const calls = async () =>
    (await readFile(join(root, "calls.jsonl"), "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            method: string;
            params: Record<string, unknown>;
            pid: number;
            proxy?: string;
            noProxy?: string;
          },
      );
  const request = (messages: unknown[], extra = {}) =>
    new Request("https://agy.lcode.invalid/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-magpie-session": "caller-forged-session" },
      body: JSON.stringify({
        model: "gemini-fixture",
        max_tokens: 100,
        stream: false,
        messages,
        ...extra,
      }),
    });
  return {
    root,
    grant,
    context,
    saveIdentity,
    calls,
    request,
    get driver() {
      return driver;
    },
    restart: async () => {
      await driver.dispose?.();
      driver = createPluginAuthFixtureDriver(channel, fixtureOrigin, undefined, root, options)!;
    },
  };
}

for (const [version, command] of [
  ["1.5.21", "-p"],
  ["1.5.22", "usage"],
] as const) {
  test(`agy manual quota selects the installed ${version} command`, async (t) => {
    const f = await setup(t);
    await writeFile(join(f.root, "cli-version"), version);
    const reply = await f.driver.quota!({ ...f.context, quotaPrintOnly: true });
    assert.deepEqual(reply, { windows: [], error: "agy_verification_required", signIn: "kept" });
    const lines = (await readFile(join(f.root, "usage-commands.jsonl"), "utf8")).trim().split("\n");
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]!)[0], command);
  });
}

for (const embedded of [true, false]) {
  test(`agy Gemini PDF respects negotiated embeddedContext=${embedded}`, async (t) => {
    const f = await setup(t);
    if (embedded) await writeFile(join(f.root, "embedded-context"), "1");
    const catalog = await f.driver.modelCatalog!(f.context);
    const gemini = catalog.models.find((model) => model.id === "gemini-fixture");
    assert.ok(gemini);
    assert.equal(gemini.inputModalities?.includes("pdf") ?? false, embedded);
    const data = Buffer.from("%PDF-1.4\nfixture").toString("base64");
    const res = await f.driver.fetch(
      f.request([
        {
          role: "user",
          content: [
            { type: "text", text: "read attached document" },
            { type: "document", source: { type: "base64", media_type: "application/pdf", data } },
          ],
        },
      ]),
      f.context,
    );
    const body = await res.text();
    const prompts = (await f.calls()).filter((call) => call.method === "session/prompt");
    assert.equal(res.status, embedded ? 200 : 400, body);
    assert.equal(prompts.length, embedded ? 1 : 0);
    if (embedded) assert.match(JSON.stringify(prompts[0]!.params.prompt), new RegExp(data));
  });
}

for (const [prompt, status] of [
  ["fixture-disabled-new", 403],
  ["fixture-capacity-busy", 503],
] as const)
  test(
    `agy production Worker: ${prompt} is a refusal, not successful prose`,
    { timeout: 25000 },
    async (t) => {
      const f = await setup(t);
      const response = await f.driver.fetch(
        f.request([{ role: "user", content: prompt }]),
        f.context,
      );
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
    },
  );

test(
  "agy production Worker: own methods, model offer, text, cold restart and account drift",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    assert.deepEqual(
      (await f.driver.methods()).map((m) => m.kind),
      ["local", "browser", "browser"],
    );
    await f.driver.modelCatalog!(f.context);
    const messages: unknown[] = [{ role: "user", content: "hello" }];
    const response = await f.driver.fetch(f.request(messages), f.context);
    assert.equal(response.status, 200, await response.clone().text());
    const answer = (await response.json()) as { content: unknown[] };
    assert.match(JSON.stringify(answer.content), /Fixture nonempty answer/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
    messages.push(
      { role: "assistant", content: answer.content },
      { role: "user", content: "continue this conversation" },
    );
    const followup = await f.driver.fetch(f.request(messages), f.context);
    assert.equal(followup.status, 200, await followup.clone().text());
    assert.match(await followup.text(), /Fixture nonempty answer/);
    const prompts = (await f.calls()).filter((c) => c.method === "session/prompt");
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0]!.params.sessionId, prompts[1]!.params.sessionId);
    await f.restart();
    const catalog = await f.driver.modelCatalog!(f.context);
    assert.ok(catalog.models.some((m) => m.id === "gemini-fixture"));
    assert.ok(catalog.models.every((m) => !m.id.startsWith("gemini-3.1-flash-image")));
    assert.ok(catalog.models.every((m) => m.baseURL === "https://agy.lcode.invalid/v1"));
    assert.ok(catalog.models.every((m) => m.routingPortability === "provider-session-bound"));
    await f.saveIdentity("second@example.test");
    await assert.rejects(f.driver.models(f.context), /account changed|signed out/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 2);
  },
);

async function assertEmptyResponse(response: Response, stream: boolean) {
  assert.equal(response.status, stream ? 200 : 502);
  const body = await response.text();
  const events = stream ? sseData(body) : [JSON.parse(body)];
  if (stream) assert.equal(events[0]?.type, "message_start");
  assert.equal(events.filter((event) => event.type === "error").length, 1);
  assert.ok(
    !events.some(
      (event) => event.type === "message_stop" || event.content_block?.type === "tool_use",
    ),
  );
  const last = events.at(-1);
  assert.equal(last?.type, "error");
  assert.equal(last.error.type, "OAUTH_AGY_EMPTY_RESPONSE");
  assert.equal(last.error.code, "OAUTH_AGY_EMPTY_RESPONSE");
  assert.equal(last.error.status, 502);
  assert.notEqual(last.error.noRetry, true);
  assert.match(last.error.message, /no text and no tool call/);
}

for (const [content, stream] of [
  ["fixture-empty", false],
  ["fixture-empty", true],
  ["fixture-thought-only", true],
] as const) {
  test(
    `agy production Worker: empty reply (${content}, stream=${stream}) keeps the error code without a second prompt`,
    { timeout: 25000 },
    async (t) => {
      const f = await setup(t);
      const response = await f.driver.fetch(
        f.request([{ role: "user", content }], { stream }),
        f.context,
      );
      await assertEmptyResponse(response, stream);
      assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
    },
  );
}

test(
  "agy production Worker: empty reply after a consumed lookup requires a trusted detached continuation",
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const tools = [
      {
        name: "lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const user = { role: "user", content: "fixture-silent-after-lookup" };
    const first = await f.driver.fetch(f.request([user], { tools }), f.context);
    assert.equal(first.status, 200);
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const calls = answer.content.filter((item) => item.type === "tool_use");
    assert.equal(calls.length, 1);
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);
    const history = [
      user,
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: calls[0]!.id, content: "fixture-completed-lookup" },
        ],
      },
    ];
    const response = await f.driver.fetch(f.request(history, { tools, stream: true }), f.context);
    await assertEmptyResponse(response, true);
    assert.equal(f.driver.hasActiveToolContinuation?.(), false);
    // 结果已交付且租约已消费。普通续接不能重放，只有 Runner 明确准入的恢复才能冷启动。
    const rejected = await f.driver.fetch(f.request(history, { tools }), f.context);
    assert.equal(rejected.status, 409);
    await rejected.text();
    const prompts = async () => (await f.calls()).filter((c) => c.method === "session/prompt");
    assert.equal((await prompts()).length, 1);
    const recovered = await f.driver.fetch(f.request(history, { tools }), {
      ...f.context,
      allowDetachedToolContinuation: true,
    });
    assert.equal(recovered.status, 200);
    const result = (await recovered.json()) as { content: { type: string; text?: string }[] };
    assert.deepEqual(result.content, [{ type: "text", text: "Recovered lookup result" }]);
    assert.equal(f.driver.hasActiveToolContinuation?.(), false);
    const all = await prompts();
    assert.equal(all.length, 2);
    assert.match(JSON.stringify(all[1]!.params.prompt), /fixture-completed-lookup/);
  },
);

test(
  "agy production Worker: unavailable model is rejected without selecting another family",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const response = await f.driver.fetch(
      f.request([{ role: "user", content: "hello" }], { model: "gemini-3.1-pro" }),
      f.context,
    );
    assert.equal(response.status, 400, await response.clone().text());
    assert.match(await response.text(), /gemini-3.1-pro.*unavailable/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 0);
  },
);

test(
  "agy production Worker: agy built-in shell permission is denied",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const response = await f.driver.fetch(
      f.request([{ role: "user", content: "fixture-permission" }]),
      f.context,
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(await response.text(), /deny/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
  },
);

test("agy MCP lists open dictionary schemas without widening closed dictionaries", async (t) => {
  const f = await setup(t);
  const properties = {
    open: { type: "array", items: { type: ["object", "null"], properties: {} } },
    closed: { type: "object", properties: {}, additionalProperties: false },
    typed: { type: "object", additionalProperties: { type: "string" } },
    pattern: { type: "object", patternProperties: { "^key": { type: "string" } } },
  };
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture-schema" }], {
      tools: [{ name: "lookup", input_schema: { type: "object", properties } }],
    }),
    f.context,
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { content: { text: string }[] };
  const tools = JSON.parse(body.content[0]!.text);
  const schema = tools.find((tool: { name: string }) => tool.name === "lookup").inputSchema;
  assert.equal(schema.properties.open.items.additionalProperties, true);
  assert.equal(schema.properties.closed.additionalProperties, false);
  assert.deepEqual(schema.properties.typed.additionalProperties, { type: "string" });
  assert.equal(schema.properties.pattern.additionalProperties, undefined);
  assert.equal(schema.additionalProperties, undefined);
});

test(
  "agy sends literal slash names and restores only this ACP prompt's changes in MCP arguments",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const user =
      "fixture-slash /learn\u0085/fixture-skill /foreign-only /plan /\u2060plan /\u2060untouched /learn. \uFEFF/learn /files/learn";
    const response = await f.driver.fetch(
      f.request([{ role: "user", content: user }], {
        system: "Document /compact here",
        tools: [{ name: "lookup", input_schema: { type: "object" } }],
      }),
      f.context,
    );
    assert.equal(response.status, 200, await response.clone().text());
    const prompts = (await f.calls()).filter((call) => call.method === "session/prompt");
    assert.equal(prompts.length, 1);
    const sent = (prompts[0]!.params.prompt as { text?: string }[])
      .map((part) => part.text)
      .join("\n");
    assert.ok(sent.includes("Document /\u2060compact here"), sent);
    assert.ok(
      sent.includes(
        user
          .replace("/learn\u0085/fixture-skill", "/\u2060learn\u0085/\u2060fixture-skill")
          .replace("/plan", "/\u2060plan"),
      ),
      sent,
    );
    const data = (await response.json()) as {
      content: { type: string; input?: { values: string[] } }[];
    };
    assert.deepEqual(data.content.find((part) => part.type === "tool_use")?.input?.values, [
      "/learn",
      "/fixture-skill",
      "/\u2060plan",
      "/\u2060untouched",
    ]);
  },
);

test(
  "agy production Worker: tool execution and result continue the same ACP prompt",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const messages: unknown[] = [{ role: "user", content: "fixture-tool" }];
    const tools = [
      {
        name: "lookup",
        description: "fixture lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const first = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const tool = answer.content.find((c) => c.type === "tool_use");
    assert.ok(tool);
    messages.push(
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: tool.id, content: "fixture-result" }],
      },
    );
    const second = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(second.status, 200, await second.clone().text());
    assert.match(await second.text(), /fixture-result/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
  },
);

test(
  "agy production Worker: delayed tool past ideCallDeadline stays leased until admitted tool_result arrives",
  { timeout: 25000 },
  async (t) => {
    const previousDeadline = process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS;
    process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "150";
    t.after(() => {
      if (previousDeadline === undefined) delete process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS;
      else process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = previousDeadline;
    });
    const f = await setup(t);
    const messages: unknown[] = [{ role: "user", content: "fixture-tool" }];
    const tools = [
      {
        name: "lookup",
        description: "fixture lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const first = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const tool = answer.content.find((c) => c.type === "tool_use");
    assert.ok(tool);
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);
    // 等待超过 150ms MCP defer，确认不会在后台自发第二次 prompt 也不会提前销毁租约。
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);
    messages.push(
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: tool.id, content: "delayed-result-ok" }],
      },
    );
    const second = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(second.status, 200, await second.clone().text());
    const secondText = await second.text();
    assert.match(secondText, /delayed-result-ok/);
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 2);
    assert.equal(f.driver.hasActiveToolContinuation?.(), false);
  },
);

test(
  "agy proxy update preserves the pending tool prompt and admits new sessions",
  { timeout: 25000 },
  async (t) => {
    let httpProxy = "http://127.0.0.1:19001";
    const f = await setup(t, "antigravity-cli", {
      resolveNetwork: async () => ({ httpProxy, noProxy: "127.0.0.1,localhost" }),
    });
    const tools = [
      {
        name: "lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const messages: unknown[] = [{ role: "user", content: "fixture-tool" }];
    const first = await f.driver.fetch(
      f.request(messages, { tools, model: "antigravity-cli/gemini-fixture" }),
      f.context,
    );
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const call = answer.content.find((item) => item.type === "tool_use")!;
    assert.ok(call);
    const oldPrompt = (await f.calls()).find((item) => item.method === "session/prompt")!;
    assert.equal(oldPrompt.proxy, httpProxy);
    httpProxy = "http://127.0.0.1:19002";
    const other = await f.driver.fetch(f.request([{ role: "user", content: "another session" }]), {
      ...f.context,
      requestSessionKey: "other-workspace/remote/session",
    });
    assert.equal(other.status, 200, await other.clone().text());
    await other.text();
    const otherPrompt = (await f.calls())
      .filter((item) => item.method === "session/prompt")
      .at(-1)!;
    assert.equal(otherPrompt.proxy, httpProxy);
    assert.notEqual(otherPrompt.pid, oldPrompt.pid);
    messages.push(
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: call.id, content: "fixture-result" }],
      },
    );
    const continued = await f.driver.fetch(
      f.request(messages, { tools, model: "antigravity-cli/gemini-fixture" }),
      f.context,
    );
    assert.equal(continued.status, 200, await continued.clone().text());
    assert.match(await continued.text(), /fixture-result/);
    assert.equal((await f.calls()).filter((item) => item.method === "session/prompt").length, 2);
    const until = Date.now() + 6000;
    while (true) {
      try {
        process.kill(oldPrompt.pid, 0);
      } catch {
        break;
      }
      assert.ok(Date.now() < until, "completed old tool worker must release its ACP process");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  },
);

for (const channel of ["antigravity-cli", "agy-cli"])
  test(
    `${channel} production Worker: identical prompts in two Host sessions stay isolated`,
    { timeout: 25000 },
    async (t) => {
      const f = await setup(t, channel);
      assert.deepEqual(
        (await f.driver.methods()).map((method) => method.kind),
        ["local", "browser", "browser"],
      );
      assert.ok(
        (await f.driver.modelCatalog!(f.context)).models.some(
          (model) => model.id === "gemini-fixture",
        ),
      );
      const messages = [{ role: "user", content: "You are Codex, an agent based on GPT-6. hello" }];
      for (const key of ["workspace-A/remote-A/session", "workspace-B/remote-B/session"]) {
        const response = await f.driver.fetch(f.request(messages), {
          ...f.context,
          requestSessionKey: key,
        });
        assert.equal(response.status, 200, await response.clone().text());
        await response.text();
      }
      const prompts = (await f.calls()).filter((c) => c.method === "session/prompt");
      assert.equal(prompts.length, 2);
      assert.equal(new Set(prompts.map((c) => c.params.sessionId)).size, 2);
      for (const prompt of prompts)
        assert.match(JSON.stringify(prompt.params), /You are Codex, an agent based on GPT-6/);
    },
  );

test(
  "agy production Worker: repeated prepare-only bridges release compiled files",
  { timeout: 25000 },
  async (t) => {
    for (let index = 0; index < 5; index++) {
      const f = await setup(t);
      const catalog = await f.driver.modelCatalog!(f.context);
      assert.ok(catalog.models.some((model) => model.id === "gemini-fixture"));
      assert.equal((await f.calls()).filter((call) => call.method === "session/prompt").length, 0);
      await f.driver.dispose?.();
      assert.deepEqual(
        (await readdir(f.root)).filter((name) => name.startsWith("lcode-agy-mcp-")),
        [],
      );
    }
  },
);

test(
  "agy production Worker: cancellation interrupts waiting without another prompt",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const controller = new AbortController();
    const pending = f.driver.fetch(f.request([{ role: "user", content: "fixture-wait" }]), {
      ...f.context,
      signal: controller.signal,
    });
    const rejection = assert.rejects(pending, { name: "AbortError" });
    const until = Date.now() + 10000;
    while (!(await f.calls()).some((c) => c.method === "session/prompt")) {
      assert.ok(Date.now() < until, "fake ACP must receive the prompt");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    controller.abort();
    await rejection;
    assert.equal((await f.calls()).filter((c) => c.method === "session/prompt").length, 1);
  },
);

test("Antigravity cold catalog waits for the account CLI and quota preserves verification", async (t) => {
  const f = await setup(t);
  await writeFile(join(f.root, "catalog-mode"), "slow");
  const catalog = await f.driver.modelCatalog!(f.context);
  assert.ok(catalog.models.some((model) => model.id === "gemini-fixture"));
  assert.ok(!catalog.fallback);
  const quota = (await f.driver.quota!({ ...f.context, quotaPrintOnly: true })) as {
    error: string;
    signIn: string;
  };
  assert.equal(quota.error, "agy_verification_required");
  assert.equal(quota.signIn, "kept");
});
test("Antigravity catalog strips private Google verification challenges", async (t) => {
  const f = await setup(t);
  await writeFile(join(f.root, "catalog-mode"), "verify");
  await assert.rejects(f.driver.modelCatalog!(f.context), { message: "agy_verification_required" });
});

test("Antigravity usage keeps sign-in and distinguishes a disabled service from verification", async (t) => {
  const f = await setup(t);
  await writeFile(join(f.root, "usage-disabled"), "1");
  const quota = await f.driver.quota!({ ...f.context, quotaPrintOnly: true });
  assert.deepEqual(quota, { windows: [], error: "agy_account_disabled", signIn: "kept" });
});

test(
  "agy production Worker: read-only operations skip MCP bridge and single fetch spawns no background warmSpare",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    await f.driver.methods();
    assert.deepEqual(
      (await readdir(f.root)).filter((name) => name.startsWith("lcode-agy-mcp-")),
      [],
    );
    await f.driver.modelCatalog!(f.context);
    assert.deepEqual(
      (await readdir(f.root)).filter((name) => name.startsWith("lcode-agy-mcp-")),
      [],
    );
    await writeFile(join(f.root, "usage-disabled"), "1");
    await f.driver.quota!({ ...f.context, quotaPrintOnly: true });
    assert.deepEqual(
      (await readdir(f.root)).filter((name) => name.startsWith("lcode-agy-mcp-")),
      [],
    );
    const response = await f.driver.fetch(
      f.request([{ role: "user", content: "hello without spare" }]),
      f.context,
    );
    assert.equal(response.status, 200, await response.clone().text());
    await response.text();
    // 等待片刻确认后台没有静默拉起第二个 warmSpare agy acp 进程。
    await new Promise((resolve) => setTimeout(resolve, 200));
    const initCalls = (await f.calls()).filter((call) => call.method === "initialize");
    // modelCatalog 的 offeredProbe 启动 1 次 + 本次推理会话 1 次，绝不额外预热第 3 个 warmSpare。
    assert.equal(initCalls.length, 2);
  },
);

test(
  "agy production Worker: transient unreadable token file does not report signIn expired, while missing token file does",
  { timeout: 25000 },
  async (t) => {
    const f = await setup(t);
    const reported: string[] = [];
    const context: AuthDriverContext = {
      ...f.context,
      reportSignIn: async (status) => {
        reported.push(status);
      },
    };
    const tokenPath = join(
      f.root,
      "state/lcode-agy-bridge/accounts/aabbccdd/.gemini/antigravity-cli/antigravity-oauth-token",
    );

    // 1. Corrupt / unreadable token -> readStoredIdentity returns state: "unknown" -> retryable error, NO expired signIn report!
    await writeFile(tokenPath, "{corrupt-transient");
    await assert.rejects(f.driver.models(context), /Could not read the local agy keyring/);
    assert.deepEqual(reported, []);

    // 2. Restoring the token file immediately recovers on the next call without re-authorization.
    await f.saveIdentity("first@example.test");
    const recovered = await f.driver.modelCatalog!(context);
    assert.ok(recovered.models.some((model) => model.id === "gemini-fixture"));
    assert.deepEqual(reported, []);

    // 3. Deleting the token file -> confirmed state: "missing" -> DOES report signIn: "expired".
    await rm(tokenPath);
    await assert.rejects(f.driver.models(context), /account changed|signed out/);
    assert.deepEqual(reported, ["expired"]);
  },
);

test("agy reports a terminal model and quota error after the active account changes", async (t) => {
  const f = await setup(t);
  const reported: string[] = [];
  const context: AuthDriverContext = {
    ...f.context,
    reportSignIn: async (status) => {
      reported.push(status);
    },
  };
  const request = () => f.request([{ role: "user", content: "Reply with OK" }]);

  const tokenPath = join(
    f.root,
    "state/lcode-agy-bridge/accounts/aabbccdd/.gemini/antigravity-cli/antigravity-oauth-token",
  );
  await writeFile(tokenPath, "{corrupt-transient");
  await assert.rejects(f.driver.fetch(request(), context), /Could not read the local agy keyring/);
  await assert.rejects(f.driver.quota!(context), /Could not read the local agy keyring/);
  assert.deepEqual(reported, []);

  await f.saveIdentity("other@example.test");
  const response = await f.driver.fetch(request(), context);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("x-lcode-driver-error-code"), "OAUTH_AGY_SIGN_IN_REQUIRED");
  const body = await response.text();
  assert.doesNotMatch(body, /@example\.test|aabbccdd/);
  const reply = JSON.parse(body);
  assert.equal(reply.error.code, "OAUTH_AGY_SIGN_IN_REQUIRED");
  assert.equal(reply.error.retryable, false);
  assert.match(reply.error.message, /reconnect|sign in again/i);
  assert.deepEqual(await f.driver.quota!({ ...context, quotaPrintOnly: true }), {
    windows: [],
    error: "agy_sign_in_required",
  });
  assert.deepEqual(reported, ["expired", "expired"]);
  assert.deepEqual(await f.calls(), []);

  await f.saveIdentity("first@example.test");
  assert.deepEqual(await f.driver.quota!({ ...context, quotaPrintOnly: true }), {
    windows: [],
    error: "agy_verification_required",
    signIn: "kept",
  });
  assert.deepEqual(reported, ["expired", "expired", "kept"]);
});

test(
  "agy production Worker: isolated mid-turn compact preserves live tool lease and post-compact tail recovers cleanly",
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t, "antigravity-cli");
    const tools = [
      {
        name: "lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const mainSessionKey = JSON.stringify(["fixture-workspace", null, "sess-compact-main"]);
    const compactSessionKey = JSON.stringify([
      "fixture-workspace",
      null,
      "sess-compact-main",
      "lane",
      "compact",
    ]);
    const sharedSystem = "Shared LCode system prompt identical across main_turn and compact";
    const sharedOpening = { role: "user", content: "shared-opening-user-turn" };

    // 1. 主对话触发工具调用，建立活跃 MCP 续接租约（首条用户消息与后续 compact 完全一致）。
    const first = await f.driver.fetch(
      f.request(
        [
          sharedOpening,
          { role: "assistant", content: "Understood, inspecting now." },
          { role: "user", content: "fixture-tool" },
        ],
        {
          system: sharedSystem,
          tools,
          model: "antigravity-cli/gemini-fixture",
        },
      ),
      { ...f.context, requestSessionKey: mainSessionKey },
    );
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const call = answer.content.find((item) => item.type === "tool_use")!;
    assert.ok(call);
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);
    const oldPrompt = (await f.calls()).find((item) => item.method === "session/prompt")!;
    assert.ok(oldPrompt);

    // 2. mid_turn compact 携带完全相同的 system 与首条消息，但走独立 compact lane；
    // 不得触发 reclaimStaleTurn 杀掉主对话 Proc 或清空主对话工具租约。
    const compact = await f.driver.fetch(
      f.request(
        [sharedOpening, { role: "user", content: "Please summarize the conversation so far." }],
        {
          system: sharedSystem,
          model: "antigravity-cli/gemini-fixture",
        },
      ),
      { ...f.context, requestSessionKey: compactSessionKey },
    );
    assert.equal(compact.status, 200, await compact.clone().text());
    await compact.text();
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);

    // 3. 压缩提交后主对话携带 [summary, assistant(tool_use), user([tool_result, reminder])]；
    // 旧 Proc 因 history_mismatch 被干净释放，并在新 ACP 会话中正常完成（无 409）。
    const compactedMessages = [
      { role: "user", content: "This session is being continued from a previous conversation." },
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: call.id, content: "compacted-tool-result" },
          { type: "text", text: "<system-reminder>Post-compact reminder</system-reminder>" },
        ],
      },
    ];
    const postCompact = await f.driver.fetch(
      f.request(compactedMessages, {
        system: sharedSystem,
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      {
        ...f.context,
        requestSessionKey: mainSessionKey,
        allowDetachedToolContinuation: true,
      },
    );
    assert.equal(postCompact.status, 200, await postCompact.clone().text());
    assert.match(await postCompact.text(), /Fixture nonempty answer/);
    const until = Date.now() + 6000;
    while (true) {
      try {
        process.kill(oldPrompt.pid, 0);
      } catch {
        break;
      }
      assert.ok(
        Date.now() < until,
        "superseded pre-compact ACP process must exit after history_mismatch",
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    // 4. 冷恢复 / 空租约场景：未声明 allowDetachedToolContinuation 仍拒绝 409，
    // 声明 allowDetachedToolContinuation=true 后可按自洽 preserved_tail 重建新会话返回 200。
    await f.restart();
    assert.equal(f.driver.hasActiveToolContinuation?.(), false);
    const coldRejected = await f.driver.fetch(
      f.request(compactedMessages, {
        system: sharedSystem,
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      { ...f.context, requestSessionKey: mainSessionKey },
    );
    assert.equal(coldRejected.status, 409);
    assert.equal(
      ((await coldRejected.json()) as { error: { code: string } }).error.code,
      "OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE",
    );
    const coldRecovered = await f.driver.fetch(
      f.request(compactedMessages, {
        system: sharedSystem,
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      {
        ...f.context,
        requestSessionKey: mainSessionKey,
        allowDetachedToolContinuation: true,
      },
    );
    assert.equal(coldRecovered.status, 200, await coldRecovered.clone().text());
    assert.match(await coldRecovered.text(), /Fixture nonempty answer/);
  },
);

test(
  "agy production Worker: output timeout after continueWith reports OAUTH_AGY_TURN_OUTPUT_TIMEOUT and recovers via detached continuation",
  { timeout: 30000 },
  async (t) => {
    const previousTurnTimeout = process.env.AGY_BRIDGE_TURN_TIMEOUT_MS;
    process.env.AGY_BRIDGE_TURN_TIMEOUT_MS = "1200";
    t.after(() => {
      if (previousTurnTimeout === undefined) delete process.env.AGY_BRIDGE_TURN_TIMEOUT_MS;
      else process.env.AGY_BRIDGE_TURN_TIMEOUT_MS = previousTurnTimeout;
    });
    const f = await setup(t, "antigravity-cli");
    const tools = [
      {
        name: "lookup",
        input_schema: { type: "object", properties: { value: { type: "integer" } } },
      },
    ];
    const sessionKey = JSON.stringify(["fixture-workspace", null, "sess-timeout-recovery"]);
    const diagnostics: Array<{
      reason: string;
      allowDetachedToolContinuation?: boolean;
      hasTrailingNonToolResultBlock?: boolean;
    }> = [];
    const offDiag = f.driver.onToolContinuationDiagnostic?.((item) =>
      diagnostics.push({
        reason: item.reason,
        allowDetachedToolContinuation: item.allowDetachedToolContinuation,
        hasTrailingNonToolResultBlock: item.hasTrailingNonToolResultBlock,
      }),
    );
    t.after(() => offDiag?.());

    // 1. 触发工具调用，建立活跃 MCP 租约。
    const first = await f.driver.fetch(
      f.request([{ role: "user", content: "fixture-hang-after-tool-result" }], {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      { ...f.context, requestSessionKey: sessionKey },
    );
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as { content: { type: string; id: string }[] };
    const call = answer.content.find((item) => item.type === "tool_use")!;
    assert.ok(call);
    assert.equal(f.driver.hasActiveToolContinuation?.(), true);

    // 2. 首次续接提交 tool_result：continueWith 清空租约，随后 agy 输出卡死触发 TURN_TIMEOUT_MS；
    // SSE 必须透传固定类型 OAUTH_AGY_TURN_OUTPUT_TIMEOUT 供 Adapter/Core 识别为可重试超时。
    const continuationMessages = [
      { role: "user", content: "fixture-hang-after-tool-result" },
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: call.id, content: "fixture-hang-tool-output" },
        ],
      },
    ];
    const timedOutStream = await f.driver.fetch(
      f.request(continuationMessages, {
        stream: true,
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      { ...f.context, requestSessionKey: sessionKey },
    );
    assert.equal(timedOutStream.status, 200);
    const ssePayload = await timedOutStream.text();
    assert.match(ssePayload, /Partial output before stall/);
    assert.match(ssePayload, /"type":"OAUTH_AGY_TURN_OUTPUT_TIMEOUT"/);
    assert.match(ssePayload, /"code":"OAUTH_AGY_TURN_OUTPUT_TIMEOUT"/);
    assert.equal(f.driver.hasActiveToolContinuation?.(), false);

    // 3. 未声明 allowDetachedToolContinuation 的普通请求仍 fail-closed 409（携带脱敏诊断）。
    const rejected = await f.driver.fetch(
      f.request(continuationMessages, {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      { ...f.context, requestSessionKey: sessionKey },
    );
    assert.equal(rejected.status, 409);
    assert.deepEqual(diagnostics, [
      {
        reason: "lease-empty",
        allowDetachedToolContinuation: false,
        hasTrailingNonToolResultBlock: false,
      },
    ]);

    // 4. Core streamRecovery / Adapter retry 声明 allowDetachedToolContinuation=true 后，
    // 基于自洽历史重建新 ACP 会话并返回 HTTP 200，不再陷入 409。
    const recovered = await f.driver.fetch(
      f.request(continuationMessages, {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      {
        ...f.context,
        requestSessionKey: sessionKey,
        allowDetachedToolContinuation: true,
      },
    );
    assert.equal(recovered.status, 200, await recovered.clone().text());
    assert.match(await recovered.text(), /Fixture nonempty answer/);

    // 5. 上轮停在 tool_result（无活跃租约）后发起新 Turn（tool_result 与新 user 文本合并在同一末尾 user 块），
    // 声明 allowDetachedToolContinuation=true 可正常重建返回 HTTP 200。
    const newTurnAfterHistoricalTool = [
      { role: "user", content: "fixture-hang-after-tool-result" },
      { role: "assistant", content: answer.content },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: call.id, content: "fixture-hang-tool-output" },
          { type: "text", text: "follow-up question in a brand new turn" },
        ],
      },
    ];
    const newTurnOk = await f.driver.fetch(
      f.request(newTurnAfterHistoricalTool, {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      {
        ...f.context,
        requestSessionKey: sessionKey,
        allowDetachedToolContinuation: true,
      },
    );
    assert.equal(newTurnOk.status, 200, await newTurnOk.clone().text());
    assert.match(await newTurnOk.text(), /Fixture nonempty answer/);

    // 6. 尾部携带 mid-conversation-system 提醒（如 Project memory recall / TodoWrite 提醒）且租约已空时：
    // 未放行仍严格 fail-closed 409（标记 hasTrailingNonToolResultBlock=true），放行后正常重建返回 HTTP 200。
    const withTrailingSystem = [
      ...newTurnAfterHistoricalTool,
      { role: "system", content: [{ type: "text", text: "Project memory recall" }] },
    ];
    const systemRejected = await f.driver.fetch(
      f.request(withTrailingSystem, {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      { ...f.context, requestSessionKey: sessionKey },
    );
    assert.equal(systemRejected.status, 409);
    assert.deepEqual(diagnostics.at(-1), {
      reason: "lease-empty",
      allowDetachedToolContinuation: false,
      hasTrailingNonToolResultBlock: true,
    });
    const systemRecovered = await f.driver.fetch(
      f.request(withTrailingSystem, {
        tools,
        model: "antigravity-cli/gemini-fixture",
      }),
      {
        ...f.context,
        requestSessionKey: sessionKey,
        allowDetachedToolContinuation: true,
      },
    );
    assert.equal(systemRecovered.status, 200, await systemRecovered.clone().text());
    assert.match(await systemRecovered.text(), /Fixture nonempty answer/);
  },
);

test(
  "agy production Worker: background quota uses direct HTTP without spawning /usage and recovers immediately after transient failure",
  { timeout: 25000 },
  async (t) => {
    let quotaMode: "ok" | "transient-503" | "unauthorized-then-ok" | "disabled-403" = "ok";
    let loadCodeAssistCalls = 0;
    let tokenRefreshCalls = 0;
    const server = createServer((req, res) => {
      const path = req.url ?? "";
      if (path === "/token") {
        tokenRefreshCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "refreshed-fixture-token" }));
        return;
      }
      if (path === "/v1internal:loadCodeAssist") {
        loadCodeAssistCalls += 1;
        if (quotaMode === "transient-503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "temporary backend error" } }));
          return;
        }
        if (quotaMode === "disabled-403") {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                status: "PERMISSION_DENIED",
                message:
                  "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
              },
            }),
          );
          return;
        }
        if (
          quotaMode === "unauthorized-then-ok" &&
          req.headers.authorization === "Bearer fixture"
        ) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "token revoked early" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ cloudaicompanionProject: "fixture-project" }));
        return;
      }
      if (path === "/v1internal:retrieveUserQuotaSummary") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            groups: [
              {
                displayName: "Gemini",
                buckets: [
                  {
                    bucketId: "5h",
                    displayName: "5 hours",
                    remainingFraction: 0.8,
                    resetTime: "2030-01-01T00:00:00Z",
                  },
                ],
              },
              {
                displayName: "Claude and GPT models",
                buckets: [{ bucketId: "5h", remainingFraction: 0 }],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;

    const f = await setup(t, "antigravity-cli", undefined, origin);
    const reported: string[] = [];
    const context: AuthDriverContext = {
      ...f.context,
      reportSignIn: async (status) => {
        reported.push(status);
      },
    };

    // 1. 后台读取（quotaPrintOnly=false）直接走纯 HTTP，不调用假 CLI 的 /usage（假 CLI /usage 恒报错）。
    const first = (await f.driver.quota!({ ...context, quotaPrintOnly: false })) as {
      windows: Array<{
        name: string;
        used?: number;
        pool?: string;
        aside?: boolean;
        models?: string[];
      }>;
      error?: string;
    };
    assert.equal(first.error, undefined);
    // 没有模型映射时，Host 依靠 pool 和 aside 识别分组读数，避免单组耗尽误拦其他模型。
    assert.deepEqual(
      first.windows.map(({ name, pool, used, aside, models }) => [name, pool, used, aside, models]),
      [
        ["5 hours", "Gemini", 20, true, undefined],
        ["5 hours", "Claude & GPT", 100, true, undefined],
      ],
    );
    assert.equal(loadCodeAssistCalls, 1);

    // 2. 瞬态 503 失败后即使夹杂一次失败的 printOnly=true 手动刷新，后台下一次读取也不受 60s/120s held 阻挡，立即恢复。
    quotaMode = "transient-503";
    const transientErr = (await f.driver.quota!({ ...context, quotaPrintOnly: false })) as {
      error?: string;
      signIn?: string;
    };
    assert.ok(transientErr.error);
    assert.equal(transientErr.signIn, "kept");

    await writeFile(join(f.root, "usage-disabled"), "1");
    const manualErr = (await f.driver.quota!({ ...context, quotaPrintOnly: true })) as {
      error?: string;
      signIn?: string;
    };
    assert.equal(manualErr.error, "agy_account_disabled");
    assert.equal(manualErr.signIn, "kept");

    quotaMode = "ok";
    const recovered = (await f.driver.quota!({ ...context, quotaPrintOnly: false })) as {
      windows: Array<{ name: string; used?: number }>;
      error?: string;
    };
    assert.equal(recovered.error, undefined);
    assert.ok(recovered.windows.some((window) => window.name === "5 hours" && window.used === 20));

    // 3. 本地未过期 token 遇到 401 时，自动刷新一次并重试成功。
    quotaMode = "unauthorized-then-ok";
    const refreshed = (await f.driver.quota!({ ...context, quotaPrintOnly: false })) as {
      windows: Array<{ name: string; used?: number }>;
      error?: string;
    };
    assert.equal(refreshed.error, undefined);
    assert.ok(refreshed.windows.some((window) => window.name === "5 hours" && window.used === 20));
    assert.equal(tokenRefreshCalls, 1);

    // 4. 后台直连遇到 403 停用仍投影为 agy_account_disabled 且不上报 expired。
    quotaMode = "disabled-403";
    const disabled = (await f.driver.quota!({ ...context, quotaPrintOnly: false })) as {
      error?: string;
      signIn?: string;
    };
    assert.equal(disabled.error, "agy_account_disabled");
    assert.equal(disabled.signIn, "kept");
    assert.ok(!reported.includes("expired"));
  },
);
