import "@lcode/ui/styles.css";
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { Collapsible } from "@/components/ui/collapsible.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { applyTheme, THEME_OPTIONS, type Theme } from "@/styles/useTheme.js";
import {
  ConversationAssistantTextActions,
  ConversationRowView,
} from "@/features/conversation/timeline/ConversationRowView.js";
import { ConversationHistoryTrigger } from "@/features/conversation/timeline/ConversationHistoryTrigger.js";
import { ConversationTurnNavigator } from "@/features/conversation/timeline/ConversationTurnNavigator.js";
import { ConversationUserInputBubble } from "@/features/conversation/timeline/ConversationUserInputBubble.js";
import { ConversationUserInputContent } from "@/features/conversation/timeline/ConversationUserInputContent.js";
import { ConversationUserInputEpilogue } from "@/features/conversation/timeline/ConversationUserInputEpilogue.js";
import type { ConversationRowRenderContext } from "@/features/conversation/timeline/conversationRowContext.js";
import type { ConversationTurnRenderUnit } from "@/features/conversation/timeline/conversationTurnRenderUnits.js";
import { platform, services, workspacePath } from "./mobile-layout-data.js";

const query = new URLSearchParams(location.search);
const initialTheme =
  THEME_OPTIONS.find((option) => option.id === query.get("theme"))?.id ?? "sepia-light";
applyTheme(initialTheme);

const ASSISTANT_MARKDOWN = `## 发布核对总览

\`v5.7.7\` 两路 GitHub 侧发布均已完成并逐项核对通过，详情可查阅 [发布说明](https://example.com/release/v5.7.7) 与 [package.json](./package.json)。

### 1. tag 与发行树校验

1. **tag →** \`lemonllhon/Code\`
   - 已推送附注 tag \`refs/tags/v5.7.7\`。远端回查：tag 对象 \`84fefee36f4a39be7de5907ab028d9b26b863a04\`，peeled commit \`3a272f703ad26b865647c321e29d99e2d7647302\`，*与本地完全一致*；~~不再推送临时分支~~。
   - 推送前复核了关键文件：\`package.json\` 版本为 \`5.7.7\` 且 sha256 \`b04db0bd...\` 与库存一致；\`worker-source.ts\` 为 \`23575003...\`。
2. **cfworker-remote →** \`lemon-casino/cfworker-remote\`
   - 以 \`LCODE_ENV=production\` 连续构建两次，\`public\` 逐文件比对 0 差异：\`3835\` 个文件，\`.map\` 残留 0；公式校验 $E = mc^2$。

> 核对注记：本次变更仅限 \`public/\` 目录，主工作树并行改动原样保留，未暂存也未提交。

---

| 检查项 | 目标路径 | 摘要 |
| --- | --- | --- |
| 标签对象 | \`refs/tags/v5.7.7\` | 校验通过 |
| 静态产物 | \`public/index.html\` | 0 差异 |

\`\`\`ts
export const releaseTag = "v5.7.7";
export function verifyDigest(hash: string): boolean {
  return hash.startsWith("c81fc93b");
}
\`\`\`
`;

const USER_PROMPT =
  "请核对 [package.json](./package.json) 版本，并用 $release-check /verify @reviewer #sess_prev [@GitHub](plugin://github@official) 完成发布检查。";

const MARKER_ROW: ConversationRow = {
  rowId: 10,
  turnId: "turn-1",
  productTurnId: "turn-1",
  kind: "timelineMarker",
  createdAt: 1_760_000_000_000,
  createdAtSeq: 1,
  marker: {
    type: "modelChange",
    fromProvider: "openai",
    fromModel: "gpt-4.1",
    toProvider: "anthropic",
    toModel: "claude-sonnet-4",
  },
};

const REASONING_ROW: ConversationRow = {
  rowId: 11,
  turnId: "turn-1",
  productTurnId: "turn-1",
  kind: "reasoning",
  state: "complete",
  text: "核对 tag 对象哈希与 public 目录产物清单，确认没有遗留 .map 文件。",
  durationMs: 4200,
  createdAt: 1_760_000_001_000,
  createdAtSeq: 2,
};

const READ_TOOL_ROW: ToolCallRow = {
  rowId: 12,
  turnId: "turn-1",
  productTurnId: "turn-1",
  kind: "toolCall",
  toolCallId: "tool-read-1",
  toolName: "Read",
  status: "success",
  input: { file_path: `${workspacePath}/package.json` },
  inputText: "",
  createdAt: 1_760_000_002_000,
  createdAtSeq: 3,
};

const EXEC_TOOL_ROW: ToolCallRow = {
  rowId: 13,
  turnId: "turn-1",
  productTurnId: "turn-1",
  kind: "toolCall",
  toolCallId: "tool-exec-1",
  toolName: "Bash",
  status: "success",
  input: { command: "git rev-parse refs/tags/v5.7.7" },
  inputText: "",
  createdAt: 1_760_000_003_000,
  createdAtSeq: 4,
};

const ASSISTANT_ROW: ConversationRow = {
  rowId: 14,
  turnId: "turn-1",
  productTurnId: "turn-1",
  entityId: "assistant-msg-1",
  kind: "assistantText",
  state: "complete",
  text: ASSISTANT_MARKDOWN,
  createdAt: 1_760_000_004_000,
  createdAtSeq: 5,
};

