import { useMemo, useRef, useState } from "react";
import { Clock3Icon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useIsOfficeMode } from "@/shared/hooks/useInterfaceMode.js";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu.js";
import type { ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import {
  buildConversationWorkMoments,
  hasConversationWorkMoments,
  latestConversationActivityRowId,
  conversationMomentTitle,
  type ConversationWorkMoment,
} from "./conversationWorkMoments.js";

const MENU_PAGE = 48;

export function ConversationMomentPicker({
  flowItems,
  startedAt,
  visibility,
  selected,
  onSelect,
}: {
  flowItems: readonly ConversationTurnFlowItem[];
  startedAt?: number;
  visibility: ConversationRowRenderContext;
  selected: ConversationWorkMoment | null;
  onSelect: (moment: ConversationWorkMoment | null) => void;
}) {
  const { intl } = useLCodeIntl();
  const office = useIsOfficeMode();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(MENU_PAGE);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const { messageStreamShowTodos, messageStreamShowReasoning, messageStreamFirstReasoningRowId } =
    visibility;
  const options = useMemo(
    () => ({
      messageStreamShowTodos,
      messageStreamShowReasoning,
      messageStreamFirstReasoningRowId,
    }),
    [messageStreamShowTodos, messageStreamShowReasoning, messageStreamFirstReasoningRowId],
  );
  // 折叠的长会话只需判定入口是否可用。用户打开菜单时再生成阶段名和时间，只挂载最近一页。
  const moments = useMemo(
    () =>
      open
        ? buildConversationWorkMoments(flowItems, startedAt, options, {
            readDocs: intl.formatMessage({ id: "chat.history.moment.readDocs" }),
            read: intl.formatMessage({ id: "chat.history.moment.read" }),
            editDocs: intl.formatMessage({ id: "chat.history.moment.editDocs" }),
            edit: intl.formatMessage({ id: "chat.history.moment.edit" }),
            execute: intl.formatMessage({ id: "chat.history.moment.execute" }),
            failed: (action) =>
              intl.formatMessage({ id: "chat.history.moment.failed" }, { action }),
          })
        : [],
    [flowItems, startedAt, options, intl, open],
  );
  if (!selected && !hasConversationWorkMoments(flowItems, options)) return null;
  const recent = moments.slice(-limit);
  // 重新打开时仅额外呈现较早的勾选项，避免为它挂载整段历史。
  const earlierSelection =
    selected &&
    moments
      .slice(0, Math.max(0, moments.length - limit))
      .find((moment) => moment.id === selected.id);
  const visibleMoments = earlierSelection ? [earlierSelection, ...recent] : recent;
  const hasAnyTime = visibleMoments.some((candidate) => Boolean(candidate.time));
  const label = intl.formatMessage({ id: "chat.history.moments" });
  const title = selected
    ? [selected.time, conversationMomentTitle(selected, office)].filter(Boolean).join(" · ")
    : label;
  const hasNew =
    selected &&
    selected.seenThroughRowId !== undefined &&
    latestConversationActivityRowId(flowItems, options, selected.seenThroughRowId) !== undefined;
  const back = intl.formatMessage({
    id: hasNew ? "chat.history.backToLatestUpdated" : "chat.history.backToLatest",
  });
  return (
    <div className="flex min-w-0 max-w-[55%] items-center gap-1">
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setLimit(MENU_PAGE);
            setHintOpen(false);
          }
        }}
      >
        <ControlHintTooltip
          title={title}
          side="top"
          open={Boolean(selected) && hintOpen && !open}
          onOpenChange={(next) => {
            const text = titleRef.current;
            setHintOpen(Boolean(next && !open && text && text.scrollWidth > text.clientWidth));
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={pickerRef}
              size="default"
              variant="outline"
              className={cn(
                "min-w-9 shrink gap-1.5 rounded-full px-2 text-ui-sm font-medium text-foreground-subtle hover:bg-hover aria-expanded:border-border-hover aria-expanded:bg-selected",
                selected && "border-border-hover bg-selected text-foreground",
              )}
              data-testid="conversation-moment-picker"
              aria-label={selected ? label + " · " + title : label}
            >
              <Clock3Icon aria-hidden className="size-3.5" />
              <span ref={titleRef} className="truncate">
                {title}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        {open && (
          <DropdownMenuContent
            align="end"
            sideOffset={6}
            collisionPadding={8}
            aria-label={label}
            className="h-64 w-88 min-w-0 overscroll-contain p-1.5 [scrollbar-gutter:stable]"
          >
            {moments.length > limit && (
              <DropdownMenuItem
                className="sticky top-0 z-10 bg-menu border-b border-border"
                onSelect={(event) => {
                  event.preventDefault();
                  setLimit((value) => value + MENU_PAGE);
                }}
              >
                {intl.formatMessage({ id: "chat.history.earlierMoments" })}
              </DropdownMenuItem>
            )}
            <DropdownMenuRadioGroup
              value={selected?.id ?? ""}
              onValueChange={(id) => {
                const moment = moments.find((candidate) => candidate.id === id);
                if (moment) {
                  onSelect({
                    ...moment,
                    seenThroughRowId: latestConversationActivityRowId(flowItems, options),
                  });
                }
              }}
            >
              {visibleMoments.map((moment) => (
                <DropdownMenuRadioItem
                  key={moment.id}
                  value={moment.id}
                  textValue={conversationMomentTitle(moment, office)}
                  className="items-start py-2 text-ui-sm leading-snug data-[state=checked]:bg-selected data-[state=checked]:font-medium"
                >
                  {hasAnyTime ? (
                    <div className="grid min-w-0 flex-1 grid-cols-[8ch_minmax(0,1fr)] items-baseline gap-2">
                      <span className="whitespace-nowrap text-foreground-subtle tabular-nums">
                        {moment.time ?? "—"}
                      </span>
                      <span className="border-s border-border ps-2">
                        {conversationMomentTitle(moment, office)}
                      </span>
                    </div>
                  ) : (
                    <span className="min-w-0 flex-1">
                      {conversationMomentTitle(moment, office)}
                    </span>
                  )}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      {selected && (
        <Button
          size="default"
          variant="ghost"
          // 窄屏先留出回到最新的文字空间，长时刻标题缩短为时钟入口。
          className="max-w-[calc(100%-2.5rem)] shrink-0 whitespace-normal text-start text-ui-sm text-foreground-subtle"
          aria-label={back}
          data-testid="conversation-moment-latest"
          onClick={(event) => {
            // 键盘触发后此按钮会卸载，提前把焦点交给会保留的入口。
            if (event.detail === 0) {
              const target = hasConversationWorkMoments(flowItems, options)
                ? pickerRef.current
                : event.currentTarget
                    .closest("[data-conversation-history-header]")
                    ?.querySelector<HTMLButtonElement>("[data-history-open]");
              target?.focus({ preventScroll: true });
            }
            onSelect(null);
          }}
        >
          <span className="min-w-0">{intl.formatMessage({ id: "chat.history.backToLatest" })}</span>
          {hasNew && (
            <span
              aria-hidden
              data-testid="conversation-moment-new-activity"
              className="size-1.5 shrink-0 rounded-full bg-primary"
            />
          )}
        </Button>
      )}
    </div>
  );
}
