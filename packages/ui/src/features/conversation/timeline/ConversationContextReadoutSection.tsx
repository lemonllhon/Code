import { useMemo, useState } from "react";
import {
  BookOpenIcon,
  ChevronRightIcon,
  LayersIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  ContextOverviewHoverTrigger,
  ContextPreviewModal,
  type ContextPreviewModalTarget,
} from "./ConversationContextPreviewCard.js";
import {
  ContextChevron,
  ContextMemoryItemRow,
  ContextRuleItemRow,
  MemoryGroup,
} from "./ConversationContextReadoutRows.js";
import type { MemoryRecallReadoutItem } from "./conversationContextReadoutModel.js";
import type { ConversationContextReadoutController } from "./useConversationContextReadout.js";

const ROW_HEADER_CLASS =
  "group flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-ui-sm transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused";
const TRAY_LIST_CLASS =
  "lcode-panel-scroll mx-1 mt-1 max-h-44 space-y-1 overflow-x-hidden overflow-y-auto rounded-lg border border-border/80 bg-popover-header/60 p-1.5 dark:bg-card/75";
const MANAGE_BTN_CLASS =
  "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused";

type ModalTargetRef =
  | { kind: "rule"; key: string }
  | { kind: "memory"; filename: string; turnId?: string };

