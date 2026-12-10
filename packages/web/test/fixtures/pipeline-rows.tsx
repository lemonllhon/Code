import { useState } from "react";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import { ConversationRowView } from "@/features/conversation/timeline/ConversationRowView.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";

const text = Array.from({ length: 2256 }, (_, index) => `fragment-${index} `).join("");
const context = {
  workspacePath: "/fixture",
  theme: "system" as const,
  codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
  messageStreamShowReasoning: true,
};

// owner/恢复顺序在 CLI 集成测试验证；这里将相同权威行状态送进实际 UI，检查两种宽度下的渲染。
export function PipelineRowsFixture() {
  const [stage, setStage] = useState("initial");
  const [away, setAway] = useState(false);
  const base = { turnId: "turn", createdAt: 1, createdAtSeq: 1 };
  const stopped = stage === "stopped";
  const discovery = stage.startsWith("discovery");
  const batchInput = {
    file_path: "/fixture/labels.ts",
    old_string: "first",
    new_string: "FIRST",
    additional_edits: [{ old_string: "last", new_string: "LAST" }],
  };
  const batchRows: ConversationRow[] = [
    {
      ...base,
      rowId: 901,
      kind: "toolCall",
      toolCallId: "batch-edit",
      toolName: "Edit",
      status: "success",
      input: batchInput,
      inputText: JSON.stringify(batchInput),
      output: { text: "Updated once atomically" },
      display: {
        kind: "file_diff",
        filePath: "/fixture/labels.ts",
        additions: 2,
        deletions: 2,
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-first", "+FIRST"] },
          { oldStart: 10, oldLines: 1, newStart: 10, newLines: 1, lines: ["-last", "+LAST"] },
        ],
      },
    },
  ];
  const rows: ConversationRow[] = [
    { ...base, rowId: 1, kind: "reasoning", text, state: stopped ? "interrupted" : "complete" },
    ...Array.from(
      { length: 12 },
      (_, index): ConversationRow => ({
        ...base,
        rowId: index + 2,
        kind: "toolCall",
        toolCallId: `read-${index}`,
        toolName: "Read",
        input: { file_path: `/fixture/file-${index}.ts` },
        inputText: JSON.stringify({ file_path: `/fixture/file-${index}.ts` }),
        status:
          index === 0 && stage !== "initial"
            ? "success"
            : stopped
              ? "cancelled"
              : index === 1 || index === 0 || (index === 2 && stage === "refill")
                ? "running"
                : "inputStreaming",
      }),
    ),
  ];
  Object.assign(globalThis, {
    __pipelineRows: {
      refill: () => setStage("refill"),
      stop: () => setStage("stopped"),
      switchSession: () => setAway((value) => !value),
      discover: () => setStage("discovery-running"),
      commitDiscovery: () => setStage("discovery-completed"),
      batchEdit: () => setStage("batch-edit"),
    },
  });
  return (
    <main className="@container/conversation flex min-h-dvh flex-col gap-4 p-4" data-stage={stage}>
      {away ? (
        <p data-testid="other-session">Other session</p>
      ) : (
        (stage === "batch-edit"
          ? batchRows
          : discovery
            ? [
                {
                  ...base,
                  rowId: 900,
                  kind: "toolCall" as const,
                  toolCallId: "discover-capability",
                  toolName: "ToolSearch",
                  input: { query: "automation" },
                  inputText: '{"query":"automation"}',
                  status:
                    stage === "discovery-running" ? ("running" as const) : ("success" as const),
                  ...(stage === "discovery-completed"
                    ? {
                        output: {
                          text: JSON.stringify({
                            matches: [
                              {
                                name: "CronList",
                                summary: "List scheduled tasks",
                                group: "automation",
                                visible: false,
                              },
                            ],
                            message: "Available in the next request",
                          }),
                        },
                      }
                    : {}),
                },
              ]
            : rows
        ).map((row) => <ConversationRowView key={row.rowId} row={row} context={context} />)
      )}
    </main>
  );
}
