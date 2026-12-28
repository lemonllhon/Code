import { useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type {
  MemoryRecallReadoutItem,
  ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";
import { ContextMemoryHoverItem, ContextRuleHoverItem } from "./ConversationContextPreviewCard.js";
import type {
  ContextMemoryPreviewResult,
  ContextRulePreviewResult,
} from "./useConversationContextPreview.js";

export function ContextChevron({ expanded }: { expanded: boolean }) {
  const Icon = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <Icon
      className="size-3 shrink-0 text-foreground-subtlest opacity-70 transition-opacity group-hover:opacity-100"
      aria-hidden="true"
    />
  );
}

export function MemoryGroup({
  kind,
  items,
  renderItem,
}: {
  kind: "history" | "muted";
  items: readonly MemoryRecallReadoutItem[];
  renderItem: (item: MemoryRecallReadoutItem) => ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="min-w-0 border-t border-border/60 pt-1">
      <button
        type="button"
        data-testid={`status-panel-context-memory-${kind}-toggle`}
        aria-expanded={expanded}
        className="group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-ui-xs text-foreground-subtle hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        onClick={() => setExpanded((value) => !value)}
      >
        <ContextChevron expanded={expanded} />
        <span className="truncate">
          {intl.formatMessage({
            id:
              kind === "history"
                ? "chat.statusPanel.context.memoryHistory"
                : "chat.statusPanel.context.memoryMuted",
          })}
        </span>
        <span className="tabular-nums text-foreground-subtlest">{items.length}</span>
      </button>
      {expanded && items.map(renderItem)}
    </div>
  );
}

export function ContextRuleItemRow({
  rule,
  activeHoverId,
  onHoverIdChange,
  hoverDisabled,
  loadRulePreview,
  onSelect,
}: {
  rule: ProjectRuleReadoutItem;
  activeHoverId: string | null;
  onHoverIdChange: (id: string | null) => void;
  hoverDisabled: boolean;
  loadRulePreview?: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
  onSelect: () => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <ContextRuleHoverItem
      rule={rule}
      hoverId={`rule:${rule.key}`}
      activeHoverId={activeHoverId}
      onHoverIdChange={onHoverIdChange}
      disabled={hoverDisabled}
      loadRulePreview={loadRulePreview}
    >
      <button
        type="button"
        data-testid="status-panel-context-rule-item"
        data-rule-key={rule.key}
        aria-label={intl.formatMessage(
          { id: "chat.statusPanel.context.preview.openRuleDetail" },
          { path: rule.displayPath },
        )}
        onClick={onSelect}
        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-ui-xs transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      >
        <span className="min-w-0 flex-1 truncate font-mono text-foreground">
          {rule.displayPath}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1">
          {rule.truncated ? (
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-ui-xs text-warning">
              {intl.formatMessage({ id: "chat.statusPanel.context.projectRulesTruncated" })}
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
      </button>
    </ContextRuleHoverItem>
  );
}

export function ContextMemoryItemRow({
  item,
  isPending,
  activeHoverId,
  onHoverIdChange,
  hoverDisabled,
  loadMemoryPreview,
  onSelect,
  onToggleMute,
}: {
  item: MemoryRecallReadoutItem;
  isPending: boolean;
  activeHoverId: string | null;
  onHoverIdChange: (id: string | null) => void;
  hoverDisabled: boolean;
  loadMemoryPreview?: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
  onSelect: () => void;
  onToggleMute?: (filename: string, nextMuted: boolean) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  return (
    <div
      data-testid="status-panel-context-memory-item"
      data-memory-filename={item.filename}
      data-memory-muted={String(item.muted)}
      className="flex min-w-0 items-center justify-between gap-1.5 rounded px-1 py-0.5 text-ui-xs transition-colors hover:bg-hover"
    >
      <ContextMemoryHoverItem
        item={item}
        hoverId={`memory:${item.filename}`}
        activeHoverId={activeHoverId}
        onHoverIdChange={onHoverIdChange}
        disabled={hoverDisabled}
        loadMemoryPreview={loadMemoryPreview}
      >
        <button
          type="button"
          data-testid="status-panel-context-memory-trigger"
          aria-label={intl.formatMessage(
            { id: "chat.statusPanel.context.preview.openMemoryDetail" },
            { title: item.title },
          )}
          onClick={onSelect}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded px-0.5 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
            item.muted && "line-through opacity-45",
          )}
        >
          {item.type ? (
            <span className="shrink-0 rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: `chat.statusPanel.context.memoryType.${item.type}` })}
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
        </button>
      </ContextMemoryHoverItem>
      {onToggleMute ? (
        <button
          type="button"
          disabled={isPending}
          data-testid="status-panel-context-memory-mute-toggle"
          onClick={() => void onToggleMute(item.filename, !item.muted)}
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
}
