import { useId, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import {
  type CommandPayloadMap,
  type WorkflowRunPendingQuestion,
  type WorkflowRunState,
  WORKFLOW_QUESTION_ANSWER_MAX_LENGTH,
  WORKFLOW_QUESTION_REJECTED_FAULT_PREFIX,
} from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type AnswerAck = { status: string; reasonCode?: string };
type Props = {
  sessionId: string;
  runs: readonly WorkflowRunState[];
  disabled?: boolean;
  hidden?: boolean;
  onAnswer: (input: CommandPayloadMap["resolveWorkflowQuestion"]) => Promise<AnswerAck>;
};
type Entry = { key: string; runId: string; question: WorkflowRunPendingQuestion };

function answerResult({ status, reasonCode }: AnswerAck) {
  if (!reasonCode && (status === "accepted" || status === "duplicate")) return "sent";
  switch (reasonCode) {
    case WORKFLOW_QUESTION_REJECTED_FAULT_PREFIX + "already_resolved":
      return "resolved";
    case WORKFLOW_QUESTION_REJECTED_FAULT_PREFIX + "unknown_question":
    case WORKFLOW_QUESTION_REJECTED_FAULT_PREFIX + "run_not_in_flight":
    case "proto.sessionNotFound":
      return "expired";
    // 老版本在解析信封时就会拒绝新命令，早于能力检查；不要让用户反复提交。
    case "proto.invalidPayload":
    case "fault.command.notImplemented":
    case "fault.command.capabilityUnsupported":
      return "unsupported";
    default:
      return "failed";
  }
}

export function WorkflowQuestionDock({ sessionId, runs, ...props }: Props) {
  const entries = runs.flatMap((run) =>
    run.status === "running"
      ? (run.pendingQuestions ?? []).map((question) => ({
          key: JSON.stringify([run.runId, question.qid]),
          runId: run.runId,
          question,
        }))
      : [],
  );
  return entries.length ? <Questions key={sessionId} entries={entries} {...props} /> : null;
}

type Controls = Pick<Props, "disabled" | "hidden" | "onAnswer">;

function Questions({ entries, ...controls }: Controls & { entries: Entry[] }) {
  const { intl } = useLCodeIntl();
  const [selected, setSelected] = useState(entries[0]!.key);
  const [folded, setFolded] = useState<Set<string>>();
  const index = Math.max(
    0,
    entries.findIndex(({ key }) => key === selected),
  );
  const current = entries[index]!;
  // 同一问题的快照会随工作流进度反复刷新。只在出现新问题时恢复展开。
  const collapsed = folded && entries.every(({ key }) => folded.has(key));
  const title = intl.formatMessage({ id: "workflow.question.title" });
  return (
    <section
      aria-label={title}
      hidden={controls.hidden}
      data-testid="workflow-question-dock"
      className="mb-2 min-w-0 rounded-xl border border-border bg-card px-3 py-2 text-ui-base text-foreground"
    >
      <div className="flex min-w-0 items-center gap-1">
        <MessageCircleQuestionIcon aria-hidden className="mr-1 size-4 shrink-0" />
        <span className="truncate font-medium">{title}</span>
        <span className="mr-auto truncate text-ui-sm text-foreground-subtle">
          {current.question.actorName ??
            intl.formatMessage({ id: "chat.toolCall.workflow.graph.lane.anonymous" })}
        </span>
        {entries.length > 1 && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={intl.formatMessage({ id: "workflow.question.previous" })}
              data-testid="workflow-question-prev"
              onClick={() => setSelected(entries.at(index - 1)!.key)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="shrink-0 text-ui-sm tabular-nums">
              {index + 1}/{entries.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={intl.formatMessage({ id: "workflow.question.next" })}
              data-testid="workflow-question-next"
              onClick={() => setSelected(entries[(index + 1) % entries.length]!.key)}
            >
              <ChevronRightIcon />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={!collapsed}
          aria-label={intl.formatMessage({
            id: collapsed ? "workflow.question.expand" : "workflow.question.collapse",
          })}
          data-testid="workflow-question-toggle"
          onClick={() => setFolded(collapsed ? undefined : new Set(entries.map(({ key }) => key)))}
        >
          {collapsed ? <ChevronDownIcon /> : <ChevronUpIcon />}
        </Button>
      </div>
      {/* 按原运行与问题挂载编辑器，切题保留草稿。投影撤题即卸载，迟到的回执不会影响下一题。 */}
      {entries.map((entry) => (
        <QuestionEditor
          key={entry.key}
          {...controls}
          entry={entry}
          hidden={controls.hidden || collapsed || entry !== current}
        />
      ))}
    </section>
  );
}

function QuestionEditor({ entry, disabled, hidden, onAnswer }: Controls & { entry: Entry }) {
  const { intl } = useLCodeIntl();
  const questionId = useId();
  const { runId, question } = entry;
  const [value, setValue] = useState("");
  const [state, setState] = useState<ReturnType<typeof answerResult> | "sending">();
  const sending = useRef(false);
  if (hidden) return null;
  const locked = disabled || (state !== undefined && state !== "failed");
  const edit = (text: string) => {
    setValue(text);
    setState(undefined);
  };
  const submit = async () => {
    // 仅用 trim 判空，代码片段的缩进和换行也是用户回答的一部分。
    if (locked || sending.current || !value.trim()) return;
    sending.current = true;
    setState("sending");
    try {
      setState(answerResult(await onAnswer({ runId, qid: question.qid, answer: value })));
    } catch {
      setState("failed");
    } finally {
      sending.current = false;
    }
  };
  const message = disabled ? "syncing" : (state ?? "hint");
  const error = message === "failed" || message === "unsupported";
  return (
    <div className="max-h-[38dvh] space-y-2 overflow-y-auto overscroll-contain py-1 [overflow-wrap:anywhere]">
      <div
        id={questionId}
        aria-live="polite"
        data-testid="workflow-question-text"
        className="whitespace-pre-wrap font-medium"
      >
        {question.question}
      </div>
      {question.context && (
        <p className="whitespace-pre-wrap text-ui-sm text-foreground-subtle">{question.context}</p>
      )}
      {question.options?.length ? (
        <div className="flex flex-wrap gap-1.5">
          {question.options.map((option) => (
            <Button
              type="button"
              key={option}
              variant={value === option ? "secondary" : "outline"}
              className="max-w-full whitespace-normal py-1 text-left"
              aria-pressed={value === option}
              data-testid="workflow-question-option"
              disabled={locked}
              onClick={() => edit(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      ) : null}
      <Textarea
        data-testid="workflow-question-answer"
        aria-labelledby={questionId}
        rows={2}
        maxLength={WORKFLOW_QUESTION_ANSWER_MAX_LENGTH}
        placeholder={intl.formatMessage({ id: "workflow.question.placeholder" })}
        disabled={locked}
        value={value}
        onChange={(event) => edit(event.target.value)}
        className="max-h-32 min-h-12 text-mobile-input-safe md:text-ui-base"
      />
      <div className="flex items-center justify-between gap-2">
        <span
          role={error ? "alert" : "status"}
          data-testid={error ? "workflow-question-error" : undefined}
          className={error ? "text-ui-sm text-destructive" : "text-ui-sm text-foreground-subtle"}
        >
          {intl.formatMessage({ id: `workflow.question.${message}` })}
        </span>
        <Button
          type="button"
          data-testid="workflow-question-submit"
          disabled={locked || !value.trim()}
          onClick={() => void submit()}
        >
          {intl.formatMessage({ id: "workflow.question.submit" })}
        </Button>
      </div>
    </div>
  );
}
