import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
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
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="inline-flex max-w-full items-center gap-2 text-left text-ui-base text-foreground-subtle"
      >
        <ChevronRightIcon
          aria-hidden
          className={open ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"}
        />
        <span className="break-words">{title}</span>
      </button>
      {open && <div className="pt-3">{children()}</div>}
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
