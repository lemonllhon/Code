import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationShareAccessMode } from "@lcode/shared";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PromptEditorFocusRef } from "@/features/composer/editor/editorFocus.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import { ExecuteToolCallBlock } from "@/features/tool-calls/renderers/ExecuteToolRenderer.js";
import { FallbackToolCallBlock } from "@/features/tool-calls/renderers/FallbackToolRenderer.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import { CodeCommentAttachmentChip } from "@/features/composer/core/CodeCommentAttachmentChip.js";
import { ConversationShareConfirmationDock } from "@/features/conversation/share/ConversationShareConfirmationDock.js";
import { ConversationShareSuccessDock } from "@/features/conversation/share/ConversationShareSuccessDock.js";
import "@lcode/ui/styles.css";

// C04：分享确认 dock 的控件迁移契约。dock 只负责展示与单次事件适配，
// title/同意状态/权限的草稿所有者在本 fixture（与生产父级一致），提交 spy 记录在 window.__share。
const bridge = {
  titleChanges: [] as string[],
  consentChanges: [] as boolean[],
  accessChanges: [] as string[],
  confirms: 0,
  backs: 0,
  cancels: 0,
};
Object.assign(window, { __share: bridge });

function Fixture() {
  const [title, setTitle] = useState("Share");
  const [disclosureAccepted, setDisclosureAccepted] = useState(false);
  const [accessMode, setAccessMode] = useState<ConversationShareAccessMode>("public_importable");
  return (
    <main className="flex min-h-dvh items-start justify-center bg-background p-4 text-ui-base text-foreground">
      <div data-testid="fixture-ready" className="h-px w-px" />
      <div className="w-full max-w-xl">
        <ConversationShareConfirmationDock
          selectedCount={2}
          totalCount={5}
          title={title}
          accessMode={accessMode}
          disclosureAccepted={disclosureAccepted}
          onTitleChange={(next) => {
            bridge.titleChanges.push(next);
            setTitle(next);
          }}
          onDisclosureAcceptedChange={(accepted) => {
            bridge.consentChanges.push(accepted);
            setDisclosureAccepted(accepted);
          }}
          onAccessModeChange={(next) => {
            bridge.accessChanges.push(next);
            setAccessMode(next);
          }}
          onCancel={() => {
            bridge.cancels += 1;
          }}
          onBack={() => {
            bridge.backs += 1;
          }}
          onConfirm={() => {
            bridge.confirms += 1;
          }}
        />
      </div>
    </main>
  );
}

function ChatControlsFixture() {
  const [removes, setRemoves] = useState(0);
  const [opens, setOpens] = useState(0);
  const editor = useRef<HTMLInputElement>(null);
  const removeLast = new URLSearchParams(location.search).has("remove-last");
  const toolContext: Omit<ToolCallBlockRenderContext, "toolCallNode"> = {
    workspacePath: "/project",
    viewerSource: null,
    rawFileSummaries: [],
    childToolList: null,
    statusLabel: "已完成",
    isRunning: false,
    displayModel: {
      inlinePreview: { type: "none" },
      planResult: null,
      viewerSource: null,
      viewerLabelId: "codeViewer.viewCode",
      showSummaryFileLink: false,
      showKind: false,
      showInput: false,
      showOutput: false,
    },
  };
  return (
    <main className="grid min-w-0 gap-4 p-4">
      <PromptEditorFocusRef value={editor}>
        <CodeCommentAttachmentChip
          comments={
            removeLast && removes > 0
              ? []
              : [
                  {
                    workspacePath: "/project",
                    id: "comment",
                    sourceTitle: "app.ts",
                    startLine: 2,
                    endLine: 2,
                    selectedText: "const checked = true;",
                    comment: "评论正文",
                  },
                ]
          }
          onRemove={() => setRemoves((count) => count + 1)}
          onRemoveAll={() => setRemoves((count) => count + 1)}
        />
      </PromptEditorFocusRef>
      <input ref={editor} aria-label="编辑消息" />
      <output data-testid="removed-comments">{removes}</output>
      <ToolLayout
        toolId="chat-controls"
        icon={null}
        kindLabel="查阅"
        title="需要完整阅读的很长的工具摘要说明"
        primaryText={<button onClick={() => setOpens((count) => count + 1)}>查看文件</button>}
        content={<p>工具输出正文</p>}
      />
      <output data-testid="opened-files">{opens}</output>
      <ExecuteToolCallBlock
        {...toolContext}
        toolCallNode={{
          childToolCalls: [],
          toolCall: {
            toolId: "chat-command",
            kind: "execute",
            status: "completed",
            input: { command: "echo first\necho second\necho third\necho last" },
          },
        }}
      />
      <FallbackToolCallBlock
        {...toolContext}
        toolCallNode={{
          childToolCalls: [],
          toolCall: {
            toolId: "chat-fallback",
            kind: "custom",
            status: "failed",
            input: { fixture: "raw details are preserved" },
            error: "自定义工具失败",
          },
        }}
        errorText="自定义工具失败"
      />
      <ConversationShareSuccessDock
        title="回归记录"
        warnings={{ issues: [{ code: "payload_size_limit" }], issueCount: 1 }}
        onOpen={() => undefined}
        onCopy={() => undefined}
        onDismiss={() => undefined}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale="zh-CN">
    <TooltipProvider>
      {new URLSearchParams(location.search).has("chat-controls") ? (
        <ChatControlsFixture />
      ) : (
        <Fixture />
      )}
    </TooltipProvider>
  </LCodeIntlProvider>,
);
