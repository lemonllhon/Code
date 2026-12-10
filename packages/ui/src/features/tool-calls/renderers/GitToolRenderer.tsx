import {
  bashOutputDisplaySchema,
  executionOutputPreviewSchema,
} from "@lcode/shared/lcode-protocol-v4";
import { GitBranchIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useRunningToolElapsedLabel } from "@/features/tool-calls/hooks/useRunningToolElapsedLabel.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import { ExecuteOutput } from "./ExecuteOutput.js";
import { TerminalCommandCard } from "./TerminalCommandCard.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import { extractExecuteResultText, isPlainRecord } from "./executeInput.js";

const GIT_TOOL_ICON = <GitBranchIcon className="size-4 shrink-0 text-foreground-subtle" />;

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

function normalizeComparablePath(pathText: string | undefined): string {
  return (pathText ?? "").trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

export interface GitToolPresentation {
  summaryText?: string;
  commandText?: string;
  cwdLabel?: string;
}

export function parseGitToolPresentation(
  input: unknown,
  workspacePath?: string,
): GitToolPresentation {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return {};
    return {
      summaryText: trimmed.replace(/^git\s+/iu, ""),
      commandText: /^git(?:\s|$)/iu.test(trimmed) ? trimmed : `git ${trimmed}`,
    };
  }

  if (!isPlainRecord(input)) {
    return {};
  }

  const rawCwd = readNonEmptyString(input.cwd);
  const cwdLabel =
    rawCwd && normalizeComparablePath(rawCwd) !== normalizeComparablePath(workspacePath)
      ? rawCwd
      : undefined;

  const action = readNonEmptyString(input.action);
  if (action === "fetch" || action === "push" || action === "ls-remote") {
    const flags = readStringArray(input.flags);
    const remote = readNonEmptyString(input.remote) ?? "origin";
    const refs = readStringArray(input.refs);
    const args = [action, ...flags, remote, ...refs];
    return {
      summaryText: args.join(" "),
      commandText: ["git", ...args].join(" "),
      cwdLabel,
    };
  }

  if (action === "inspect") {
    const url = readNonEmptyString(input.url);
    return {
      summaryText: url ? `inspect ${url}` : "inspect",
      commandText: url ? `git remote inspect ${url}` : "git remote inspect",
      cwdLabel,
    };
  }

  if (action === "bind") {
    const username = readNonEmptyString(input.username);
    const auth = readNonEmptyString(input.auth);
    const url = readNonEmptyString(input.url);
    const summaryParts = [
      username ? `bind ${username}` : "bind",
      auth ? `(${auth})` : undefined,
      url ? `→ ${url}` : undefined,
    ].filter((part): part is string => Boolean(part));
    const cmdParts = [
      "git account bind",
      username,
      auth ? `--auth ${auth}` : undefined,
      url,
    ].filter((part): part is string => Boolean(part));
    return {
      summaryText: summaryParts.join(" "),
      commandText: cmdParts.join(" "),
      cwdLabel,
    };
  }

  const fallbackAction =
    action ??
    readNonEmptyString(input.command) ??
    readNonEmptyString(input.subcommand) ??
    readNonEmptyString(input.operation);
  if (fallbackAction) {
    return {
      summaryText: fallbackAction.replace(/^git\s+/iu, ""),
      commandText: /^git(?:\s|$)/iu.test(fallbackAction) ? fallbackAction : `git ${fallbackAction}`,
      cwdLabel,
    };
  }

  return { cwdLabel };
}

export function normalizeGitToolOutput(rawText: string | null | undefined): {
  text?: string;
  exitCode?: number;
} {
  if (!rawText) return {};
  let text = rawText.replace(/\r\n/gu, "\n").trim();
  if (!text) return {};

  let exitCode: number | undefined;
  const leadingExitMatch = /^Exit code:?\s*(-?\d+)\b/iu.exec(text);
  if (leadingExitMatch) {
    exitCode = Number(leadingExitMatch[1]);
  }

  const trailingGitExitMatch = /(?:^|\n)Git exit code:\s*(-?\d+)\s*$/iu.exec(text);
  if (trailingGitExitMatch) {
    const parsedCode = Number(trailingGitExitMatch[1]);
    if (exitCode === undefined) {
      exitCode = parsedCode;
    }
    // 成功态末尾的 `Git exit code: 0` 或首行已有 `Exit code N` 时的重复尾行直接收掉，避免噪音。
    if (parsedCode === 0 || leadingExitMatch) {
      text = text.slice(0, trailingGitExitMatch.index).trim();
    }
  }

  if (text.startsWith("{") && text.endsWith("}") && !text.includes("\n")) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // keep original text
    }
  }

  return { text: text || undefined, exitCode };
}

