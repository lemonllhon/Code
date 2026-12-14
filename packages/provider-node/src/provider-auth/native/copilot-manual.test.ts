import assert from "node:assert/strict";
import test from "node:test";
import { CopilotAuthDriver } from "./copilot.js";
import { autoRequest } from "./copilot-auto-request.js";
import type { AuthGrant } from "../driver.js";

const cases = [
  ["claude-opus-4.8", "/v1/messages"],
  ["claude-fable-5.1", "/v1/messages"],
  ["gemini-3.7-flash", "/chat/completions"],
  ["gemini-4-argon", "/chat/completions"],
  ["gpt-6.1-sol", "/responses"],
  ["mai-code-2-flash", "/responses"],
] as const;
for (const [model, path] of cases)
  test(`${model} cold account honors catalog endpoint and activates policy without replacing identity`, async () => {
    const calls: Request[] = [];
    let enabled = false;
    let grant: AuthGrant = {
      type: "oauth",
      access: "fixture",
      sessionToken: "session",
      sessionExpires: Date.now() + 3600_000,
    };
    const driver = new CopilotAuthDriver(async (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      const url = new URL(request.url);
      if (url.pathname === "/models")
        return Response.json({
          data: [
            {
              id: model,
              ...(model === "mai-code-2-flash" ? { vendor: "Experimental" } : {}),
              model_picker_enabled: true,
              supported_endpoints: [path],
              policy: { state: "disabled", terms: "Enable" },
              capabilities: { type: "chat" },
            },
          ],
        });
      if (url.pathname.endsWith("/policy")) {
        enabled = true;
        return new Response(null, { status: 204 });
      }
      assert.equal(url.pathname, path);
      assert.equal(enabled, true);
      assert.equal(request.headers.get("x-github-api-version"), "2026-01-09");
      assert.equal(((await request.json()) as { model: string }).model, model);
      return Response.json({ id: "ok" });
    });
    const context = {
      read: async () => grant,
      write: async (value: AuthGrant) => {
        grant = value;
      },
    };
    try {
      const response = await driver.fetch(
        new Request(`https://api.githubcopilot.com${path}`, {
          method: "POST",
          body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
        }),
        context,
      );
      assert.equal(response.status, 200);
      assert.equal(calls.filter((r) => new URL(r.url).pathname === path).length, 1);
    } finally {
      driver.dispose();
    }
  });

test("an account refusal preserves model identity, records the refusal and explains its scope", async () => {
  let offline = false;
  let grant: AuthGrant = {
    type: "oauth",
    access: "fixture",
    sessionToken: "session",
    sessionExpires: Date.now() + 3600_000,
  };
  const driver = new CopilotAuthDriver(async (input) => {
    if (offline) throw new Error("fixture catalog offline");
    return new URL(String(input)).pathname === "/models"
      ? Response.json({
          data: [
            { id: "claude-opus-4.8", model_picker_enabled: true, capabilities: { type: "chat" } },
          ],
        })
      : Response.json(
          {
            error: {
              code: "model_not_supported",
              message: "The requested model is not supported.",
            },
          },
          { status: 400 },
        );
  });
  const context = {
    read: async () => grant,
    write: async (v: AuthGrant) => {
      grant = v;
    },
  };
  try {
    const response = await driver.fetch(
      new Request("https://api.githubcopilot.com/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "claude-opus-4.8", messages: [] }),
      }),
      context,
    );
    assert.equal(response.headers.get("x-zcode-model-refused"), "true");
    assert.match(
      ((await response.json()) as { error: { message: string } }).error.message,
      /this account cannot currently call it/,
    );
    assert.equal(
      (await driver.models(context)).some((m) => m.id === "claude-opus-4.8"),
      false,
    );
    offline = true;
    await assert.rejects(driver.modelCatalog(context), /offline/);
    offline = false;
    assert.equal(
      (await driver.models(context)).some((m) => m.id === "claude-opus-4.8"),
      false,
    );
    assert.equal(
      (await driver.modelCatalog(context)).models.some((m) => m.id === "claude-opus-4.8"),
      true,
    );
  } finally {
    driver.dispose();
  }
});