const NAVIGATOR_UNITS: ConversationTurnRenderUnit[] = [1, 2, 3].map((index) => ({
  key: `turn-${index}`,
  turnId: `turn-${index}`,
  timelineOnly: false,
  isRunning: false,
  isLastTurn: index === 3,
  assistantHistoryDefaultOpen: false,
  leadingBoundaryRows: [],
  visibleUserInputs: [
    {
      rowId: index,
      turnId: `turn-${index}`,
      productTurnId: `turn-${index}`,
      kind: "userInput",
      origin: "realUser",
      text: `发布核对第 ${index} 步`,
      createdAt: 1_760_000_000_000 + index * 1000,
      createdAtSeq: index,
    },
  ],
  flowItems: [],
  assistantWorkRows: [],
  assistantHistoryRows: [],
  assistantFollowingRows: [],
  assistantTextRows: [],
  browserTurnEndRows: [],
  assistantTailRows: [],
  hookInvocations: [],
}));

const NAVIGATOR_VIRTUAL_ITEMS = NAVIGATOR_UNITS.map((_, index) => ({
  index,
  start: index * 320,
  end: (index + 1) * 320,
}));

function Fixture() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const rowContext = useMemo<ConversationRowRenderContext>(
    () => ({
      theme,
      codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
      workspacePath,
      messageStreamShowReasoning: true,
      messageStreamFirstReasoningRowId: REASONING_ROW.rowId,
      onOpenBrowserUrl: () => {},
      onOpenFileLink: () => {},
      onOpenCodeViewer: () => {},
    }),
    [theme],
  );

  return (
    <main className="@container/conversation relative h-full overflow-x-hidden overflow-y-auto bg-background text-ui-base text-foreground">
      <div className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-border bg-header px-4 py-2">
        <label className="flex items-center gap-2 text-ui-sm text-foreground-subtle">
          <span>Fixture theme</span>
          <select
            aria-label="Fixture theme"
            value={theme}
            className="rounded-lg border border-input-border bg-input px-2 py-1 text-ui-base text-foreground"
            onChange={(event) => {
              const next = event.target.value as Theme;
              setTheme(next);
              applyTheme(next);
            }}
          >
            {THEME_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.id}
              </option>
            ))}
          </select>
        </label>
        <span className="text-ui-sm text-chat-meta">Conversation Typography Matrix</span>
      </div>

      <ConversationTurnNavigator
        renderUnits={NAVIGATOR_UNITS}
        scrollOffsetPx={0}
        viewportHeightPx={800}
        virtualItems={NAVIGATOR_VIRTUAL_ITEMS}
        activeQueryRowId={1}
        onJumpToQuery={() => {}}
      />

      <div
        data-testid="conversation-typography-canvas"
        className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 @md/conversation:px-14"
      >
        <div className="flex flex-col items-end gap-1" data-testid="fixture-user-section">
          <ConversationUserInputBubble>
            <div className="whitespace-pre-wrap break-words" data-testid="fixture-user-text">
              <ConversationUserInputContent text={USER_PROMPT} />
            </div>
            <ConversationUserInputEpilogue text="---\nschema: v1" />
          </ConversationUserInputBubble>
          <span data-testid="fixture-user-status" className="text-ui-sm text-chat-meta">
            等待发送
          </span>
        </div>

        <div data-testid="fixture-marker-section">
          <ConversationRowView row={MARKER_ROW} context={rowContext} />
        </div>

        <Collapsible open={false} data-testid="fixture-history-section">
          <ConversationHistoryTrigger
            label="已工作 12 秒"
            overview={{ action: "终端", status: "success" }}
            open={false}
            running={false}
          />
        </Collapsible>

        <div className="flex flex-col gap-3" data-testid="fixture-work-section">
          <ConversationRowView row={REASONING_ROW} context={rowContext} />
          <ConversationRowView row={READ_TOOL_ROW} context={rowContext} />
          <ConversationRowView row={EXEC_TOOL_ROW} context={rowContext} />
        </div>

        <div data-testid="fixture-assistant-section" className="flex flex-col gap-2">
          <ConversationRowView row={ASSISTANT_ROW} context={rowContext} hideAssistantActions />
          <ConversationAssistantTextActions
            rowId={ASSISTANT_ROW.rowId}
            entityId={ASSISTANT_ROW.entityId}
            text={ASSISTANT_MARKDOWN}
            createdAt={ASSISTANT_ROW.createdAt}
            className="opacity-100"
          />
        </div>

        <section
          data-testid="fixture-forced-light-section"
          className="theme-zai-light rounded-xl border border-border bg-background p-4 text-foreground"
        >
          <p className="text-ui-base text-chat-heading" data-testid="forced-light-heading">
            Forced Light Heading
          </p>
          <code
            className="rounded-md border border-chat-inline-code-border bg-chat-inline-code-bg px-1.5 py-0.5 font-mono text-ui-sm text-chat-inline-code-fg"
            data-testid="forced-light-code"
          >
            local-preview.md
          </code>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={query.get("lang") === "en" ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              <Fixture />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
