import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PromptLibrary } from "@lcode/shared";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import {
  statusPanelContextReadoutEnUS,
  statusPanelContextReadoutZhCN,
} from "@/shared/i18n/locales/statusPanelContextReadout.js";
import { buildConversationContextReadoutModel } from "./conversationContextReadoutModel.js";
import { ConversationContextReadoutSection } from "./ConversationContextReadoutSection.js";
import { buildConversationStatusPanelModel } from "./conversationStatusPanelModel.js";

function makePromptLibrary(overrides?: Partial<PromptLibrary>): PromptLibrary {
  return {
    revision: 1,
    prompts: [
      {
        id: "prompt-review",
        title: "Code Review Guard",
        folders: [],
        project: "/repo/demo",
        versions: [{ version: 2, content: "Be strict on architecture boundaries." }],
      },
    ],
    plans: [
      {
        id: "plan-claude",
        project: "/repo/demo",
        promptId: "prompt-review",
        title: "Claude Review",
        selection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
        version: 2,
        isDefault: true,
      },
    ],
    groups: [],
    projectFallbacks: [],
    autoApplyDisabledProjects: [],
    ...overrides,
  };
}

function makeTurnHeaderRow(
  patch: Partial<Extract<ConversationRow, { kind: "turnHeader" }>>,
): ConversationRow {
  return {
    kind: "turnHeader",
    rowId: patch.rowId ?? 1,
    turnId: patch.turnId ?? "turn-1",
    origin: "userInput",
    state: "completedSuccess",
    startedAt: 1000,
    createdAt: 1000,
    createdAtSeq: 1,
    ...patch,
  };
}

test("buildConversationContextReadoutModel isolates model prompt strictly by (project + model)", () => {
  const library = makePromptLibrary();
  const rows: ConversationRow[] = [
    makeTurnHeaderRow({
      rowId: 1,
      promptRequests: [
        {
          providerId: "anthropic",
          modelId: "claude-sonnet-4",
          instruction: {
            planId: "plan-claude",
            promptId: "prompt-review",
            title: "Claude Review",
            promptTitle: "Code Review Guard",
            version: 2,
            content: "Be strict",
            selection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
          },
        },
      ],
    }),
  ];

  const matched = buildConversationContextReadoutModel({
    rows,
    promptLibrary: library,
    promptProjectKey: "/repo/demo",
    currentModelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
  });
  assert.equal(matched.modelPrompt.matched, true);
  assert.equal(matched.modelPrompt.title, "Code Review Guard");
  assert.equal(matched.modelPrompt.promptId, "prompt-review");
  assert.equal(matched.modelPrompt.appliedInSession, true);

  // 切换到未绑定模型时必须立刻显示未绑定，绝不沿用上一模型的提示词
  const switched = buildConversationContextReadoutModel({
    rows,
    promptLibrary: library,
    promptProjectKey: "/repo/demo",
    currentModelSelection: { providerId: "openai", modelId: "gpt-5" },
  });
  assert.equal(switched.modelPrompt.matched, false);
  assert.equal(switched.modelPrompt.title, null);
  assert.equal(switched.modelPrompt.appliedInSession, false);

  // 项目关闭自动叠加时显式标记 autoApplyDisabled
  const disabled = buildConversationContextReadoutModel({
    rows,
    promptLibrary: makePromptLibrary({ autoApplyDisabledProjects: ["/repo/demo"] }),
    promptProjectKey: "/repo/demo",
    currentModelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
  });
  assert.equal(disabled.modelPrompt.matched, false);
  assert.equal(disabled.modelPrompt.autoApplyDisabled, true);
});

