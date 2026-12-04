import { Button, Label, OptionSelect } from "@lcode/ui/controls";
import { Database, FileJson, Radio } from "lucide-react";
import type { ProjectSummary, SourceStatus, TraceSummary } from "./shared";
import { type DebugView, viewLabels } from "./debug-view-model";
import { type ObservationEventState, useDelayedVisible } from "./observation-hooks";
import { formatTime } from "./debug-format";

export function ViewTabs(props: { activeView: DebugView; onChange: (view: DebugView) => void }) {
  return (
    <nav className="view-tabs" aria-label="调试视图">
      {(Object.keys(viewLabels) as DebugView[]).map((view) => {
        const active = props.activeView === view;
        return (
          <Button
            aria-current={active ? "page" : undefined}
            className={active ? "view-tab active" : "view-tab"}
            key={view}
            onClick={() => props.onChange(view)}
            size="sm"
            type="button"
            variant={active ? "secondary" : "ghost"}
          >
            {viewLabels[view]}
          </Button>
        );
      })}
    </nav>
  );
}

export function ProjectSelect(props: {
  projects: ProjectSummary[];
  value: string;
  onChange: (value: string) => void;
}) {
  const options = [
    { value: "", label: "全部项目" },
    ...props.projects.map((project) => ({
      value: project.projectId,
      label: `${project.label}（${project.sessionCount}）`,
    })),
  ];

  return (
    <div className="debug-field">
      <Label className="debug-field-label" htmlFor="debug-project-select">
        项目
      </Label>
      <OptionSelect
        className="h-9 w-full"
        id="debug-project-select"
        label="项目"
        onChange={props.onChange}
        options={options}
        value={props.value}
      />
    </div>
  );
}

export function TraceSelect(props: {
  traces: TraceSummary[];
  value: string;
  onChange: (traceId: string) => void;
}) {
  const options = [
    { value: "", label: "选择 Trace" },
    ...props.traces.map((trace) => ({
      value: trace.traceId,
      label: `${trace.traceId} - ${trace.firstUserMessage ?? "没有观察到用户消息"}`,
    })),
  ];

  return (
    <div className="debug-field">
      <Label className="debug-field-label" htmlFor="debug-trace-select">
        Trace
      </Label>
      <OptionSelect
        className="h-9 w-full"
        id="debug-trace-select"
        label="Trace"
        onChange={props.onChange}
        options={options}
        value={props.value}
      />
    </div>
  );
}

export function SourceBar({
  sources,
  loading,
  live,
}: {
  sources: SourceStatus[];
  loading: boolean;
  live: ObservationEventState;
}) {
  const showLoading = useDelayedVisible(loading, 180);
  return (
    <section className="source-bar" aria-label="观测数据源">
      <div className={`source-pill live ${live.connected ? "ready" : "muted"}`}>
        <Radio size={16} />
        <div>
          <strong>{live.connected ? "实时推送" : "实时重连"}</strong>
          <span>
            {live.lastChangeAt
              ? `最近更新 ${formatTime(live.lastChangeAt)}`
              : `${live.watchedPathCount} 个路径`}
          </span>
        </div>
        {live.error ? <small>{live.error}</small> : <small>SSE</small>}
      </div>
      {sources.map((source) => (
        <div className={`source-pill ${source.available ? "ready" : "muted"}`} key={source.kind}>
          {source.kind === "sqlite" ? <Database size={16} /> : <FileJson size={16} />}
          <div>
            <strong>{source.label}</strong>
            <span>{source.recordCount} 条记录</span>
          </div>
          {source.warning ? <small>{source.warning}</small> : null}
        </div>
      ))}
      <div className={`loading-dot ${showLoading ? "visible" : ""}`} aria-hidden={!showLoading}>
        加载中
      </div>
    </section>
  );
}
