import assert from "node:assert/strict";
import test from "node:test";
import type { ModelSelectionView } from "@lcode/services";
import {
  resolveComposerModelEmphasis,
  resolveComposerModelEmphasisState,
} from "./composerModelEmphasis.js";

function catalog(ids: string[], levels = ["disabled", "low", "high"]) {
  return {
    revision: 1,
    providers: [
      {
        providerId: "fixture",
        models: ids.map((modelId) => ({
          modelId,
          config: { enabled: true, optionSpecs: { reasoningLevel: { values: levels } } },
        })),
      },
    ],
  } as unknown as ModelSelectionView;
}

function selection(modelId = "custom-model", reasoningLevel = "low", providerId = "fixture") {
  return { providerId, modelId, options: { reasoningLevel, speed: "fast" } };
}

test("未知模型的每档映射独立视觉层级，目录末档为 peak 且不修改选择", () => {
  const view = catalog(["custom-model"], ["off", "economy", "deep"]);
  const chosen = selection("custom-model", "deep");
  const before = JSON.stringify({ view, chosen });
  assert.deepEqual(resolveComposerModelEmphasisState(chosen, view), { strength: 1, tier: "peak" });
  assert.deepEqual(resolveComposerModelEmphasisState(selection("custom-model", "economy"), view), {
    strength: 0.28,
    tier: "low",
  });
  assert.deepEqual(resolveComposerModelEmphasisState(selection("custom-model", "off"), view), {
    strength: 0,
    tier: "off",
  });
  assert.equal(JSON.stringify({ view, chosen }), before);
});

test("关闭档静默为 off(0)，二档开关开启态为 medium(0.56)，空/非法/单固定档保留 low(0.28)", () => {
  for (const offValue of ["disabled", "off", "none", "false"]) {
    assert.deepEqual(
      resolveComposerModelEmphasisState(
        selection("custom-model", offValue),
        catalog(["custom-model"]),
      ),
      { strength: 0, tier: "off" },
    );
  }
  for (const value of ["", "missing"]) {
    assert.deepEqual(
      resolveComposerModelEmphasisState(
        selection("custom-model", value),
        catalog(["custom-model"]),
      ),
      { strength: 0.28, tier: "low" },
    );
  }
  assert.deepEqual(
    resolveComposerModelEmphasisState(
      selection("custom-model", "enabled"),
      catalog(["custom-model"], ["off", "enabled"]),
    ),
    { strength: 0.56, tier: "medium" },
  );
  assert.deepEqual(
    resolveComposerModelEmphasisState(
      selection("custom-model", "enabled"),
      catalog(["custom-model"], ["enabled"]),
    ),
    { strength: 0.28, tier: "low" },
  );
});

test("目录、模型或供应商不匹配时不强调，禁用模型也不触发", () => {
  const chosen = selection("custom-model", "high");
  assert.equal(resolveComposerModelEmphasis(chosen, null), 0);
  assert.equal(resolveComposerModelEmphasis(null, catalog(["custom-model"])), 0);
  assert.equal(resolveComposerModelEmphasis(chosen, catalog(["other"])), 0);
  assert.equal(
    resolveComposerModelEmphasis(
      selection("custom-model", "high", "other"),
      catalog(["custom-model"]),
    ),
    0,
  );
  const view = catalog(["custom-model"]);
  const disabled = {
    ...view,
    providers: [
      {
        ...view.providers[0]!,
        models: [
          {
            ...view.providers[0]!.models[0]!,
            config: { ...view.providers[0]!.models[0]!.config, enabled: false },
          },
        ],
      },
    ],
  };
  assert.equal(resolveComposerModelEmphasis(chosen, disabled), 0);
});

