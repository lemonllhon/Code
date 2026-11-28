import { useMemo, useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { conversationWorkPhases } from "./conversationWorkOverview.js";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";

function WorkPhase({
  title,
  children,
  foldedPreview,
}: {
  title: string;
  children: () => ReactNode;
  foldedPreview?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex max-w-full items-center gap-2 text-left text-ui-base text-foreground-subtle"
      >
        <ChevronRightIcon
          aria-hidden
          className={open ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"}
        />
        <span className="break-words">{title}</span>
      </button>
      {open ? (
        <div className="pt-3">{children()}</div>
      ) : (
        foldedPreview && <div className="pt-3">{foldedPreview}</div>
      )}
    </div>
  );
}

export function ConversationWorkPhases({
  rows,
  livePreview,
  children,
}: {
  rows: readonly AssistantWorkRow[];
  livePreview?: { row: AssistantWorkRow; content: ReactNode };
  children: (rows: readonly AssistantWorkRow[], isLast: boolean) => ReactNode;
}) {
  const phases = useMemo(() => conversationWorkPhases(rows), [rows]);
  if (!phases.some((phase) => phase.title)) return children(rows, true);
  return (
    <div className="flex flex-col gap-3">
      {phases.map((phase, index) => {
        const first = phase.rows[0]!;
        const key = first.entityId ?? first.rowId;
        const render = () => children(phase.rows, index === phases.length - 1);
        return phase.title ? (
          <WorkPhase
            key={key}
            title={phase.title}
            foldedPreview={
              livePreview && phase.rows.includes(livePreview.row) ? livePreview.content : null
            }
          >
            {render}
          </WorkPhase>
        ) : (
          <div key={key}>{render()}</div>
        );
      })}
    </div>
  );
}