export function GitToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const {
    toolCallNode,
    isRunning,
    statusLabel,
    errorText,
    workspacePath,
    isOfficeMode = false,
  } = context;
  const { toolCall } = toolCallNode;

  const presentation = useMemo(
    () => parseGitToolPresentation(toolCall.input, workspacePath),
    [toolCall.input, workspacePath],
  );
  const outputText = extractExecuteResultText(toolCall.output);
  const rawOutputText = isPlainRecord(toolCall.raw)
    ? extractExecuteResultText(toolCall.raw.rawOutput)
    : null;
  const outputDisplay = useMemo(() => {
    if (!isPlainRecord(toolCall.raw)) return undefined;
    const parsed = bashOutputDisplaySchema.safeParse(toolCall.raw.display);
    return parsed.success ? parsed.data : undefined;
  }, [toolCall.raw]);
  const rawResultText = outputDisplay?.output ?? outputText ?? rawOutputText;
  const normalizedOutput = useMemo(() => normalizeGitToolOutput(rawResultText), [rawResultText]);
  const outputPreview = useMemo(() => {
    if (!isRunning || !isPlainRecord(toolCall.raw)) return undefined;
    const parsed = executionOutputPreviewSchema.safeParse(toolCall.raw.outputPreview);
    return parsed.success ? parsed.data : undefined;
  }, [isRunning, toolCall.raw]);
  const runningElapsedLabel = useRunningToolElapsedLabel({
    active: isRunning,
    startedAt: toolCall.startedAt,
  });

  const hasNonZeroExit = normalizedOutput.exitCode !== undefined && normalizedOutput.exitCode !== 0;
  const isErrorTone = toolCall.status === "failed" || hasNonZeroExit;
  const failureVisibleText =
    toolCall.status === "failed"
      ? (errorText ?? normalizedOutput.text ?? undefined)
      : hasNonZeroExit
        ? normalizedOutput.text
        : undefined;

  const secondaryTextNode = useMemo(
    () =>
      presentation.summaryText ? (
        <code className="truncate font-sans text-chat-tool-target">{presentation.summaryText}</code>
      ) : undefined,
    [presentation.summaryText],
  );

  const resolvedStatusLabel =
    isRunning && runningElapsedLabel ? (
      <span className="tabular-nums text-chat-meta">{runningElapsedLabel}</span>
    ) : toolCall.status === "failed" ? (
      statusLabel
    ) : hasNonZeroExit ? (
      <span className="tabular-nums text-destructive">
        {intl.formatMessage(
          { id: "chat.toolCall.git.exitCode" },
          { code: String(normalizedOutput.exitCode) },
        )}
      </span>
    ) : (
      statusLabel
    );

  const visibleOutput = outputPreview?.fullText ?? failureVisibleText ?? normalizedOutput.text;

  const renderContent = useCallback(
    () => (
      <TerminalCommandCard
        command={presentation.commandText}
        commandLabel={intl.formatMessage({ id: "chat.toolCall.execute.command" })}
        copyLabel={intl.formatMessage({ id: "chat.toolCall.execute.copyCommand" })}
        metaLabel={presentation.cwdLabel}
        tone={isErrorTone ? "error" : "default"}
        commandTestId="tool-git-command-code"
      >
        {visibleOutput ? (
          <ExecuteOutput
            text={visibleOutput}
            running={isRunning}
            tone={isErrorTone ? "error" : "default"}
          />
        ) : isRunning ? (
          <p className="font-mono text-ui-sm text-foreground-subtlest">
            {intl.formatMessage({ id: "chat.toolCall.execute.waitingForOutput" })}
          </p>
        ) : (
          <p className="font-mono text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.execute.noOutput" })}
          </p>
        )}
      </TerminalCommandCard>
    ),
    [intl, isErrorTone, isRunning, presentation.commandText, presentation.cwdLabel, visibleOutput],
  );

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={GIT_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={!isOfficeMode && (context.canToggle ?? true)}
        forceOpen={!isOfficeMode && (context.forceOpen ?? false)}
        hideSecondaryTextWhenOpen
        kindLabel={
          context.kindLabelOverride ??
          intl.formatMessage({
            id: isRunning ? "chat.toolCall.git.running" : "chat.toolCall.kind.git",
          })
        }
        sourceLabel={context.sourceLabel}
        primaryText={isOfficeMode || presentation.summaryText ? null : toolCall.title}
        secondaryText={isOfficeMode ? undefined : secondaryTextNode}
        statusLabel={resolvedStatusLabel}
        showStatusLabel={Boolean((isRunning && runningElapsedLabel) || hasNonZeroExit)}
        statusTooltip={isOfficeMode ? undefined : failureVisibleText}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={isRunning}
        title={isOfficeMode ? undefined : (presentation.commandText ?? toolCall.title)}
        renderContent={renderContent}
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
