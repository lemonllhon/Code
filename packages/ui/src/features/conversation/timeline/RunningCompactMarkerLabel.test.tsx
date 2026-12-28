import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { ExecuteToolCallBlock } from "@/features/tool-calls/renderers/ExecuteToolRenderer.js";
import { DeferredToolCall } from "@/features/tool-calls/renderers/DeferredToolRenderer.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { ConversationLiveToolSummary } from "./ConversationLiveToolSummary.js";
import {
  CompactTimelineMarkerLabel,
  ConversationSessionActivityRow,
} from "./RunningCompactMarkerLabel.js";
import { toolCallRowToLegacyNode } from "./toolCallRowAdapter.js";

function renderInLocale(locale: "zh-CN" | "en-US", element: React.ReactElement): string {
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale={locale}>
      <TooltipProvider>{element}</TooltipProvider>
    </LCodeIntlProvider>,
  );
}

test("L06: CompactTimelineMarkerLabel renders concise label under 5s and token + elapsed progress after 5s", () => {
  const now = Date.now();
  const baseMarker = {
    type: "compact" as const,
    origin: "auto" as const,
    status: "running" as const,
    tokensBefore: 209_146,
  };

  assert.equal(
    renderInLocale(
      "zh-CN",
      <CompactTimelineMarkerLabel
        marker={baseMarker}
        createdAt={now - 1_000}
        isOfficeMode={false}
      />,
    ),
    "正在压缩上下文",
  );
  assert.equal(
    renderInLocale(
      "en-US",
      <CompactTimelineMarkerLabel
        marker={baseMarker}
        createdAt={now - 1_000}
        isOfficeMode={false}
      />,
    ),
    "Compressing context",
  );

  // >= 5s with tokensBefore: zh-CN & en-US show token count and elapsed duration
  const longZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel
      marker={baseMarker}
      createdAt={now - 220_000}
      isOfficeMode={false}
    />,
  );
  assert.match(longZh, /^正在压缩上下文（约 209k tokens，已等待 3 分 4[0-2] 秒）$/);

  const longEn = renderInLocale(
    "en-US",
    <CompactTimelineMarkerLabel
      marker={baseMarker}
      createdAt={now - 220_000}
      isOfficeMode={false}
    />,
  );
  assert.match(longEn, /^Compressing context \(~209k tokens, 3m 4[0-2]s\)$/);

  // >= 5s without tokensBefore falls back to elapsed duration only
  const noTokensZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel
      marker={{ type: "compact", origin: "manual", status: "running" }}
      createdAt={now - 18_000}
      isOfficeMode={false}
    />,
  );
  assert.match(noTokensZh, /^正在压缩上下文（已等待 1[89] 秒）$/);

  // Office mode automatic optimization hides technical token terminology
  const officeZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel marker={baseMarker} createdAt={now - 45_000} isOfficeMode={true} />,
  );
  assert.match(officeZh, /^正在优化对话（已等待 4[56] 秒）$/);
  assert.doesNotMatch(officeZh, /tokens/);

  // Completed auto marker retains original completedAuto copy
  assert.equal(
    renderInLocale(
      "zh-CN",
      <CompactTimelineMarkerLabel
        marker={{ type: "compact", origin: "auto", status: "success" }}
        createdAt={now - 60_000}
        isOfficeMode={false}
      />,
    ),
    "上下文已自动压缩",
  );
});

test("L06: ConversationSessionActivityRow renders compacting elapsed and token progress after 5s", () => {
  const now = Date.now();
  const zh = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow
      activity={{ phase: "compacting", startedAt: now - 65_000, inputTokens: 181_829 }}
    />,
  );
  assert.match(zh, /正在压缩上下文（约 182k tokens，已等待 1 分 [56] 秒）…/);

  const en = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow
      activity={{ phase: "compacting", startedAt: now - 65_000, inputTokens: 181_829 }}
    />,
  );
  assert.match(en, /Compressing context \(~182k tokens, 1m [56]s\)\.\.\./);
});

test("L10: ConversationSessionActivityRow renders elapsed wait time after 5s for preparing and short/long waitingForModel", () => {
  const now = Date.now();
  const preparingZh = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow activity={{ phase: "preparing", startedAt: now - 14_000 }} />,
  );
  assert.match(preparingZh, /正在准备上下文（已等待 1[45] 秒）…/);

  const preparingEn = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow activity={{ phase: "preparing", startedAt: now - 14_000 }} />,
  );
  assert.match(preparingEn, /Preparing context \(1[45]s\)\.\.\./);

  const shortWaitZh = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow
      activity={{ phase: "waitingForModel", startedAt: now - 23_000, inputTokens: 20_000 }}
    />,
  );
  assert.match(shortWaitZh, /正在等待模型响应（已等待 2[34] 秒）…/);

  const shortWaitEn = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow
      activity={{ phase: "waitingForModel", startedAt: now - 23_000, inputTokens: 20_000 }}
    />,
  );
  assert.match(shortWaitEn, /Waiting for model response \(2[34]s\)\.\.\./);

  const longWaitZh = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow
      activity={{ phase: "waitingForModel", startedAt: now - 68_000, inputTokens: 188_400 }}
    />,
  );
  assert.match(longWaitZh, /正在加载较长上下文（188k tokens，已等待 1 分 [89] 秒）…/);

  const longWaitEn = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow
      activity={{ phase: "waitingForModel", startedAt: now - 68_000, inputTokens: 188_400 }}
    />,
  );
  assert.match(longWaitEn, /Loading long context \(188k tokens, 1m [89]s\)\.\.\./);
});