function ContextManageButton({
  testId,
  label,
  onClick,
}: {
  testId: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" data-testid={testId} onClick={onClick} className={MANAGE_BTN_CLASS}>
      <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      <ChevronRightIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
    </button>
  );
}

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
  const [activeHoverId, setActiveHoverId] = useState<string | null>(null);
  const [modalRef, setModalRef] = useState<ModalTargetRef | null>(null);
  const {
    model,
    readOnly,
    pendingMuteFilenames,
    onOpenModelPromptSettings,
    onOpenProjectRulesSettings,
    onOpenMemorySettings,
    onToggleMuteMemory,
    loadRulePreview,
    loadMemoryPreview,
  } = controller;
  const recall = model.memoryRecall;

  const modalTarget = useMemo<ContextPreviewModalTarget | null>(() => {
    if (!modalRef) return null;
    if (modalRef.kind === "rule") {
      const rule = model.projectRules.items.find((entry) => entry.key === modalRef.key);
      return rule ? { kind: "rule", rule } : null;
    }
    if (modalRef.turnId !== recall.turnId) return null;
    const matches = (entry: MemoryRecallReadoutItem) => entry.filename === modalRef.filename;
    const item =
      recall.current.find(matches) ?? recall.history.find(matches) ?? recall.muted.find(matches);
    return item ? { kind: "memory", item } : null;
  }, [modalRef, recall, model.projectRules.items]);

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
    recall.currentCount > 0
      ? intl.formatMessage(
          { id: "chat.statusPanel.context.memoryRecallCount" },
          { count: String(recall.currentCount) },
        )
      : intl.formatMessage({ id: "chat.statusPanel.context.memoryRecallEmpty" });

  const modelPromptClickable = Boolean(!readOnly && onOpenModelPromptSettings);
  const modalOpen = modalTarget !== null;
  const renderMemory = (item: MemoryRecallReadoutItem) => (
    <ContextMemoryItemRow
      key={item.filename}
      item={item}
      isPending={pendingMuteFilenames.has(item.filename)}
      activeHoverId={activeHoverId}
      onHoverIdChange={setActiveHoverId}
      hoverDisabled={modalOpen}
      loadMemoryPreview={loadMemoryPreview}
      onSelect={() => {
        setActiveHoverId(null);
        setModalRef({ kind: "memory", filename: item.filename, turnId: recall.turnId });
      }}
      onToggleMute={readOnly ? undefined : onToggleMuteMemory}
    />
  );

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
        <ContextOverviewHoverTrigger
          enabled={!rulesExpanded && !modalOpen && model.projectRules.items.length > 0}
          kind="rules-overview"
          activeHoverId={activeHoverId}
          onHoverIdChange={setActiveHoverId}
          rules={model.projectRules.items}
        >
          <button
            type="button"
            aria-expanded={rulesExpanded}
            data-testid="status-panel-context-project-rules"
            onClick={() => {
              setActiveHoverId(null);
              setRulesExpanded((prev) => !prev);
            }}
            className={ROW_HEADER_CLASS}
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
            <ContextChevron expanded={rulesExpanded} />
          </button>
        </ContextOverviewHoverTrigger>

        {rulesExpanded ? (
          <div data-testid="status-panel-context-project-rules-list" className={TRAY_LIST_CLASS}>
            {model.projectRules.items.length > 0 ? (
              model.projectRules.items.map((rule) => (
                <ContextRuleItemRow
                  key={rule.key}
                  rule={rule}
                  activeHoverId={activeHoverId}
                  onHoverIdChange={setActiveHoverId}
                  hoverDisabled={modalOpen}
                  loadRulePreview={loadRulePreview}
                  onSelect={() => {
                    setActiveHoverId(null);
                    setModalRef({ kind: "rule", key: rule.key });
                  }}
                />
              ))
            ) : (
              <p className="px-1.5 py-1 text-ui-xs leading-4.5 text-foreground-subtle">
                {intl.formatMessage({ id: "chat.statusPanel.context.projectRulesEmptyHint" })}
              </p>
            )}
            {onOpenProjectRulesSettings ? (
              <div className="flex justify-end border-t border-border/60 pt-1">
                <ContextManageButton
                  testId="status-panel-context-manage-rules"
                  label={intl.formatMessage({ id: "chat.statusPanel.context.manageRules" })}
                  onClick={onOpenProjectRulesSettings}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 记忆召回（支持按条屏蔽 / 恢复并持久化到当前会话） */}
      <div className="min-w-0">
        <ContextOverviewHoverTrigger
          enabled={!memoryExpanded && !modalOpen && recall.current.length > 0}
          kind="memory-overview"
          activeHoverId={activeHoverId}
          onHoverIdChange={setActiveHoverId}
          memories={recall.current}
        >
          <button
            type="button"
            aria-expanded={memoryExpanded}
            data-testid="status-panel-context-memory-recall"
            onClick={() => {
              setActiveHoverId(null);
              setMemoryExpanded((prev) => !prev);
            }}
            className={ROW_HEADER_CLASS}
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
                  recall.currentCount > 0
                    ? "font-medium text-foreground-subtle"
                    : "text-foreground-subtlest"
                }
              >
                {memoryCountText}
              </span>
            </span>
            <ContextChevron expanded={memoryExpanded} />
          </button>
        </ContextOverviewHoverTrigger>

        {memoryExpanded ? (
          <div
            key={recall.turnId}
            data-testid="status-panel-context-memory-recall-list"
            className={cn(TRAY_LIST_CLASS, "max-h-56")}
          >
            {recall.current.map(renderMemory)}
            {recall.currentCount === 0 && (
              <p className="px-1.5 py-1 text-ui-xs leading-4.5 text-foreground-subtle">
                {intl.formatMessage({ id: "chat.statusPanel.context.memoryRecallEmptyHint" })}
              </p>
            )}
            {recall.currentCount > recall.current.length && (
              <p className="px-1.5 py-1 text-ui-xs text-foreground-subtle">
                {intl.formatMessage(
                  { id: "chat.statusPanel.context.memoryNowMuted" },
                  { count: String(recall.currentCount - recall.current.length) },
                )}
              </p>
            )}
            {recall.history.length > 0 && (
              <MemoryGroup kind="history" items={recall.history} renderItem={renderMemory} />
            )}
            {recall.muted.length > 0 && (
              <MemoryGroup kind="muted" items={recall.muted} renderItem={renderMemory} />
            )}
            {!readOnly && (onToggleMuteMemory || onOpenMemorySettings) && (
              <div className="flex min-w-0 items-center justify-between gap-2 border-t border-border/60 pt-1">
                <span className="min-w-0 px-1 text-ui-xs text-foreground-subtlest">
                  {intl.formatMessage({ id: "chat.statusPanel.context.memoryMuteNextTurnHint" })}
                </span>
                {onOpenMemorySettings ? (
                  <ContextManageButton
                    testId="status-panel-context-manage-memory"
                    label={intl.formatMessage({ id: "chat.statusPanel.context.manageMemory" })}
                    onClick={onOpenMemorySettings}
                  />
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <ContextPreviewModal
        target={modalTarget}
        onClose={() => setModalRef(null)}
        loadRulePreview={loadRulePreview}
        loadMemoryPreview={loadMemoryPreview}
      />
    </section>
  );
}