test("buildConversationContextReadoutModel deduplicates project rules and tracks active/muted memory recall", () => {
  const rows: ConversationRow[] = [
    makeTurnHeaderRow({
      rowId: 1,
      turnId: "turn-1",
      directoryInstructions: [
        {
          directory: "E:\\repo\\demo",
          memberRoot: "E:\\repo\\demo",
          status: "loaded",
          sources: [
            { path: "E:\\repo\\demo\\AGENTS.md", revision: "r1", truncated: false },
            { path: "E:\\repo\\demo\\DESIGN.md", revision: "r2", truncated: true },
          ],
        },
      ],
      memoryRecall: [
        { filename: "user_style.md", title: "偏好中文简洁回复", type: "user" },
        { filename: "arch_rule.md", title: "架构边界检查", type: "project" },
      ],
    }),
    makeTurnHeaderRow({
      rowId: 2,
      turnId: "turn-2",
      directoryInstructions: [
        {
          directory: "E:\\repo\\demo\\packages\\ui",
          memberRoot: "E:\\repo\\demo",
          status: "loaded",
          sources: [
            { path: "E:\\repo\\demo\\AGENTS.md", revision: "r1", truncated: false },
            { path: "E:\\repo\\demo\\packages\\ui\\AGENTS.md", revision: "r3", truncated: false },
          ],
        },
        {
          directory: "E:\\repo\\demo\\cfworker-remote",
          memberRoot: "E:\\repo\\demo",
          status: "facts",
          facts: {
            root: "E:\\repo\\demo\\cfworker-remote",
            packageManager: "pnpm",
            scripts: ["dev", "build"],
            files: ["package.json", "wrangler.toml"],
          },
        },
      ],
      memoryRecall: [{ filename: "recent_fix.md", title: "最新压缩回归修复", type: "feedback" }],
    }),
  ];

  const model = buildConversationContextReadoutModel({
    rows,
    mutedMemoryFilenames: ["user_style.md"],
    workspacePath: "E:\\repo\\demo",
  });

  assert.deepEqual(
    model.projectRules.items.map((item) => ({
      path: item.displayPath,
      rawPath: item.rawPath,
      revision: item.revision,
      status: item.status,
      truncated: item.truncated,
      packageManager: item.facts?.packageManager,
    })),
    [
      {
        path: "AGENTS.md",
        rawPath: "E:\\repo\\demo\\AGENTS.md",
        revision: "r1",
        status: "loaded",
        truncated: false,
        packageManager: undefined,
      },
      {
        path: "DESIGN.md",
        rawPath: "E:\\repo\\demo\\DESIGN.md",
        revision: "r2",
        status: "loaded",
        truncated: true,
        packageManager: undefined,
      },
      {
        path: "packages/ui/AGENTS.md",
        rawPath: "E:\\repo\\demo\\packages\\ui\\AGENTS.md",
        revision: "r3",
        status: "loaded",
        truncated: false,
        packageManager: undefined,
      },
      {
        path: "cfworker-remote",
        rawPath: undefined,
        revision: undefined,
        status: "facts",
        truncated: false,
        packageManager: "pnpm",
      },
    ],
  );
  assert.deepEqual(model.projectRules.summaryNames, ["AGENTS.md", "DESIGN.md"]);
  assert.equal(model.projectRules.overflowCount, 2);

  const recall = model.memoryRecall;
  assert.equal(recall.currentCount, 1);
  assert.deepEqual(
    recall.current.map((item) => item.filename),
    ["recent_fix.md"],
  );
  assert.deepEqual(
    recall.history.map((item) => item.filename),
    ["arch_rule.md"],
  );
  assert.deepEqual(
    recall.muted.map((item) => item.filename),
    ["user_style.md"],
  );
});

test("recall counts the latest turn even when earlier turns overlap or the next turn has no hits", () => {
  const turn = (rowId: number, names?: string[]) =>
    makeTurnHeaderRow({
      rowId,
      turnId: String(rowId),
      state: "running",
      memoryRecall: names?.map((name) => ({ filename: name + ".md", title: name + rowId })),
    });
  const rows = [
    turn(1, ["a", "b", "c", "d"]),
    turn(2, ["a", "b", "e", "f"]),
    turn(3, ["a", "c", "g", "h"]),
  ];
  const recall = buildConversationContextReadoutModel({ rows }).memoryRecall;
  assert.equal(recall.currentCount, 4);
  assert.ok([...recall.current, ...recall.history].every((item) => item.previewTurnId === "3"));
  assert.deepEqual(
    recall.current.map((item) => item.title),
    ["a3", "c3", "g3", "h3"],
  );
  assert.deepEqual(
    recall.history.map((item) => item.title),
    ["b2", "e2", "f2", "d1"],
  );
  assert.ok(recall.history.every((item) => item.historical));
  for (const next of [turn(4), turn(4, [])]) {
    const empty = buildConversationContextReadoutModel({ rows: [...rows, next] }).memoryRecall;
    assert.equal(empty.turnId, "4");
    assert.equal(empty.currentCount, 0);
    assert.deepEqual(empty.current, []);
    assert.equal(empty.history.length, 8);
  }
});

