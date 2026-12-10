import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { useIsOfficeMode } from "@/shared/hooks/useInterfaceMode.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import type { ConversationWorkMomentVisibility } from "./conversationWorkMoments.js";
import { buildConversationWorkCollapsibleSections } from "./conversationWorkCollapsibleSections.js";

function WorkPhase({
  title,
  open,
  onToggle,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: () => ReactNode;
}) {
  return (
    <div data-work-phase-open={String(open)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "group/work-phase inline-flex min-h-7 max-w-full items-center gap-2 rounded-md py-0.5 text-left text-ui-base font-medium transition-colors",
          open ? "text-foreground" : "text-chat-tool-target/90 hover:text-foreground",
        )}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 transition-transform duration-150",
            open
              ? "rotate-90 text-foreground-subtle"
              : "text-foreground-subtlest group-hover/work-phase:text-foreground-subtle",
          )}
        />
        <span className="break-words">{title}</span>
      </button>
      {open && <div className="ml-2 mt-2 border-l border-border/80 pl-4 pb-1">{children()}</div>}
    </div>
  );
}

export function ConversationWorkPhases({
  rows,
  visibility,
  liveTextPreview,
  livePreview,
  children,
}: {
  rows: readonly AssistantWorkRow[];
  visibility?: ConversationWorkMomentVisibility;
  liveTextPreview?: { row: AssistantWorkRow; content: ReactNode };
  livePreview?: { row: AssistantWorkRow; content: ReactNode };
  children: (rows: readonly AssistantWorkRow[], isLast: boolean) => ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const office = useIsOfficeMode();
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string | number>>(() => new Set());
  const toggleSection = useCallback((key: string | number) => {
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const labels = useMemo(
    () => ({
      readDocs: intl.formatMessage({ id: "chat.history.moment.readDocs" }),
      read: intl.formatMessage({ id: "chat.history.moment.read" }),
      editDocs: intl.formatMessage({ id: "chat.history.moment.editDocs" }),
      edit: intl.formatMessage({ id: "chat.history.moment.edit" }),
      execute: intl.formatMessage({ id: "chat.history.moment.execute" }),
      failed: (action: string) =>
        intl.formatMessage({ id: "chat.history.moment.failed" }, { action }),
    }),
    [intl],
  );
  const visibilityKey = useMemo(
    () => ({
      messageStreamShowTodos: visibility?.messageStreamShowTodos,
      messageStreamShowReasoning: visibility?.messageStreamShowReasoning,
      messageStreamFirstReasoningRowId: visibility?.messageStreamFirstReasoningRowId,
    }),
    [
      visibility?.messageStreamShowTodos,
      visibility?.messageStreamShowReasoning,
      visibility?.messageStreamFirstReasoningRowId,
    ],
  );
  const sections = useMemo(
    () => buildConversationWorkCollapsibleSections(rows, visibilityKey, labels, office),
    [rows, visibilityKey, labels, office],
  );

  if (!sections.some((section) => section.kind === "collapsible")) return children(rows, true);

  const isRowHiddenInFoldedSection = (target: AssistantWorkRow): boolean => {
    const owner = sections.find((section) => section.rows.includes(target));
    return owner?.kind === "collapsible" && !openKeys.has(owner.key);
  };
  const showBottomText =
    liveTextPreview && isRowHiddenInFoldedSection(liveTextPreview.row)
      ? liveTextPreview.content
      : null;
  const showBottomProcess =
    livePreview && isRowHiddenInFoldedSection(livePreview.row) ? livePreview.content : null;

  return (
    <div className="flex flex-col gap-3">
      {sections.map((section, index) => {
        const render = () => children(section.rows, index === sections.length - 1);
        return section.kind === "collapsible" ? (
          <WorkPhase
            key={section.key}
            title={section.title}
            open={openKeys.has(section.key)}
            onToggle={() => toggleSection(section.key)}
          >
            {render}
          </WorkPhase>
        ) : (
          <div key={section.key}>{render()}</div>
        );
      })}
      {showBottomText}
      {showBottomProcess}
    </div>
  );
}
