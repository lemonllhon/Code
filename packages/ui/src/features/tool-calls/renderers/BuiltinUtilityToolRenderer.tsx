import {
  BookOpenTextIcon,
  ClockIcon,
  FilmIcon,
  HistoryIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useCallback, useMemo, type ReactNode } from "react";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockWrapButton,
} from "@/features/conversation/markdown-elements/code-block.js";
import { MessageResponse } from "@/features/conversation/markdown-elements/message.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import { extractExecuteResultText, isPlainRecord } from "./executeInput.js";

type BuiltinUtilityKind =
  | "memory"
  | "promptConfig"
  | "sessionHistory"
  | "toolSearch"
  | "videoInspect"
  | "cron";

const UTILITY_KIND_BY_LOWER_NAME: Readonly<Record<string, BuiltinUtilityKind>> = {
  memorysearch: "memory",
  memoryhistory: "memory",
  memoryreview: "memory",
  memorymaintenance: "memory",
  managepromptconfig: "promptConfig",
  sessionhistorysearch: "sessionHistory",
  toolsearch: "toolSearch",
  videoinspect: "videoInspect",
  croncreate: "cron",
  cronlist: "cron",
  cronupdate: "cron",
  crondelete: "cron",
};

const ICON_BY_UTILITY_KIND: Readonly<Record<BuiltinUtilityKind, ReactNode>> = {
  memory: <BookOpenTextIcon className="size-4 shrink-0 text-foreground-subtle" />,
  promptConfig: <SlidersHorizontalIcon className="size-4 shrink-0 text-foreground-subtle" />,
  sessionHistory: <HistoryIcon className="size-4 shrink-0 text-foreground-subtle" />,
  toolSearch: <SearchIcon className="size-4 shrink-0 text-foreground-subtle" />,
  videoInspect: <FilmIcon className="size-4 shrink-0 text-foreground-subtle" />,
  cron: <ClockIcon className="size-4 shrink-0 text-foreground-subtle" />,
};

const KIND_MESSAGE_ID_BY_UTILITY_KIND: Readonly<Record<BuiltinUtilityKind, string>> = {
  memory: "chat.toolCall.kind.memory",
  promptConfig: "chat.toolCall.kind.promptConfig",
  sessionHistory: "chat.toolCall.kind.sessionHistorySearch",
  toolSearch: "chat.toolCall.kind.search",
  videoInspect: "chat.toolCall.kind.videoInspect",
  cron: "chat.toolCall.kind.cron",
};

function resolveBuiltinUtilityKind(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): BuiltinUtilityKind | null {
  for (const candidate of [toolCall.toolName, toolCall.kind, toolCall.title]) {
    if (typeof candidate !== "string") continue;
    const normalized = candidate
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/gu, "");
    const matched = UTILITY_KIND_BY_LOWER_NAME[normalized];
    if (matched) return matched;
  }
  return null;
}

export function isBuiltinUtilityToolCall(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): boolean {
  return resolveBuiltinUtilityKind(toolCall) !== null;
}