test("next-turn mute changes do not rewrite injection facts or promote an excluded candidate", () => {
  const rows = [
    makeTurnHeaderRow({
      memoryRecall: [{ filename: "past.md", title: "Earlier", injected: true }],
    }),
    makeTurnHeaderRow({
      rowId: 2,
      turnId: "2",
      memoryRecall: [
        { filename: "candidate.md", title: "Excluded", injected: false },
        { filename: "past.md", title: "Excluded now", injected: false },
        { filename: "replacement.md", title: "Replacement", injected: true },
      ],
    }),
  ];
  const read = (...mutedMemoryFilenames: string[]) =>
    buildConversationContextReadoutModel({ rows, mutedMemoryFilenames }).memoryRecall;
  const muted = read(
    "candidate.md",
    "replacement.md",
    "older/note.md",
    "older/note.md",
    "../invalid",
  );
  assert.equal(muted.currentCount, 1);
  assert.deepEqual(muted.current, []);
  assert.deepEqual(
    muted.muted.map((item) => item.title),
    ["Excluded", "Replacement", "older/note.md"],
  );
  assert.ok(muted.muted.every((item) => item.muted));
  assert.deepEqual(
    muted.history.map((item) => item.title),
    ["Earlier"],
  );
  const restored = read();
  assert.equal(restored.currentCount, 1);
  assert.deepEqual(
    restored.current.map((item) => item.title),
    ["Replacement"],
  );
  assert.deepEqual(restored.muted, []);
  assert.deepEqual(
    restored.history.map((item) => item.title),
    ["Earlier"],
  );
  const cold = buildConversationContextReadoutModel({ mutedMemoryFilenames: ["older/note.md"] });
  assert.equal(cold.hasAnySignal, true);
  assert.equal(cold.memoryRecall.muted[0]?.title, "older/note.md");
  assert.equal(cold.memoryRecall.currentCount, 0);
});

test("ConversationContextReadoutSection renders zh-CN and en-US with complete i18n parity", () => {
  assert.deepEqual(
    Object.keys(statusPanelContextReadoutZhCN).sort(),
    Object.keys(statusPanelContextReadoutEnUS).sort(),
  );

  const model = buildConversationContextReadoutModel({
    rows: [
      makeTurnHeaderRow({
        directoryInstructions: [
          {
            directory: "/repo/demo",
            memberRoot: "/repo/demo",
            status: "loaded",
            sources: [{ path: "/repo/demo/AGENTS.md", revision: "r1", truncated: false }],
          },
        ],
        memoryRecall: [
          { filename: "user_style.md", title: "Concise replies", type: "user" },
          { filename: "arch.md", title: "Architecture rules", type: "project" },
        ],
      }),
    ],
    mutedMemoryFilenames: ["user_style.md"],
    promptLibrary: makePromptLibrary(),
    promptProjectKey: "/repo/demo",
    currentModelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
    workspacePath: "/repo/demo",
  });

  const controller = {
    visible: true,
    readOnly: false,
    model,
    pendingMuteFilenames: new Set<string>(),
    onOpenModelPromptSettings: () => {},
    onOpenProjectRulesSettings: () => {},
    onOpenMemorySettings: () => {},
    onToggleMuteMemory: async () => {},
  };

  const zhHtml = renderToStaticMarkup(
    createElement(LCodeIntlProvider, {
      initialLocale: "zh-CN",
      children: createElement(TooltipProvider, {
        children: createElement(ConversationContextReadoutSection, { controller, separated: true }),
      }),
    }),
  );
  assert.match(zhHtml, /模型提示词/u);
  assert.match(zhHtml, /已叠加 · Code Review Guard/u);
  assert.match(zhHtml, /项目规则/u);
  assert.match(zhHtml, /AGENTS\.md/u);
  assert.match(zhHtml, /记忆召回/u);
  assert.match(zhHtml, /本轮命中 1 条/u);
  assert.doesNotMatch(zhHtml, /Concise replies/u);

  const enHtml = renderToStaticMarkup(
    createElement(LCodeIntlProvider, {
      initialLocale: "en-US",
      children: createElement(TooltipProvider, {
        children: createElement(ConversationContextReadoutSection, {
          controller,
          separated: false,
        }),
      }),
    }),
  );
  assert.match(enHtml, /Model Prompt/u);
  assert.match(enHtml, /Active · Code Review Guard/u);
  assert.match(enHtml, /Project Rules/u);
  assert.match(enHtml, /Memory Recall/u);
  assert.match(enHtml, /1 this turn/u);

  // buildConversationStatusPanelModel counts hasContextReadout in hasContent
  const panelModel = buildConversationStatusPanelModel({ hasContextReadout: true });
  assert.equal(panelModel.hasContent, true);
});
