import assert from "node:assert/strict";
import test from "node:test";
import { GoogleAuthDriver } from "./google.js";
import { GoogleModels } from "./google-models.js";
import { googleMetadata } from "./google-capabilities.js";
import { geminiRequest } from "./google-wire.js";
import { record } from "./common.js";
import type { AuthGrant } from "../driver.js";
import { createAuthModelOptionSpecs } from "../model-options.js";

const grant: AuthGrant = {
  type: "oauth",
  access: "fixture-access",
  refresh: "fixture-refresh",
  expires: Date.now() + 3600000,
  projectId: "fixture-project",
  projectReady: true,
};
const context = { read: async () => grant, write: async () => {} };

test("Antigravity discovers one public version for concurrent catalogs and the actual inference request", async () => {
  let manifests = 0;
  const posts: { method: string; agent: string | null; model?: unknown }[] = [];
  const driver = new GoogleAuthDriver("antigravity", async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.pathname.endsWith(".yml")) {
      manifests++;
      assert.equal(headers.has("authorization"), false);
      return new Response("version: '2.29.7'\nfiles: []\n");
    }
    if (url.hostname === "models.dev") return Response.json({});
    const body = JSON.parse(String(init?.body));
    posts.push({ method: url.pathname, agent: headers.get("user-agent"), model: body.model });
    if (url.pathname.endsWith("fetchAvailableModels"))
      return Response.json({
        models: headers.get("user-agent")?.includes("/2.29.7 ")
          ? {
              "gemini-3.8-flash-low": { displayName: "Gemini 3.8 Flash (Low)" },
              "gemini-3.8-flash-high": { displayName: "Gemini 3.8 Flash (High)" },
            }
          : {},
      });
    return Response.json({ response: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } });
  });
  try {
    const catalogs = await Promise.all([driver.models(context), driver.models(context)]);
    assert.equal(manifests, 1);
    assert.equal(catalogs[0]?.[0]?.id, "gemini-3.8-flash");
    const response = await driver.fetch(
      new Request("https://daily-cloudcode-pa.googleapis.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.8-flash",
          messages: [{ role: "user", content: "fixture" }],
          thinking: { type: "adaptive" },
          output_config: { effort: "low" },
        }),
      }),
      context,
    );
    await response.text();
    assert.equal(manifests, 1);
    assert.ok(posts.every((p) => p.agent?.startsWith("antigravity/hub/2.29.7 ")));
    assert.equal(posts.filter((p) => p.method.endsWith("streamGenerateContent")).length, 1);
    assert.equal(posts.at(-1)?.model, "gemini-3.8-flash-low");
  } finally {
    await driver.dispose();
  }
});

test("Antigravity corrects conflicting vendor names while retaining wire IDs, limits and unknown names", async () => {
  const raw = {
    "gemini-2.5-flash": {
      displayName: "Gemini 3.5 Flash Lite",
      model: "MODEL_GOOGLE_GEMINI_2_5_FLASH",
      maxTokens: 250000,
      supportsImages: false,
    },
    "gemini-2.5-flash-lite": { displayName: "Gemini 3.5 Flash Lite" },
    "gemini-3.5-flash-lite": { displayName: "Gemini 3.5 Flash Lite" },
    "future-custom": { displayName: "Future Branded Model" },
    disabled: { displayName: "Disabled", disabled: true },
  };
  const catalog = new GoogleModels(
    "antigravity",
    async () => ({ models: raw }),
    async () =>
      Response.json({
        google: {
          models: {
            "gemini-2.5-flash": {
              name: "Gemini 2.5 Flash",
              limit: { context: 1000000 },
              modalities: { input: ["text", "image", "audio", "video", "pdf"] },
            },
          },
        },
      }),
  );
  const models = await catalog.models(grant, new AbortController().signal);
  assert.equal(models.find((m) => m.id === "gemini-2.5-flash")?.name, "Gemini 2.5 Flash");
  assert.equal(models.find((m) => m.id === "gemini-2.5-flash-lite")?.name, "Gemini 2.5 Flash Lite");
  assert.equal(models.find((m) => m.id === "gemini-3.5-flash-lite")?.name, "Gemini 3.5 Flash Lite");
  assert.equal(models.find((m) => m.id === "future-custom")?.name, "Future Branded Model");
  assert.equal(models.find((m) => m.id === "gemini-2.5-flash")?.contextWindow, 250000);
  assert.equal(models.find((m) => m.id === "gemini-2.5-flash")?.images, false);
  assert.deepEqual(models.find((m) => m.id === "gemini-2.5-flash")?.inputModalities, ["text"]);
  assert.equal(
    models.some((m) => m.id === "disabled"),
    false,
  );
});