function readTargetSummary(kind: BuiltinUtilityKind, input: unknown): string | undefined {
  if (typeof input === "string") {
    return input.trim() || undefined;
  }
  if (!isPlainRecord(input)) {
    return undefined;
  }
  if (kind === "memory") {
    const action = typeof input.action === "string" ? input.action.trim() : "";
    const fileName = typeof input.fileName === "string" ? input.fileName.trim() : "";
    const target = typeof input.target === "string" ? input.target.trim() : "";
    if (action && fileName) {
      return target ? `${action} · ${fileName} -> ${target}` : `${action} · ${fileName}`;
    }
  }
  if (kind === "promptConfig") {
    const action = typeof input.action === "string" ? input.action.trim() : "";
    const target = typeof input.target === "string" ? input.target.trim() : "";
    if (action) return target ? `${action} · ${target}` : action;
  }
  if (kind === "videoInspect") {
    for (const key of ["file_path", "filePath", "path", "video_path", "url"] as const) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) {
        return getPathLeaf(value.trim()) || value.trim();
      }
    }
  }
  for (const key of [
    "query",
    "pattern",
    "keyword",
    "topic",
    "name",
    "title",
    "schedule",
    "cron",
    "prompt",
    "action",
    "id",
    "path",
    "file_path",
  ] as const) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function looksLikeJson(value: string): boolean {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

export function BuiltinUtilityToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const {
    toolCallNode,
    isRunning,
    statusLabel,
    errorText,
    workspacePath,
    theme,
    codePreviewSettings,
    onOpenCodeViewer,
    onOpenFileLink,
    onOpenBrowserUrl,
    isOfficeMode = false,
  } = context;
  const { toolCall } = toolCallNode;
  const utilityKind = resolveBuiltinUtilityKind(toolCall) ?? "toolSearch";
  const targetSummary = useMemo(
    () => readTargetSummary(utilityKind, toolCall.input),
    [toolCall.input, utilityKind],
  );
  const resultText = useMemo(() => {
    const direct = extractExecuteResultText(toolCall.output);
    if (direct) return direct;
    if (isPlainRecord(toolCall.raw)) {
      return extractExecuteResultText(toolCall.raw.rawOutput) ?? undefined;
    }
    return undefined;
  }, [toolCall.output, toolCall.raw]);
  const failureText =
    toolCall.status === "failed" ? (errorText ?? toolCall.error ?? resultText) : undefined;
  const canExpand = !isOfficeMode && Boolean(failureText || resultText);

  const secondaryNode = useMemo(
    () =>
      targetSummary ? (
        <span className="truncate text-chat-tool-target">{targetSummary}</span>
      ) : undefined,
    [targetSummary],
  );

  const renderContent = useCallback(() => {
    if (failureText) {
      return (
        <div className="mb-2 max-h-60 overflow-auto rounded-xl border border-destructive/20 bg-destructive/[0.06] px-3.5 py-2.5 whitespace-pre-wrap break-words text-ui-sm text-destructive">
          {failureText}
        </div>
      );
    }
    if (!resultText) return null;
    if (looksLikeJson(resultText)) {
      const formatted = (() => {
        try {
          return JSON.stringify(JSON.parse(resultText), null, 2);
        } catch {
          return resultText;
        }
      })();
      return (
        <div className="mb-2">
          <CodeBlock
            className="border border-border/80"
            code={formatted}
            language="json"
            appTheme={theme}
            renderMermaid={false}
            wrapLongLines
            contentClassName="max-h-60 overflow-auto"
          >
            <CodeBlockHeader className="px-3.5 pt-2.5 pb-1">
              <span className="min-w-0 truncate text-ui-xs font-medium text-chat-meta">
                {intl.formatMessage({ id: "chat.toolCall.result" })}
              </span>
              <CodeBlockActions>
                <CodeBlockWrapButton />
                <CodeBlockCopyButton
                  title={intl.formatMessage({ id: "chat.toolCall.mcp.copyResult" })}
                />
              </CodeBlockActions>
            </CodeBlockHeader>
          </CodeBlock>
        </div>
      );
    }
    return (
      <div className="mb-2 max-h-64 overflow-auto rounded-xl border border-border/80 bg-card/90 px-3.5 py-2.5">
        <MessageResponse
          className="text-ui-sm leading-[1.65]"
          workspacePath={workspacePath}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          onOpenCodeViewer={onOpenCodeViewer}
          onOpenFileLink={onOpenFileLink}
          onOpenExternalUrl={onOpenBrowserUrl}
        >
          {resultText}
        </MessageResponse>
      </div>
    );
  }, [
    codePreviewSettings,
    failureText,
    intl,
    onOpenBrowserUrl,
    onOpenCodeViewer,
    onOpenFileLink,
    resultText,
    theme,
    workspacePath,
  ]);

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={ICON_BY_UTILITY_KIND[utilityKind]}
        showIcon={context.showIcon !== false}
        canToggle={canExpand && (context.canToggle ?? true)}
        forceOpen={canExpand && (context.forceOpen ?? false)}
        kindLabel={
          context.kindLabelOverride ??
          intl.formatMessage({ id: KIND_MESSAGE_ID_BY_UTILITY_KIND[utilityKind] })
        }
        sourceLabel={context.sourceLabel}
        primaryText={targetSummary ? null : statusLabel}
        secondaryText={secondaryNode}
        statusLabel={toolCall.status === "failed" ? statusLabel : undefined}
        statusTooltip={toolCall.status === "failed" ? failureText : undefined}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={isRunning}
        title={targetSummary ?? toolCall.title}
        renderContent={canExpand ? renderContent : undefined}
      />
      {!isOfficeMode ? (
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            context.onLoadFullToolCallFields
              ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
              : undefined
          }
        />
      ) : null}
    </>
  );
}
