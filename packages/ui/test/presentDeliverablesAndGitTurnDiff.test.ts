import assert from "node:assert/strict";
import test from "node:test";
import {
  toolCallDisplaySchema,
  toolOutputSchema,
  type ToolCallRow,
} from "../../shared/src/lcode-protocol-v4/index.js";
import {
  buildAssistantPreviewCardsFromReferences,
  extractAssistantFileReferences,
  extractPresentedDeliverablesFromWorkRows,
} from "../src/features/conversation/model/assistantPreviewCards.js";
import { resolveToolCallIdentity } from "../src/features/tool-calls/model/toolIdentity.js";

test("Present tool display schema validates in V4 protocol and resolves tool identity cleanly", () => {
  const display = {
    kind: "present_deliverables" as const,
    files: [
      {
        path: "/workspace/docs/report.md",
        sizeBytes: 512,
        title: "性能压测报告",
        description: "Bash 脚本自动汇总生成",
      },
      {
        path: "/workspace/dist/dashboard.html",
        sizeBytes: 2048,
        title: "火焰图看板",
      },
    ],
  };

  assert.deepEqual(toolCallDisplaySchema.parse(display), display);
  assert.deepEqual(
    toolOutputSchema.parse({ text: "Presented 2 files", display }).display,
    display,
  );
  const identity = resolveToolCallIdentity({ toolName: "Present" });
  assert.equal(identity.toolName, "Present");
  assert.notEqual(identity.family, "unknown");
});

test("buildAssistantPreviewCardsFromReferences prioritizes Present deliverables even without Markdown links or changedFilePaths", () => {
  const workspacePath = "/workspace";
  const presentRow: ToolCallRow = {
    rowId: 2,
    turnId: "turn-1",
    createdAt: 1000,
    createdAtSeq: 2,
    kind: "toolCall",
    toolCallId: "call-present-1",
    toolName: "Present",
    status: "success",
    inputText: "{}",
    display: {
      kind: "present_deliverables",
      files: [
        {
          path: "/workspace/docs/report.md",
          sizeBytes: 512,
          title: "性能压测报告",
          description: "Bash 脚本自动汇总生成",
        },
        {
          path: "/workspace/dist/dashboard.html",
          sizeBytes: 2048,
          title: "火焰图看板",
        },
        {
          path: "/workspace/out/summary.json",
          sizeBytes: 128,
          title: "压测指标 JSON",
        },
      ],
    },
  };

  const presentedDeliverables = extractPresentedDeliverablesFromWorkRows([presentRow]);
  assert.equal(presentedDeliverables.length, 3);

  // Assistant text does NOT link the HTML/JSON files and only mentions report.md in prose;
  // changedFilePaths is completely empty (e.g. non-Git workspace Bash script).
  const assistantText = "压测已经全部完成，详见 docs/report.md。";
  const references = extractAssistantFileReferences(assistantText, workspacePath);

  const cards = buildAssistantPreviewCardsFromReferences(
    assistantText,
    workspacePath,
    references,
    {
      changedFilePaths: [],
      presentedDeliverables,
    },
  );

  assert.equal(cards.length, 3);
  assert.deepEqual(
    cards.map((card) => ({ id: card.id, title: card.title, type: card.type })),
    [
      {
        id: "markdown:/workspace/docs/report.md",
        title: "性能压测报告",
        type: "markdown",
      },
      {
        id: "website:file:///workspace/dist/dashboard.html",
        title: "火焰图看板",
        type: "website",
      },
      {
        id: "file:deliverable:/workspace/out/summary.json",
        title: "压测指标 JSON",
        type: "file",
      },
    ],
  );
  assert.equal(cards[0]?.description, "Bash 脚本自动汇总生成");

  // Reverted turn suppresses deliverable & changed file preview cards
  const revertedCards = buildAssistantPreviewCardsFromReferences(
    assistantText,
    workspacePath,
    references,
    {
      changedFilePaths: [],
      presentedDeliverables,
      reverted: true,
    },
  );
  assert.deepEqual(revertedCards, []);
});
