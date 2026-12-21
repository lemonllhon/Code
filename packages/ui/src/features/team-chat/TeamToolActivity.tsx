import { useState } from "react";
import { ChevronDown, ChevronRight, Wrench } from "lucide-react";
import type { TeamMemberLiveTurn, TeamMessageToolSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type ToolActivity = NonNullable<TeamMemberLiveTurn["recentTools"]>[number];

function ToolLine({ activity }: { activity: ToolActivity }) {
  const { intl } = useLCodeIntl();
  return (
    <span className="inline-flex min-w-0 items-baseline gap-2">
      <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">
        {activity.tool}
        {activity.target ? <span className="ml-1.5 font-mono">{activity.target}</span> : null}
      </span>
      <span className={activity.status === "error" ? "shrink-0 text-destructive" : "shrink-0"}>
        {intl.formatMessage({ id: `teamChat.room.liveTool.${activity.status}` })}
      </span>
    </span>
  );
}

/** 展开状态只属于当前成员气泡或已结算的消息，明细始终读取最新群快照。 */
export function TeamToolActivity({
  summary,
}: {
  summary: TeamMemberLiveTurn | TeamMessageToolSummary;
}) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  if (!summary.toolCount) return null;

  const live = "phase" in summary;
  const details = live ? (summary.recentTools ?? []) : summary.details;
  const latest = live ? summary.recentTools?.at(-1) : undefined;
  const label = live
    ? intl.formatMessage(
        {
          id:
            summary.toolCount === 1
              ? "teamChat.room.liveToolCountOne"
              : "teamChat.room.liveToolCount",
        },
        { tools: summary.toolCount },
      )
    : intl.formatMessage(
        { id: "teamChat.room.toolSummary" },
        {
          tools: summary.toolCount,
          files: summary.editedFiles,
          seconds: Math.max(0.1, Number(((summary.elapsedMs ?? 0) / 1000).toFixed(1))),
        },
      );
  const expanded = open && details.length > 0;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="mt-1.5 max-w-full text-ui-xs text-foreground-muted">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {details.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid={live ? "team-live-tools-toggle" : undefined}
            aria-expanded={expanded}
            onClick={() => setOpen((previous) => !previous)}
            className="max-w-full bg-surface-subtle py-1 text-left text-ui-xs whitespace-normal pointer-coarse:min-h-10"
          >
            <Wrench className="size-3" />
            <span>{label}</span>
            <Chevron className="size-3" />
          </Button>
        ) : (
          <span>{label}</span>
        )}
        {!expanded && latest ? <ToolLine activity={latest} /> : null}
      </div>
      {expanded ? (
        <div className="mt-1 max-w-2xl rounded-md border border-border bg-background px-3 py-2">
          {details.length < summary.toolCount ? (
            <p className="mb-1">
              {intl.formatMessage(
                { id: live ? "teamChat.room.liveToolsShown" : "teamChat.room.savedToolsShown" },
                { count: details.length },
              )}
            </p>
          ) : null}
          <ul data-testid={live ? "team-live-tools-list" : undefined}>
            {details
              .slice()
              .reverse()
              .map((detail, index) => (
                <li key={index} className="flex py-0.5 [overflow-wrap:anywhere]">
                  {typeof detail === "string" ? detail : <ToolLine activity={detail} />}
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
