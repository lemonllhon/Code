import { useMemo, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { Button } from "@/components/ui/button.js";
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
          if (next) setLimit(MENU_PAGE);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            size="xs"
            variant="ghost"
            className="min-w-0 shrink text-foreground-subtle"
            data-testid="conversation-moment-picker"
            aria-label={selected ? label + " · " + title : label}
            title={title}
          >
            <span className="truncate">{title}</span>
            <ChevronDownIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        {open && (
          <DropdownMenuContent
            align="end"
            sideOffset={4}
            collisionPadding={8}
            aria-label={label}
            className="h-64 w-88 min-w-0 overscroll-contain [scrollbar-gutter:stable]"
          >
            {moments.length > limit && (
              <DropdownMenuItem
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
              {moments.slice(-limit).map((moment) => (
                <DropdownMenuRadioItem
                  key={moment.id}
                  value={moment.id}
                  textValue={conversationMomentTitle(moment, office)}
                  className="items-start text-ui-sm leading-snug"
                >
                  <div className="grid min-w-0 flex-1 grid-cols-[8ch_minmax(0,1fr)] items-baseline gap-2">
                    <span className="whitespace-nowrap text-foreground-subtle tabular-nums">
                      {moment.time}
                    </span>
                    <span>{conversationMomentTitle(moment, office)}</span>
                  </div>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      {selected && (
        <Button
          size="xs"
          variant="ghost"
          className="min-w-0 shrink text-foreground-subtle"
          title={back}
          data-testid="conversation-moment-latest"
          onClick={() => onSelect(null)}
        >
          <span className="truncate">{back}</span>
        </Button>
      )}
    </div>
  );
}