test("不同版本、系列与轻量模型全部显示特效，不再猜测旗舰准入", () => {
  const cases = [
    ["gpt-6.1-sol", ["gpt-6-luna", "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-mini"]],
    ["gpt-6-astra", ["gpt-6-sol", "gpt-6-astra", "gpt-5.6-pro"]],
    ["claude-fable-5-1", ["claude-opus-5", "claude-fable-5-1", "claude-sonnet-5"]],
    ["claude-opus-5", ["claude-opus-4-8", "claude-opus-5", "claude-sonnet-5"]],
    [
      "google/gemini-3.1-pro-preview",
      ["google/gemini-3-pro", "google/gemini-3.1-pro-preview", "gemini-3.8-flash"],
    ],
    ["GLM-5.3", ["GLM-5.2", "GLM-5.3", "GLM-5.3-Flash"]],
    ["kimi-k3", ["kimi-k2.7-code", "kimi-k3"]],
    ["MiniMax-M3", ["MiniMax-M2.7", "MiniMax-M3"]],
    ["deepseek-v4-pro", ["deepseek-v3.2", "deepseek-v4-pro", "deepseek-v4.1-flash"]],
    ["qwen/qwen3.8-max", ["qwen/qwen3.7-max", "qwen/qwen3.8-max", "qwen/qwen3.8-flash"]],
    ["mimo-v2.5-pro", ["mimo-v2.5", "mimo-v2.5-pro"]],
    ["grok-4.7", ["grok-4.6", "grok-4.7", "grok-4.7-fast"]],
  ] as const;
  for (const [, ids] of cases) {
    const view = catalog([...ids]);
    for (const modelId of ids) {
      assert.equal(resolveComposerModelEmphasis(selection(modelId), view) > 0, true, modelId);
    }
  }
});

test("网关中各模型均有特效，日期别名与其他供应商不影响当前强度", () => {
  const view = catalog(["anthropic/claude-opus-5", "claude-opus-5-20261001", "openai/gpt-6-astra"]);
  for (const model of view.providers[0]!.models) {
    assert.ok(resolveComposerModelEmphasis(selection(model.modelId), view) > 0);
  }
  const isolated = {
    ...view,
    providers: [
      ...view.providers,
      {
        ...view.providers[0]!,
        providerId: "other",
        models: catalog(["gpt-99-astra"]).providers[0]!.models,
      },
    ],
  };
  assert.ok(resolveComposerModelEmphasis(selection("openai/gpt-6-astra"), isolated) > 0);
});

test("四档与五档模型分别覆盖 low/medium/high/peak 及 off 全部语义层级", () => {
  const ids = ["custom-model"];
  for (const levels of [
    ["default", "low", "high", "ultra"],
    ["economy", "balanced", "deep", "maximum"],
  ]) {
    const view = catalog(ids, levels);
    const before = JSON.stringify(view);
    const states = levels.map((level) =>
      resolveComposerModelEmphasisState(selection(ids[0], level), view),
    );
    assert.deepEqual(
      states.map((item) => item.tier),
      ["low", "medium", "high", "peak"],
    );
    assert.equal(states[0]!.strength, 0.28);
    assert.equal(states.at(-1)!.strength, 1);
    for (let index = 1; index < states.length; index++) {
      assert.ok(states[index]!.strength > states[index - 1]!.strength);
    }
    assert.equal(resolveComposerModelEmphasis(selection(ids[0], "invalid"), view), 0.28);
    assert.equal(JSON.stringify(view), before);
  }
  const fiveLevelView = catalog(ids, ["off", "low", "medium", "high", "ultra"]);
  assert.deepEqual(
    ["off", "low", "medium", "high", "ultra"].map(
      (level) => resolveComposerModelEmphasisState(selection(ids[0], level), fiveLevelView).tier,
    ),
    ["off", "low", "medium", "high", "peak"],
  );
});

test("显式和未指定 default、无思考配置均保留 low 基础效果", () => {
  const ids = ["custom-model", "gpt-6-luna", "gpt-6.1-sol"];
  const view = catalog(ids, ["default", "low", "high"]);
  for (const modelId of ids) {
    assert.deepEqual(resolveComposerModelEmphasisState(selection(modelId, "default"), view), {
      strength: 0.28,
      tier: "low",
    });
    assert.deepEqual(resolveComposerModelEmphasisState({ providerId: "fixture", modelId }, view), {
      strength: 0.28,
      tier: "low",
    });
    assert.deepEqual(resolveComposerModelEmphasisState(selection(modelId), catalog(ids, [])), {
      strength: 0.28,
      tier: "low",
    });
  }
});
