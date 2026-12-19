import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type {
  MemoryRecallReadoutItem,
  ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";
import {
  MemoryPreviewBody,
  MemoryPreviewHeaderContent,
  RulePreviewBody,
  RulePreviewHeaderContent,
} from "./ConversationContextPreviewContent.js";
import type {
  ContextMemoryPreviewResult,
  ContextRulePreviewResult,
} from "./useConversationContextPreview.js";

const HOVER_OPEN_DELAY_MS = 200;
const HOVER_CLOSE_DELAY_MS = 140;
// 补偿状态面板内边距与展开托盘缩进，让所有左浮卡片右缘统一落在状态面板外边框左侧 ~10px 处。
const OVERVIEW_HOVER_SIDE_OFFSET = 22;
const RULE_ITEM_HOVER_SIDE_OFFSET = 34;
const MEMORY_ITEM_HOVER_SIDE_OFFSET = 38;

const HOVER_CARD_CLASS =
  "w-[min(24rem,calc(100vw-24rem))] max-w-[26rem] overflow-hidden rounded-xl border border-popover-border bg-popover p-0 text-popover-foreground shadow-lg ring-0";

export type ContextPreviewModalTarget =
  | { kind: "rule"; rule: ProjectRuleReadoutItem }
  | { kind: "memory"; item: MemoryRecallReadoutItem };

function canShowDesktopHoverCard(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(hover: hover) and (min-width: 768px)").matches;
  }
  return window.innerWidth >= 768;
}

export function ContextRuleHoverItem({
  rule,
  hoverId,
  activeHoverId,
  onHoverIdChange,
  disabled = false,
  loadRulePreview,
  children,
}: {
  rule: ProjectRuleReadoutItem;
  hoverId: string;
  activeHoverId: string | null;
  onHoverIdChange: (id: string | null) => void;
  disabled?: boolean;
  loadRulePreview?: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
  children: ReactNode;
}) {
  const open = !disabled && activeHoverId === hoverId;

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => {
        if (next && !disabled && canShowDesktopHoverCard()) {
          onHoverIdChange(hoverId);
        } else if (!next && activeHoverId === hoverId) {
          onHoverIdChange(null);
        }
      }}
      openDelay={HOVER_OPEN_DELAY_MS}
      closeDelay={HOVER_CLOSE_DELAY_MS}
    >
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="start"
        sideOffset={RULE_ITEM_HOVER_SIDE_OFFSET}
        collisionPadding={12}
        data-testid="status-panel-context-hover-preview"
        data-preview-kind="rule"
        data-preview-key={rule.key}
        className={HOVER_CARD_CLASS}
      >
        <div className="border-b border-border/75 bg-popover-header/75 px-3 py-2">
          <RulePreviewHeaderContent rule={rule} />
        </div>
        <div className="lcode-panel-scroll max-h-[min(20rem,52dvh)] overflow-y-auto px-3 py-2.5">
          <RulePreviewBody rule={rule} active={open} loadRulePreview={loadRulePreview} />
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

export function ContextMemoryHoverItem({
  item,
  hoverId,
  activeHoverId,
  onHoverIdChange,
  disabled = false,
  loadMemoryPreview,
  children,
}: {
  item: MemoryRecallReadoutItem;
  hoverId: string;
  activeHoverId: string | null;
  onHoverIdChange: (id: string | null) => void;
  disabled?: boolean;
  loadMemoryPreview?: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
  children: ReactNode;
}) {
  const open = !disabled && activeHoverId === hoverId;

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => {
        if (next && !disabled && canShowDesktopHoverCard()) {
          onHoverIdChange(hoverId);
        } else if (!next && activeHoverId === hoverId) {
          onHoverIdChange(null);
        }
      }}
      openDelay={HOVER_OPEN_DELAY_MS}
      closeDelay={HOVER_CLOSE_DELAY_MS}
    >
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="start"
        sideOffset={MEMORY_ITEM_HOVER_SIDE_OFFSET}
        collisionPadding={12}
        data-testid="status-panel-context-hover-preview"
        data-preview-kind="memory"
        data-preview-key={item.filename}
        className={HOVER_CARD_CLASS}
      >
        <div className="border-b border-border/75 bg-popover-header/75 px-3 py-2">
          <MemoryPreviewHeaderContent item={item} />
        </div>
        <div className="lcode-panel-scroll max-h-[min(20rem,52dvh)] overflow-y-auto px-3 py-2.5">
          <MemoryPreviewBody item={item} active={open} loadMemoryPreview={loadMemoryPreview} />
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