test("#21: model waits show only observed work, including zero new diagnostics and the long context clock", () => {
  const activity = {
    phase: "waitingForModel" as const,
    startedAt: Date.now() - 14_000,
    inputTokens: 188_400,
    waitWork: {
      changedFiles: 2,
      additions: 3,
      deletions: 0,
      comparedEdits: 1,
      newDiagnostics: 0,
      outlines: 2,
      memoryMatches: 4,
      historyMatches: 3,
    },
  };
  const zh = renderInLocale("zh-CN", <ConversationSessionActivityRow activity={activity} />);
  assert.match(zh, /变更文件 2/);
  assert.match(zh, /\+3 −0/);
  assert.match(zh, /新增诊断 0/);
  assert.match(zh, /大纲就绪 2/);
  assert.doesNotMatch(zh, /记忆命中|历史命中/);
  assert.match(zh, /188k tokens/);
  assert.match(zh, /等待 1[45] 秒/);
  assert.doesNotMatch(zh, /响应流停滞|已收到响应流事件/);

  const en = renderInLocale("en-US", <ConversationSessionActivityRow activity={activity} />);
  assert.match(en, /Files changed 2/);
  assert.match(en, /New diagnostics 0/);
  assert.match(en, /Outlines ready 2/);
  assert.doesNotMatch(en, /Memory matches|History matches/);
  assert.match(en, /Waiting 1[45]s/);
  const recall = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow
      activity={{ ...activity, waitWork: { memoryMatches: 4, historyMatches: 3 } }}
    />,
  );
  assert.match(recall, /记忆命中 4 · 历史命中 3/);
});

test("#21: unknown counts stay absent and stream stages require evidence even on short waits", () => {
  const activity = { phase: "waitingForModel" as const, startedAt: Date.now() };
  const partial = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow activity={{ ...activity, waitWork: { changedFiles: 1 } }} />,
  );
  assert.match(partial, /变更文件 1/);
  assert.doesNotMatch(partial, /诊断|记忆|大纲|\+0|−0|响应流/);
  const streaming = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow activity={{ ...activity, waitStage: "streaming" }} />,
  );
  assert.match(streaming, /已收到响应流事件/);
  assert.doesNotMatch(streaming, /响应流停滞/);
  const stalled = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow activity={{ ...activity, waitStage: "stalled" }} />,
  );
  assert.match(stalled, /Response stream stalled/);
});

test("a refused release command shows the actual reason in both locales", () => {
  const context = {
    workspacePath: "/repo",
    theme: "dark" as const,
    codePreviewSettings: {} as never,
  };
  const row: ToolCallRow = {
    kind: "toolCall",
    rowId: 2,
    createdAt: 2,
    createdAtSeq: 2,
    turnId: "turn-1",
    entityId: "tool-2",
    toolCallId: "call-2",
    status: "error",
    toolName: "Bash",
    inputText: "",
    input: { command: "pnpm check", description: "Verify inputs" },
    error: { code: "todo_review_required", message: "not sent" },
  };
  for (const [locale, current, historical] of [
    ["zh-CN", /本次未执行，当前步骤仅更新待办/, /本次未执行，该步骤未开放此工具/],
    [
      "en-US",
      /was not run. This step only updates the checklist/,
      /was not run. This tool was unavailable for this step/,
    ],
  ] as const) {
    const legacy = {
      ...row,
      error: {
        code: "fault.runtime.toolFailed",
        message:
          "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request.",
      },
    };
    for (const [call, expected] of [
      [row, current],
      [legacy, historical],
    ] as const) {
      const html = renderInLocale(
        locale,
        <ConversationLiveToolSummary row={call} context={context} />,
      );
      assert.match(html, expected);
      assert.doesNotMatch(html, /执行失败|failed|ToolSearch|目录规则|directory instructions/i);
      const expanded = renderInLocale(
        locale,
        <DeferredToolCall toolCallNode={toolCallRowToLegacyNode(call)} />,
      );
      assert.match(expanded, expected);
      assert.match(expanded, /Verify inputs/);
      assert.doesNotMatch(expanded, /执行失败|failed|ToolSearch|目录规则|directory instructions/i);
    }
  }
});