test("Copilot models honor the current account plan including education SKU precedence", async () => {
  for (const [plan, sku, allowed] of [
    ["individual", "", false],
    ["individual_pro", "", true],
    ["individual_pro", "free_educational_quota", false],
    ["unknown", "", true],
  ] as const) {
    const driver = new CopilotAuthDriver(async (input) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (path === "/copilot_internal/user")
        return Response.json({ copilot_plan: plan, access_type_sku: sku });
      assert.equal(path, "/models");
      return Response.json({
        data: [
          {
            id: "restricted",
            capabilities: { type: "chat" },
            model_picker_enabled: true,
            billing: { restricted_to: ["pro_plus"] },
          },
        ],
      });
    });
    const grant: AuthGrant = {
      type: "oauth",
      access: "fixture",
      sessionToken: "fixture",
      sessionExpires: Date.now() + 3600000,
    };
    try {
      const models = await driver.models({ read: async () => grant, write: async () => {} });
      assert.equal(
        models.some((m) => m.id === "restricted"),
        allowed,
      );
    } finally {
      driver.dispose();
    }
  }
});

test("Copilot /responses derives stable prompt_cache_key from Host requestSessionKey without touching other protocols", async () => {
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  let grant: AuthGrant = {
    type: "oauth",
    access: "fixture",
    sessionToken: "session",
    sessionExpires: Date.now() + 3600_000,
  };
  const driver = new CopilotAuthDriver(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/models") {
      return Response.json({
        data: [
          {
            id: "gpt-6.1-sol",
            model_picker_enabled: true,
            supported_endpoints: ["/responses"],
            capabilities: { type: "chat" },
          },
          {
            id: "claude-opus-4.8",
            model_picker_enabled: true,
            supported_endpoints: ["/v1/messages"],
            capabilities: { type: "chat" },
          },
          {
            id: "gemini-4-argon",
            model_picker_enabled: true,
            supported_endpoints: ["/chat/completions"],
            capabilities: { type: "chat" },
          },
        ],
      });
    }
    seen.push({ path: url.pathname, body: (await request.json()) as Record<string, unknown> });
    return Response.json({ id: "ok" });
  });
  const baseContext = {
    read: async () => grant,
    write: async (value: AuthGrant) => {
      grant = value;
    },
  };
  try {
    await driver.fetch(
      new Request("https://api.githubcopilot.com/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.1-sol", input: "turn 1" }),
      }),
      { ...baseContext, requestSessionKey: "sess-a" },
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.1-sol", input: "turn 2" }),
      }),
      { ...baseContext, requestSessionKey: "sess-a" },
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.1-sol", input: "other session" }),
      }),
      { ...baseContext, requestSessionKey: "sess-b" },
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/responses", {
        method: "POST",
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          input: "explicit key",
          prompt_cache_key: "explicit-cache-key",
        }),
      }),
      { ...baseContext, requestSessionKey: "sess-a" },
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.1-sol", input: "no session key" }),
      }),
      baseContext,
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-4-argon",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      { ...baseContext, requestSessionKey: "sess-a" },
    );
    await driver.fetch(
      new Request("https://api.githubcopilot.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "claude-opus-4.8",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      { ...baseContext, requestSessionKey: "sess-a" },
    );
  } finally {
    driver.dispose();
  }

  const firstKey = seen[0]?.body.prompt_cache_key;
  assert.equal(typeof firstKey, "string");
  assert.equal(String(firstKey).length, 64);
  assert.equal(firstKey, seen[1]?.body.prompt_cache_key);
  assert.notEqual(firstKey, seen[2]?.body.prompt_cache_key);
  assert.equal(seen[3]?.body.prompt_cache_key, "explicit-cache-key");
  assert.equal("prompt_cache_key" in (seen[4]?.body ?? {}), false);
  assert.equal("prompt_cache_key" in (seen[5]?.body ?? {}), false);
  assert.equal("prompt_cache_key" in (seen[6]?.body ?? {}), false);

  const autoResponsesA = autoRequest(
    { messages: [{ role: "user", content: "hi" }] },
    "gpt-6.1-sol",
    "openai-responses",
    "sess-a",
  );
  const autoResponsesB = autoRequest(
    { messages: [{ role: "user", content: "hi" }] },
    "gpt-6.1-sol",
    "openai-responses",
    "sess-b",
  );
  const autoChat = autoRequest(
    { messages: [{ role: "user", content: "hi" }] },
    "gemini-4-argon",
    "openai-chat-completions",
    "sess-a",
  );
  const autoMessages = autoRequest(
    { messages: [{ role: "user", content: "hi" }] },
    "claude-opus-4.8",
    "anthropic-messages",
    "sess-a",
  );
  assert.equal(autoResponsesA.body.prompt_cache_key, seen[0]?.body.prompt_cache_key);
  assert.notEqual(autoResponsesA.body.prompt_cache_key, autoResponsesB.body.prompt_cache_key);
  assert.equal("prompt_cache_key" in autoChat.body, false);
  assert.equal("prompt_cache_key" in autoMessages.body, false);
});