export function ContextOverviewHoverTrigger({
  enabled,
  kind,
  activeHoverId,
  onHoverIdChange,
  rules,
  memories,
  activeMemoryCount,
  children,
}: {
  enabled: boolean;
  kind: "rules-overview" | "memory-overview";
  activeHoverId: string | null;
  onHoverIdChange: (id: string | null) => void;
  rules?: readonly ProjectRuleReadoutItem[];
  memories?: readonly MemoryRecallReadoutItem[];
  activeMemoryCount?: number;
  children: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const open = enabled && activeHoverId === kind;

  if (!enabled) return <>{children}</>;

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => {
        if (next && enabled && canShowDesktopHoverCard()) {
          onHoverIdChange(kind);
        } else if (!next && activeHoverId === kind) {
          onHoverIdChange(null);
        }
      }}
      openDelay={HOVER_OPEN_DELAY_MS}
      closeDelay={HOVER_CLOSE_DELAY_MS}
    >
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="start"
        sideOffset={OVERVIEW_HOVER_SIDE_OFFSET}
        collisionPadding={12}
        data-testid="status-panel-context-hover-preview"
        data-preview-kind={kind}
        data-preview-key={kind}
        className={HOVER_CARD_CLASS}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/75 bg-popover-header/75 px-3 py-2">
          <span className="min-w-0 truncate text-ui-xs font-medium text-foreground">
            {kind === "rules-overview"
              ? intl.formatMessage(
                  { id: "chat.statusPanel.context.preview.rulesOverviewTitle" },
                  { count: String(rules?.length ?? 0) },
                )
              : intl.formatMessage(
                  { id: "chat.statusPanel.context.preview.memoryOverviewTitle" },
                  {
                    active: String(activeMemoryCount ?? 0),
                    total: String(memories?.length ?? 0),
                  },
                )}
          </span>
          <span className="shrink-0 rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "chat.statusPanel.context.preview.overviewBadge" })}
          </span>
        </div>
        <div className="lcode-panel-scroll max-h-[min(19rem,50dvh)] space-y-1.5 overflow-y-auto px-3 py-2.5">
          {kind === "rules-overview"
            ? (rules ?? []).map((rule) => (
                <div
                  key={rule.key}
                  className="rounded-lg border border-border/75 bg-surface/50 px-2.5 py-1.5 text-ui-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 font-mono font-medium text-foreground [overflow-wrap:anywhere]">
                      {rule.displayPath}
                    </span>
                    <span className="shrink-0 rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                      {intl.formatMessage({
                        id:
                          rule.status === "facts"
                            ? "chat.statusPanel.context.projectRulesStatusFacts"
                            : "chat.statusPanel.context.projectRulesStatusLoaded",
                      })}
                    </span>
                  </div>
                  {rule.status === "facts" && rule.facts ? (
                    <p className="mt-1 text-ui-xs text-foreground-subtle">
                      {intl.formatMessage(
                        { id: "chat.statusPanel.context.preview.rulesOverviewFactsSummary" },
                        {
                          scripts: String(rule.facts.scripts.length),
                          files: String(rule.facts.files.length),
                        },
                      )}
                    </p>
                  ) : null}
                </div>
              ))
            : (memories ?? []).map((mem) => (
                <div
                  key={mem.filename}
                  className={cn(
                    "rounded-lg border border-border/75 bg-surface/50 px-2.5 py-1.5 text-ui-xs",
                    mem.muted && "opacity-60",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 flex-1 font-medium text-foreground [overflow-wrap:anywhere]">
                      {mem.title}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1">
                      {mem.type ? (
                        <span className="rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: `chat.statusPanel.context.memoryType.${mem.type}`,
                          })}
                        </span>
                      ) : null}
                      {mem.muted ? (
                        <span className="rounded bg-warning/15 px-1.5 py-0.5 text-ui-xs text-warning">
                          {intl.formatMessage({
                            id: "chat.statusPanel.context.preview.memoryOverviewMuted",
                          })}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  {mem.description ? (
                    <p className="mt-1 text-ui-xs leading-4.5 text-foreground-subtle [overflow-wrap:anywhere]">
                      {mem.description}
                    </p>
                  ) : null}
                </div>
              ))}
          <p className="pt-0.5 text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({
              id:
                kind === "rules-overview"
                  ? "chat.statusPanel.context.preview.rulesOverviewHint"
                  : "chat.statusPanel.context.preview.memoryOverviewHint",
            })}
          </p>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

export function ContextPreviewModal({
  target,
  onClose,
  loadRulePreview,
  loadMemoryPreview,
}: {
  target: ContextPreviewModalTarget | null;
  onClose: () => void;
  loadRulePreview?: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
  loadMemoryPreview?: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Dialog open={target !== null} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent
        data-testid="status-panel-context-preview-dialog"
        className="max-w-lg gap-0 overflow-hidden p-0"
      >
        {target ? (
          <>
            <DialogHeader className="border-b border-border/75 bg-popover-header/75 px-4 py-3 pr-10 text-left">
              <DialogTitle className="text-ui-sm font-medium text-foreground">
                {target.kind === "rule" ? (
                  <RulePreviewHeaderContent rule={target.rule} />
                ) : (
                  <MemoryPreviewHeaderContent item={target.item} />
                )}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {target.kind === "rule"
                  ? intl.formatMessage(
                      { id: "chat.statusPanel.context.preview.openRuleDetail" },
                      { path: target.rule.displayPath },
                    )
                  : intl.formatMessage(
                      { id: "chat.statusPanel.context.preview.openMemoryDetail" },
                      { title: target.item.title },
                    )}
              </DialogDescription>
            </DialogHeader>
            <div className="lcode-panel-scroll max-h-[min(24rem,65dvh)] overflow-y-auto px-4 py-3">
              {target.kind === "rule" ? (
                <RulePreviewBody rule={target.rule} active loadRulePreview={loadRulePreview} />
              ) : (
                <MemoryPreviewBody
                  item={target.item}
                  active
                  loadMemoryPreview={loadMemoryPreview}
                />
              )}
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