test("Antigravity fixed-reasoning models do not advertise ineffective controls", () => {
  const gpt = googleMetadata("gpt-oss-120b-medium", "antigravity", {});
  assert.equal(gpt.reasoning, true);
  assert.deepEqual(gpt.reasoningVariants, []);
  assert.deepEqual(
    createAuthModelOptionSpecs({
      ...gpt,
      id: "gpt-oss-120b-medium",
      name: "GPT-OSS",
      protocol: "anthropic-messages",
      baseURL: "https://fixture.invalid/v1",
    }).reasoningLevel.values,
    ["default"],
  );
  const sonnet = googleMetadata("claude-sonnet-4-6", "antigravity", {
    anthropic: {
      models: {
        "claude-sonnet-4-6": {
          reasoning: true,
          reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }],
        },
      },
    },
  });
  assert.equal(sonnet.reasoning, true);
  assert.deepEqual(sonnet.reasoningVariants, []);
  for (const model of ["gpt-oss-120b-medium", "claude-sonnet-4-6"])
    assert.equal(
      record(
        geminiRequest({ model, thinking: { type: "adaptive" }, output_config: { effort: "high" } })
          .generationConfig,
      ).thinkingConfig,
      undefined,
    );
});

for (const model of [
  "gemini-3-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-image",
])
  test(`${model} publishes only valid levels and encodes its advertised minimal level`, () => {
    const capabilities = googleMetadata(model, "antigravity", {});
    assert.deepEqual(
      capabilities.reasoningVariants?.map((v) => v.id),
      model.includes("image") ? ["minimal", "high"] : ["minimal", "low", "medium", "high"],
    );
    const config = record(
      geminiRequest({ model, thinking: { type: "adaptive" }, output_config: { effort: "minimal" } })
        .generationConfig,
    );
    assert.equal(record(config.thinkingConfig).thinkingLevel, "minimal");
  });

test("Gemini 3.8 excludes minimal and image off uses a valid level", () => {
  assert.deepEqual(
    googleMetadata("gemini-3.8-flash", "antigravity", {}).reasoningVariants?.map((v) => v.id),
    ["low", "medium", "high"],
  );
  assert.equal(
    record(
      record(
        geminiRequest({
          model: "gemini-3.8-flash",
          thinking: { type: "adaptive" },
          output_config: { effort: "minimal" },
        }).generationConfig,
      ).thinkingConfig,
    ).thinkingLevel,
    "high",
  );
  assert.equal(
    record(
      record(
        geminiRequest({ model: "gemini-3.1-flash-image", thinking: { type: "disabled" } })
          .generationConfig,
      ).thinkingConfig,
    ).thinkingLevel,
    "high",
  );
});

test("Claude thinking budget fits the actual requested output instead of causing a vendor 400", () => {
  const build = (max_tokens: number) =>
    record(
      geminiRequest({
        model: "claude-opus-4-6-thinking",
        max_tokens,
        thinking: { type: "adaptive" },
        output_config: { effort: "max" },
      }).generationConfig,
    ).thinkingConfig;
  assert.equal(build(64), undefined);
  assert.equal(record(build(4096)).thinkingBudget, 4095);
  assert.equal(record(build(65536)).thinkingBudget, 32768);
});

test("newly enabled Gemini 4 uses level controls in the shared Google wire adapter", () => {
  const capabilities = googleMetadata("gemini-4-argon", "antigravity", {});
  assert.deepEqual(
    capabilities.reasoningVariants?.map((v) => v.id),
    ["low", "medium", "high"],
  );
  const config = record(
    record(
      geminiRequest({
        model: "gemini-4-argon",
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
      }).generationConfig,
    ).thinkingConfig,
  );
  assert.equal(config.thinkingLevel, "medium");
  assert.equal(config.thinkingBudget, undefined);
  assert.throws(
    () =>
      geminiRequest({
        model: "gemini-4-argon",
        thinking: { type: "enabled", budget_tokens: 8192 },
      }),
    /reasoning level/u,
  );
});
