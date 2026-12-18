import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { fixture, account } from "./backport-test-support.js";
import { readZCodeLocal } from "./zcode-local.mjs";
import { methodDetails } from "./method-details.mjs";
import { discoverCatalog } from "./catalog-operation.mjs";
import { PluginSingleAttempt } from "./single-attempt.ts";

function encrypted(text, seed) {
  const key = createHash("sha256").update(seed).digest();
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(text), cipher.final()]);
  return `enc:v1:${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

test("P05 Command Code 0.1.32 strips tools for Muse Responses when tool_choice is none and keeps CLI headers", async (t) => {
  const f = await fixture(t, "commandcode-plan", ({ path, headers }) => {
    if (path.endsWith("/responses"))
      return {
        json: {
          id: "resp_1",
          status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
        },
      };
    if (path.endsWith("/v1/generate"))
      return {
        headers: { "content-type": "application/x-ndjson" },
        text: '{"type":"text-delta","text":"hi"}\n{"type":"finish","finishReason":"stop"}\n',
      };
    if (
      headers["x-api-key"] === "cc-go-fixture" ||
      headers.authorization === "Bearer cc-go-fixture"
    )
      return { json: { success: true, data: { planId: "individual-go", status: "active" } } };
    return {
      json: { success: true, data: { planId: "individual-pro", status: "active" }, models: [] },
    };
  });
  const grant = {
    type: "api",
    key: "cc-token-fixture",
    metadata: { plan: "Pro" },
  };
  const res = await f.driver.fetch(
    new Request("https://api.commandcode.ai/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "meta/muse-spark-1.2",
        input: "hello",
        tool_choice: "none",
        tools: [{ type: "function", name: "read", parameters: { type: "object" } }],
      }),
    }),
    account(grant).context,
  );
  assert.equal(res.status, 200);
  await res.text();
  const sent = f.calls.find((c) => c.path.endsWith("/responses"));
  assert.ok(sent, "expected POST /responses");
  const body = JSON.parse(sent.body);
  assert.equal(body.tool_choice, "none");
  assert.equal("tools" in body, false);
  // Go 套餐路由到 /v1/generate 并携带 1.96.1 与 x-cli-surface: cli。
  const goGrant = {
    type: "api",
    key: "cc-go-fixture",
    metadata: { plan: "Go" },
  };
  const goRes = await f.driver.fetch(
    new Request("https://api.commandcode.ai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "minimax/minimax-m2.7",
        messages: [{ role: "user", content: "hi" }],
      }),
    }),
    account(goGrant).context,
  );
  assert.equal(goRes.status, 200);
  await goRes.text();
  const gen = f.calls.find((c) => c.path.endsWith("/v1/generate"));
  assert.ok(gen, "expected POST /v1/generate");
  assert.equal(gen.headers["x-command-code-version"], "1.96.1");
  assert.equal(gen.headers["x-cli-surface"], "cli");
});

test("P06 Cursor 0.2.88 preserves method indices 0..2, appends desktop sign-in at 3, passes refresh=true, and marks Free 403", async (t) => {
  const f = await fixture(t, "cursor", () => ({ json: {} }));
  const methods = await f.driver.methods();
  assert.equal(methods.length, 4);
  assert.match(methods[0].label, /browser/i);
  assert.match(methods[1].label, /cursor-agent/i);
  assert.match(methods[2].label, /api key/i);
  assert.match(methods[3].label, /desktop app/i);
  assert.equal(methods[3].kind, "local");
  assert.equal(
    methodDetails("cursor", 3, { type: "oauth", label: methods[3].label }).kind,
    "local",
  );

  const calls = [];
  await discoverCatalog({
    hooks: {
      provider: {
        models: async (_provider, opts) => {
          calls.push(opts);
          return {};
        },
      },
    },
    provider: { models: {} },
    scope: { controller: new AbortController() },
    channel: "cursor",
    currentGrant: async () => ({ type: "oauth", access: "tok" }),
    check: () => {},
    operation: "modelCatalog",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].refresh, true);

  const { errorResponse, statusOf } = await loadPatchedVendor("cursor/index.mjs", [
    "errorResponse",
    "statusOf",
  ]);
  const info = statusOf(429, "resource_exhausted", "model unavailable on free");
  assert.equal(info.status, 403);
  assert.equal(info.freePlanModelRefusal, true);
  const raw = errorResponse(info);
  assert.equal(raw.status, 403);
  assert.equal(raw.headers.get("x-lcode-cursor-model-refusal"), "true");

  const guard = new PluginSingleAttempt("cursor");
  guard.claim("POST", "/aiserver.v1.ChatService/StreamUnifiedChatWithTools");
  guard.observe(429, new Headers({ "retry-after": "30" }));
  const wrapped = guard.preserve(raw);
  assert.equal(wrapped.status, 403);
  assert.equal(wrapped.headers.get("x-lcode-cursor-model-refusal"), "true");
  await wrapped.text();
});

test("P07 ZCode switches to PAT on 404 or envelope code 404 copy retirement and marks PAT 404 gone", async (t) => {
  const {
    _internal: { located },
  } = await loadPatchedVendor("zcode/index.mjs");
  for (const copyReply of [
    () => Response.json({ msg: "Not Found" }, { status: 404 }),
    () => Response.json({ code: 404, msg: "接口不存在: /api_keys/copy/key-404" }, { status: 200 }),
  ]) {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (_url, init) => {
      calls++;
      if (init.method === "GET") return copyReply();
      return Response.json({
        code: 0,
        data: { enable: true, accessToken: "pat-after-404", expiresIn: 600 },
      });
    });
    const out = await located({
      site: "bigmodel",
      token: `login-${Math.random()}`,
      loc: {
        origin: "https://open.bigmodel.cn",
        org: "org-404",
        project: "proj-404",
        apiKeyId: `key-${Math.random()}`,
      },
    });
    assert.equal(out.key, "pat-after-404");
    assert.equal(calls, 2);
  }

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: 404, msg: "key deleted" }, { status: 200 }),
  );
  const gone = await located({
    site: "bigmodel",
    key: "",
    token: "login-gone",
    loc: {
      origin: "https://open.bigmodel.cn",
      org: "org-gone",
      project: "proj-gone",
      apiKeyId: "key-gone",
      pat: true,
    },
  });
  assert.equal(gone.key, "");
});

test("P07 ZCode rejects empty 200 success envelope on free/trial paths and reads ZCode 4.x zai_cn linked_bigmodel safely", async (t) => {
  const { emptyEnvelope } = await loadPatchedVendor("zcode/index.mjs", ["emptyEnvelope"]);
  const text = JSON.stringify({ code: "0", msg: "" });
  const emptyRes = new Response(text, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  const checked = emptyEnvelope(emptyRes, text);
  assert.ok(checked);
  assert.equal(checked.status, 400);
  assert.match(await checked.text(), /empty reply/i);

  const home = await mkdtemp(join(tmpdir(), "zcode-cn-linked-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const v2 = join(home, ".zcode", "v2");
  await mkdir(v2, { recursive: true });
  const seed = "test-zcode-seed-4x";
  const locKey =
    "project-key-location:v1:" +
    encodeURIComponent(
      JSON.stringify(["https://open.bigmodel.cn", "bigmodel", "cust-bm-1", null, 1]),
    );
  const locVal = encrypted(
    JSON.stringify({ organizationId: "org-cn", projectId: "proj-cn", apiKeyId: "key-cn" }),
    seed,
  );
  await writeFile(
    join(v2, "credentials.json"),
    JSON.stringify({
      "oauth:active_provider": encrypted("zai_cn", seed),
      "oauth:zai_cn:user_info": encrypted(
        JSON.stringify({ user_id: "uid-cn-1", email: "cn@example.invalid" }),
        seed,
      ),
      "oauth:linked_bigmodel": encrypted(
        JSON.stringify({
          userId: "uid-cn-1",
          customerId: "cust-bm-1",
          accessToken: "bm-linked-token",
        }),
        seed,
      ),
      [locKey]: locVal,
    }),
  );
  const matched = await readZCodeLocal("bigmodel", { home, seed });
  assert.equal(matched?.token, "bm-linked-token");
  assert.equal(matched?.userId, "cust-bm-1");
  assert.equal(matched?.user, "cn@example.invalid");
  assert.equal(matched?.loc?.apiKeyId, "key-cn");

  // userId 不匹配时绝不借用上一位用户的 linked_bigmodel 令牌。
  await writeFile(
    join(v2, "credentials.json"),
    JSON.stringify({
      "oauth:active_provider": encrypted("zai_cn", seed),
      "oauth:zai_cn:user_info": encrypted(
        JSON.stringify({ user_id: "uid-cn-2", email: "other@example.invalid" }),
        seed,
      ),
      "oauth:linked_bigmodel": encrypted(
        JSON.stringify({
          userId: "uid-cn-1",
          customerId: "cust-bm-1",
          accessToken: "stale-user-token",
        }),
        seed,
      ),
      [locKey]: locVal,
    }),
  );
  const mismatched = await readZCodeLocal("bigmodel", { home, seed });
  assert.equal(mismatched, null);
});

test("P08 WorkBuddy enables workbuddy-ai check-in, normalizes Chat attachments, filters pure DSML cutoffs, and merges enterprise models", async (t) => {
  const wbFixture = await fixture(t, "workbuddy-ai", () => ({ json: {} }));
  assert.equal(typeof wbFixture.driver.checkin, "function");

  const {
    normalizeParts,
    undsml,
    _internal: { SITES },
  } = await loadPatchedVendor("workbuddy/index.mjs", ["normalizeParts", "undsml"]);
  const chatMessages = [
    {
      role: "user",
      content: [
        { type: "text", text: "read this" },
        {
          type: "file",
          file: {
            filename: "note.md",
            mime_type: "text/markdown",
            file_data: `data:text/markdown;base64,${Buffer.from("# hello", "utf8").toString("base64")}`,
          },
        },
        {
          type: "document",
          title: "spec.pdf",
          source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQ=" },
        },
        { type: "input_audio", input_audio: { format: "wav", data: "UklGRg==" } },
      ],
    },
  ];
  assert.equal(normalizeParts(chatMessages), true);
  assert.equal(chatMessages[0].content[1].type, "text");
  assert.match(chatMessages[0].content[1].text, /\[file: note\.md\]\n# hello/);
  assert.equal(chatMessages[0].content[2].type, "text");
  assert.match(chatMessages[0].content[2].text, /\[attachment: spec\.pdf, application\/pdf/);
  assert.equal(chatMessages[0].content[3].type, "text");
  assert.match(chatMessages[0].content[3].text, /\[attachment: audio, wav/);

  // 纯 DSML 闭合标签 JSON 回复转 502 cut-short 错误；正文提及标签不误伤。
  const pureDsmlJson = new Response(
    JSON.stringify({
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: " </｜DSML｜invoke>\n</｜DSML｜function_calls>" },
          finish_reason: "stop",
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const cutJson = await undsml(pureDsmlJson, SITES["workbuddy-ai"]);
  assert.equal(cutJson.status, 502);
  assert.match(await cutJson.text(), /cut short/);

  const proseDsmlJson = new Response(
    JSON.stringify({
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Example tag: </｜DSML｜invoke> in docs." },
          finish_reason: "stop",
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const keptJson = await undsml(proseDsmlJson, SITES["workbuddy-ai"]);
  assert.equal(keptJson.status, 200);
  assert.match(await keptJson.text(), /Example tag:/);

  // SSE 流中仅返回闭合标签后直接 [DONE] 也必须转为 502 error 帧，不泄漏原始标签。
  const sseBody =
    'data: {"choices":[{"index":0,"delta":{"content":"</｜DSML｜invoke>"},"finish_reason":null}]}\n\n' +
    "data: [DONE]\n\n";
  const sseRes = new Response(sseBody, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
  const cutSse = await undsml(sseRes, SITES["workbuddy-ai"]);
  const sseText = await cutSse.text();
  assert.match(sseText, /"status":502/);
  assert.doesNotMatch(sseText, /DSML/);

  // 企业账号合并 console/enterprises/<id>/config/models 的 custom:* 模型，且失败时保留基础套餐模型。
  const { liveModels } = await loadPatchedVendor("workbuddy/index.mjs", ["liveModels"]);
  let enterpriseOk = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.includes("/console/enterprises/ent-42/config/models")) {
      if (!enterpriseOk) return new Response("boom", { status: 500 });
      return Response.json({
        code: 0,
        data: [
          {
            id: "custom:team/internal|team-m1",
            name: "Team M1",
            maxInputTokens: 200000,
            maxOutputTokens: 32000,
          },
          { id: "non-custom-ignored", name: "Ignored" },
        ],
      });
    }
    return Response.json({
      code: 0,
      data: {
        agents: [{ name: "cli", models: ["glm-5.4"] }],
        models: [
          { id: "glm-5.4", name: "GLM-5.4", maxInputTokens: 128000, maxOutputTokens: 16384 },
        ],
      },
    });
  });
  const entAccount = {
    type: "oauth",
    access: "tok",
    uid: "u1",
    enterpriseId: "ent-42",
    expires: Date.now() + 3600_000,
  };
  const merged = await liveModels(SITES.workbuddy, entAccount);
  assert.deepEqual(
    merged.map((m) => m.id),
    ["glm-5.4", "custom:team/internal|team-m1"],
  );
  enterpriseOk = false;
  const fallback = await liveModels(SITES.workbuddy, entAccount);
  assert.deepEqual(
    fallback.map((m) => m.id),
    ["glm-5.4"],
  );
});