test("L10: ConversationLiveToolSummary forwards isRunning, renders Bash outputPreview tail and >=5s per-tool elapsed", () => {
  const now = Date.now();
  const context = {
    workspacePath: "/repo",
    theme: "dark" as const,
    codePreviewSettings: {} as never,
  };
  const runningBash: ToolCallRow = {
    kind: "toolCall",
    rowId: 10,
    createdAt: now - 35_000,
    startedAt: now - 35_000,
    createdAtSeq: 10,
    turnId: "turn-1",
    entityId: "tool-10",
    toolCallId: "call-10",
    status: "running",
    toolName: "Bash",
    inputText: "",
    input: { command: "pnpm typecheck", description: "Typecheck repo" },
    outputPreview: {
      text: "\u001b[32m@lcode/ui:typecheck\u001b[0m\nChecking packages/ui/src/v4/ConversationLiveProcessRow.tsx\n",
      fullText: "Checking packages/ui/src/v4/ConversationLiveProcessRow.tsx\n",
      totalLines: 2,
      totalBytes: 92,
      linesEstimated: false,
    },
  };

  const runningHtml = renderInLocale(
    "zh-CN",
    <ConversationLiveToolSummary row={runningBash} context={context} />,
  );
  assert.match(runningHtml, /animated-gradient-text/);
  assert.match(runningHtml, /data-testid="conversation-live-bash-tail"/);
  assert.match(runningHtml, /Checking packages\/ui\/src\/v4\/ConversationLiveProcessRow\.tsx/);
  assert.match(runningHtml, /data-testid="conversation-live-tool-elapsed"/);
  assert.match(runningHtml, /3[56] 秒/);

  // < 5s running tool keeps animated shimmer without elapsed noise
  const freshBash: ToolCallRow = { ...runningBash, startedAt: now - 1_500, createdAt: now - 1_500 };
  const freshHtml = renderInLocale(
    "zh-CN",
    <ConversationLiveToolSummary row={freshBash} context={context} />,
  );
  assert.match(freshHtml, /animated-gradient-text/);
  assert.doesNotMatch(freshHtml, /data-testid="conversation-live-tool-elapsed"/);

  // Completed Bash stops shimmer, tail preview, and elapsed badge
  const doneBash: ToolCallRow = { ...runningBash, status: "success", outputPreview: undefined };
  const doneHtml = renderInLocale(
    "zh-CN",
    <ConversationLiveToolSummary row={doneBash} context={context} />,
  );
  assert.doesNotMatch(doneHtml, /animated-gradient-text/);
  assert.doesNotMatch(doneHtml, /data-testid="conversation-live-bash-tail"/);
  assert.doesNotMatch(doneHtml, /data-testid="conversation-live-tool-elapsed"/);

  // Running CUA tool >= 5s also forwards isRunning and shows elapsed duration
  const runningCua: ToolCallRow = {
    kind: "toolCall",
    rowId: 11,
    createdAt: now - 18_000,
    startedAt: now - 18_000,
    createdAtSeq: 11,
    turnId: "turn-1",
    entityId: "tool-11",
    toolCallId: "call-11",
    status: "running",
    toolName: "mcp__computer-use__left_click",
    inputText: "",
    input: { coordinate: [100, 200] },
  };
  const cuaHtml = renderInLocale(
    "zh-CN",
    <ConversationLiveToolSummary row={runningCua} context={context} />,
  );
  assert.match(cuaHtml, /animated-gradient-text/);
  assert.match(cuaHtml, /data-testid="conversation-live-tool-elapsed"/);
  assert.match(cuaHtml, /1[89] 秒/);

  // Expanded running Bash with no output yet shows waiting hint and >=5s elapsed duration
  const silentRunningBash: ToolCallRow = {
    ...runningBash,
    outputPreview: undefined,
  };
  const executeHtml = renderInLocale(
    "zh-CN",
    <ExecuteToolCallBlock
      toolCallNode={toolCallRowToLegacyNode(silentRunningBash)}
      workspacePath="/repo"
      viewerSource={null}
      rawFileSummaries={[]}
      displayModel={{
        inlinePreview: { type: "none" },
        planResult: null,
        viewerSource: null,
        viewerLabelId: "codeViewer.viewCode",
        showSummaryFileLink: false,
        showInput: false,
        showOutput: false,
        showKind: false,
      }}
      childToolList={null}
      isRunning={true}
      forceOpen={true}
      statusLabel="执行中"
    />,
  );
  assert.match(executeHtml, /data-testid="execute-tool-elapsed"/);
  assert.match(executeHtml, /data-testid="bash-output-waiting"/);
  assert.match(executeHtml, /正在执行，等待输出…/);
});
