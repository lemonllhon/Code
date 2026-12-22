import { createContext, useContext, useMemo, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { SessionActivitySummary } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl, type IntlInstance } from "@/shared/i18n/IntlProvider.js";

interface BackgroundCounts {
  terminals: number;
  agents: number;
  workflows: number;
}

const WaitBackgroundContext = createContext<BackgroundCounts | null>(null);

// 面板已按 childSessionId/runId 合并后台投影。仅等待行订阅去重后的数量，
// 避免把高频变化写入全量历史行共用的 rowContext。
export function ConversationWaitBackground({
  terminals,
  agents,
  workflows,
  children,
}: BackgroundCounts & { children: ReactNode }) {
  const counts = useMemo(() => ({ terminals, agents, workflows }), [terminals, agents, workflows]);
  return <WaitBackgroundContext.Provider value={counts}>{children}</WaitBackgroundContext.Provider>;
}

type Fact = [label: string, value: string | number];

function waitFacts(
  activity: SessionActivitySummary,
  background: BackgroundCounts | null,
  intl: IntlInstance,
) {
  const work = activity.waitWork;
  const results: Fact[] = [];
  const running: Fact[] = [];
  const label = (id: string) => intl.formatMessage({ id });
  if (work?.changedFiles) {
    results.push([
      label("chat.wait.files"),
      work.additions !== undefined && work.deletions !== undefined
        ? `${work.changedFiles}  +${work.additions} −${work.deletions}`
        : work.changedFiles,
    ]);
  }
  // 只有最近这批编辑有前后诊断对比时才显示数字，未检查不能说成“新增 0”。
  if (work?.comparedEdits && work.newDiagnostics !== undefined) {
    results.push([label("chat.wait.diagnostics"), work.newDiagnostics]);
  }
  if (work?.outlines) results.push([label("chat.wait.outlines"), work.outlines]);
  if (work?.memoryMatches) results.push([label("chat.wait.memory"), work.memoryMatches]);
  if (work?.historyMatches) results.push([label("chat.wait.history"), work.historyMatches]);
  if (work?.comparedEdits) results.push([label("chat.wait.compared"), work.comparedEdits]);
  if (background?.terminals) running.push([label("chat.wait.terminals"), background.terminals]);
  if (background?.agents) running.push([label("chat.wait.agents"), background.agents]);
  if (background?.workflows) running.push([label("chat.wait.workflows"), background.workflows]);
  const total = background ? background.terminals + background.agents + background.workflows : 0;
  const backgroundLabel = total
    ? intl.formatMessage({ id: "chat.wait.background" }, { count: total })
    : undefined;
  const stalled = activity.waitStage === "stalled";
  const stage = activity.waitStage && label(stalled ? "chat.wait.stalled" : "chat.wait.streaming");
  // 只让最有用的几项占据原来的一行。停滞事件优先，普通流事件在有工作时收进详情。
  const visible = results
    .slice(0, backgroundLabel ? 2 : 3)
    .map(([name, value]) => `${name} ${value}`);
  if (backgroundLabel) visible.push(backgroundLabel);
  if (stage && (stalled || !visible.length)) visible.unshift(stage);
  return { results, running, backgroundLabel, stage, summary: visible.slice(0, 3).join(" · ") };
}

function WaitCounts({ rows }: { rows: readonly Fact[] }) {
  if (!rows.length) return null;
  return (
    <dl className="flex min-w-0 flex-col gap-1.5 text-ui-sm">
      {rows.map(([name, value]) => (
        <div key={name} className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-foreground-subtle">{name}</dt>
          <dd className="min-w-0 text-right font-medium break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ConversationModelWait({
  activity,
  fallback,
  duration,
  tokens,
}: {
  activity: SessionActivitySummary;
  fallback: string;
  duration: string | null;
  tokens?: string;
}) {
  const { intl } = useLCodeIntl();
  const background = useContext(WaitBackgroundContext);
  const { summary, results, running, stage, backgroundLabel } = useMemo(
    () => waitFacts(activity, background, intl),
    [activity, background, intl],
  );
  if (!summary) return <span className="min-w-0 truncate tabular-nums">{fallback}</span>;
  const title = intl.formatMessage({ id: "chat.wait.details" });
  const context = tokens && intl.formatMessage({ id: "chat.wait.context" }, { tokens });
  const elapsed = duration && intl.formatMessage({ id: "chat.wait.elapsed" }, { duration });

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          data-testid="conversation-wait-details"
          type="button"
          size="sm"
          variant="ghost"
          className="min-w-0 shrink justify-start gap-1.5 border-0 px-0.5 py-0 leading-normal font-normal text-foreground-subtle tabular-nums"
          aria-label={title}
          aria-description={summary}
        >
          <span className="min-w-0 truncate">{summary}</span>
          {context && (
            <span className="hidden shrink-0 text-ui-sm @sm/work-card:inline">{context}</span>
          )}
          {elapsed && (
            <span aria-live="off" className="shrink-0 text-ui-sm">
              {elapsed}
            </span>
          )}
          <ChevronDownIcon aria-hidden className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-testid="conversation-wait-popover"
        aria-label={title}
        align="start"
        side="top"
        collisionPadding={8}
        className="gap-2 p-3 tabular-nums"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="font-medium">{title}</span>
          {elapsed && <span className="text-ui-sm text-foreground-subtle">{elapsed}</span>}
        </div>
        {(stage || context) && (
          <div className="flex flex-wrap justify-between gap-1 text-ui-sm text-foreground-subtle">
            {stage && (
              <span className={activity.waitStage === "stalled" ? "text-warning" : undefined}>
                {stage}
              </span>
            )}
            {context && <span>{context}</span>}
          </div>
        )}
        <WaitCounts rows={results} />
        {backgroundLabel && (
          <>
            <div className="border-t border-border pt-2 text-ui-sm font-medium">
              {backgroundLabel}
            </div>
            <WaitCounts rows={running} />
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
