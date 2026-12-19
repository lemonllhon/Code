import { useState } from "react";
import {
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LayersIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type { ConversationContextReadoutController } from "./useConversationContextReadout.js";

export interface ConversationContextReadoutSectionProps {
  controller: ConversationContextReadoutController;
  separated: boolean;
  orderClassName?: string;
}

export function ConversationContextReadoutSection({
  controller,
  separated,
  orderClassName,
}: ConversationContextReadoutSectionProps) {
  const { intl } = useLCodeIntl();
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [memoryExpanded, setMemoryExpanded] = useState(false);
  const {
    model,
    readOnly,
    pendingMuteFilenames,
    onOpenModelPromptSettings,
    onOpenProjectRulesSettings,
    onOpenMemorySettings,
    onToggleMuteMemory,
  } = controller;

  const modelPromptValueText = model.modelPrompt.matched
    ? intl.formatMessage(
        { id: "chat.statusPanel.context.modelPromptMatched" },
        { title: model.modelPrompt.title ?? "" },
      )
    : model.modelPrompt.autoApplyDisabled
      ? intl.formatMessage({ id: "chat.statusPanel.context.modelPromptAutoApplyOff" })
      : intl.formatMessage({ id: "chat.statusPanel.context.modelPromptUnbound" });

  const rulesSummaryText =
    model.projectRules.summaryNames.length > 0
      ? model.projectRules.summaryNames.join(" · ")
      : intl.formatMessage({ id: "chat.statusPanel.context.projectRulesEmpty" });

  const memoryCountText =
    model.memoryRecall.totalCount > 0
      ? intl.formatMessage(
          { id: "chat.statusPanel.context.memoryRecallCount" },
          { count: String(model.memoryRecall.activeCount) },
        )
      : intl.formatMessage({ id: "chat.statusPanel.context.memoryRecallEmpty" });

  const modelPromptClickable = Boolean(!readOnly && onOpenModelPromptSettings);

  return (
    <section
      data-status-section="context-readout"
      aria-label={intl.formatMessage({ id: "chat.statusPanel.context.sectionTitle" })}
      className={cn(
        "min-w-0 flex-none space-y-0.5",
        separated && "border-t border-border pt-2",
        orderClassName,
      )}
    >
      {/* Layer 2: 模型提示词（严格按当前项目 + 当前模型隔离） */}
      <ControlHintTooltip
        title={intl.formatMessage({ id: "chat.statusPanel.context.modelPromptTooltip" })}
        side="left"
      >
        <button
          type="button"
          data-testid="status-panel-context-model-prompt"
          disabled={!modelPromptClickable}
          onClick={() => onOpenModelPromptSettings?.(model.modelPrompt.promptId)}
          className={cn(
            "group flex h-7.5 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-ui-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
            modelPromptClickable
              ? "cursor-pointer hover:bg-hover"
              : "cursor-default disabled:opacity-100",
          )}
        >
          <LayersIcon
            className="size-3.5 shrink-0 text-foreground-subtle transition-colors group-hover:text-foreground"
            aria-hidden="true"
          />
          <span className="shrink-0 text-foreground">
            {intl.formatMessage({ id: "chat.statusPanel.context.modelPrompt" })}
          </span>
          <span
            title={modelPromptValueText}
            className={cn(
              "min-w-0 flex-1 truncate text-right text-ui-xs",
              model.modelPrompt.matched ? "font-medium text-success" : "text-foreground-subtlest",
            )}
          >
            {modelPromptValueText}
          </span>
          {modelPromptClickable ? (
            <ChevronRightIcon
              className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          ) : null}
        </button>
      </ControlHintTooltip>

      {/* Layer 1: 项目规则（AGENTS.md / 目录级规则） */}
      <div className="min-w-0">
        <button
          type="button"
          aria-expanded={rulesExpanded}
          data-testid="status-panel-context-project-rules"
          onClick={() => setRulesExpanded((prev) => !prev)}
          className="group flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-ui-sm transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        >
          <BookOpenIcon
            className="size-3.5 shrink-0 text-foreground-subtle transition-colors group-hover:text-foreground"
            aria-hidden="true"
          />
          <span className="shrink-0 text-foreground">
            {intl.formatMessage({ id: "chat.statusPanel.context.projectRules" })}
          </span>
          <span
            title={rulesSummaryText}
            className={cn(
              "min-w-0 flex-1 truncate text-right text-ui-xs",
              model.projectRules.items.length > 0
                ? "font-mono text-foreground-subtle"
                : "text-foreground-subtlest",
            )}
          >
            {rulesSummaryText}
          </span>
          {model.projectRules.overflowCount > 0 ? (
            <span className="shrink-0 rounded bg-foreground/6 px-1 py-0.5 font-mono text-ui-xs tabular-nums text-foreground-subtle">
              {intl.formatMessage(
                { id: "chat.statusPanel.context.projectRulesMore" },
                { count: String(model.projectRules.overflowCount) },
              )}
            </span>
          ) : null}
          {rulesExpanded ? (
            <ChevronDownIcon
              className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          ) : (
            <ChevronRightIcon
              className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          )}
        </button>

        {rulesExpanded ? (
          <div
            data-testid="status-panel-context-project-rules-list"
            className="lcode-panel-scroll mx-1 mt-1 max-h-44 space-y-1 overflow-x-hidden overflow-y-auto rounded-lg border border-border/80 bg-popover-header/60 p-1.5 dark:bg-card/75"
          >
            {model.projectRules.items.length > 0 ? (
              model.projectRules.items.map((rule) => (
                <div
                  key={rule.key}
                  className="flex min-w-0 items-center justify-between gap-2 rounded px-1.5 py-1 text-ui-xs"
                >
                  <span
                    title={rule.displayPath}
                    className="min-w-0 flex-1 truncate font-mono text-foreground"
                  >
                    {rule.displayPath}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {rule.truncated ? (
                      <span className="rounded bg-warning/15 px-1.5 py-0.5 text-ui-xs text-warning">
                        {intl.formatMessage({
                          id: "chat.statusPanel.context.projectRulesTruncated",
                        })}
                      </span>
                    ) : null}
                    <span className="rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                      {intl.formatMessage({
                        id:
                          rule.status === "facts"
                            ? "chat.statusPanel.context.projectRulesStatusFacts"
                            : "chat.statusPanel.context.projectRulesStatusLoaded",
                      })}
                    </span>
                  </span>
                </div>
              ))
            ) : (
              <p className="px-1.5 py-1 text-ui-xs leading-4.5 text-foreground-subtle">
                {intl.formatMessage({ id: "chat.statusPanel.context.projectRulesEmptyHint" })}
              </p>
            )}
            {onOpenProjectRulesSettings ? (
              <div className="flex justify-end border-t border-border/60 pt-1">
                <button
                  type="button"
                  data-testid="status-panel-context-manage-rules"
                  onClick={onOpenProjectRulesSettings}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                >
                  <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span>{intl.formatMessage({ id: "chat.statusPanel.context.manageRules" })}</span>
                  <ChevronRightIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 记忆召回（支持按条屏蔽 / 恢复并持久化到当前会话） */}
      <div className="min-w-0">
        <button
          type="button"
          aria-expanded={memoryExpanded}
          data-testid="status-panel-context-memory-recall"
          onClick={() => setMemoryExpanded((prev) => !prev)}
          className="group flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-ui-sm transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        >
          <SparklesIcon
            className="size-3.5 shrink-0 text-foreground-subtle transition-colors group-hover:text-foreground"
            aria-hidden="true"
          />
          <span className="shrink-0 text-foreground">
            {intl.formatMessage({ id: "chat.statusPanel.context.memoryRecall" })}
          </span>
          <span className="min-w-0 flex-1 truncate text-right text-ui-xs tabular-nums">
            <span
              className={
                model.memoryRecall.activeCount > 0
                  ? "font-medium text-foreground-subtle"
                  : "text-foreground-subtlest"
              }
            >
              {memoryCountText}
            </span>
            {model.memoryRecall.mutedCount > 0 ? (
              <span className="ml-1 text-foreground-subtlest">
                {intl.formatMessage(
                  { id: "chat.statusPanel.context.memoryRecallMutedSuffix" },
                  { count: String(model.memoryRecall.mutedCount) },
                )}
              </span>
            ) : null}
          </span>
          {memoryExpanded ? (
            <ChevronDownIcon
              className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          ) : (
            <ChevronRightIcon
              className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          )}
        </button>

        {memoryExpanded ? (
          <div
            data-testid="status-panel-context-memory-recall-list"
            className="lcode-panel-scroll mx-1 mt-1 max-h-44 space-y-1 overflow-x-hidden overflow-y-auto rounded-lg border border-border/80 bg-popover-header/60 p-1.5 dark:bg-card/75"
          >
            {model.memoryRecall.items.length > 0 ? (
              <>
                {model.memoryRecall.items.map((item) => {
                  const isPending = pendingMuteFilenames.has(item.filename);
                  return (
                    <div
                      key={item.filename}
                      data-testid="status-panel-context-memory-item"
                      data-memory-filename={item.filename}
                      data-memory-muted={String(item.muted)}
                      className="flex min-w-0 items-center justify-between gap-2 rounded px-1.5 py-1 text-ui-xs"
                    >
                      <div
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-1.5",
                          item.muted && "line-through opacity-45",
                        )}
                      >
                        {item.type ? (
                          <span className="shrink-0 rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                            {intl.formatMessage({
                              id: `chat.statusPanel.context.memoryType.${item.type}`,
                            })}
                          </span>
                        ) : null}
                        <span
                          title={item.description || item.title}
                          className="min-w-0 flex-1 truncate text-foreground"
                        >
                          {item.title}
                        </span>
                      </div>
                      {onToggleMuteMemory ? (
                        <button
                          type="button"
                          disabled={isPending}
                          data-testid="status-panel-context-memory-mute-toggle"
                          onClick={() => void onToggleMuteMemory(item.filename, !item.muted)}
                          className={cn(
                            "shrink-0 cursor-pointer rounded-md border border-border-hover/85 bg-popover px-2 py-0.5 text-ui-xs font-medium shadow-2xs transition-colors hover:border-border-hover hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:cursor-wait disabled:opacity-50",
                            item.muted ? "text-foreground" : "text-foreground-subtle",
                          )}
                        >
                          {intl.formatMessage({
                            id: item.muted
                              ? "chat.statusPanel.context.memoryRestore"
                              : "chat.statusPanel.context.memoryMute",
                          })}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
                <div className="flex min-w-0 items-center justify-between gap-2 border-t border-border/60 pt-1">
                  <span className="min-w-0 truncate px-1 text-ui-xs text-foreground-subtlest">
                    {intl.formatMessage({
                      id: "chat.statusPanel.context.memoryMuteNextTurnHint",
                    })}
                  </span>
                  {onOpenMemorySettings ? (
                    <button
                      type="button"
                      data-testid="status-panel-context-manage-memory"
                      onClick={onOpenMemorySettings}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                    >
                      <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
                      <span>
                        {intl.formatMessage({ id: "chat.statusPanel.context.manageMemory" })}
                      </span>
                      <ChevronRightIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <p className="px-1.5 py-1 text-ui-xs leading-4.5 text-foreground-subtle">
                  {intl.formatMessage({ id: "chat.statusPanel.context.memoryRecallEmptyHint" })}
                </p>
                {onOpenMemorySettings ? (
                  <div className="flex justify-end border-t border-border/60 pt-1">
                    <button
                      type="button"
                      data-testid="status-panel-context-manage-memory"
                      onClick={onOpenMemorySettings}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                    >
                      <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
                      <span>
                        {intl.formatMessage({ id: "chat.statusPanel.context.manageMemory" })}
                      </span>
                      <ChevronRightIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
