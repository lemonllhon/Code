import { useState } from "react";
import type { WorkflowRunState } from "@lcode/shared/lcode-protocol-v4";
import { WorkflowQuestionDock } from "@/features/workflow/WorkflowQuestionDock.js";
import { lease, sendScene } from "./workflow-execution-progress-runtime.js";

type AnswerInput = { runId: string; qid: string; answer: string };
type AnswerAck = { status: string; reasonCode?: string };

export function QuestionFixture({
  run,
  syncing,
  active,
}: {
  run: WorkflowRunState;
  syncing: boolean;
  active: boolean;
}) {
  const [readonly, setReadonly] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [pending, setPending] = useState<{
    input: AnswerInput;
    resolve: (ack: AnswerAck) => void;
  }>();
  const questions = run.pendingQuestions ?? [];
  // 显式控制命令返回和主代理抢先回答的顺序。只有投影帧能撤下问题。
  const remove = (qid: string) =>
    sendScene(
      "question",
      questions.filter((q) => q.qid !== qid),
    );
  const settle = (ack: AnswerAck) => {
    if (!pending) return;
    pending.resolve(ack);
    setPending(undefined);
    if (ack.status === "accepted") remove(pending.input.qid);
  };
  return (
    <>
      <WorkflowQuestionDock
        runs={[run]}
        sessionId={lease.sessionId}
        disabled={syncing || readonly}
        onAnswer={(input) => {
          setAttempts((count) => count + 1);
          return new Promise<AnswerAck>((resolve) => setPending({ input, resolve }));
        }}
      />
      {active && (
        <section data-testid="fixture-questions" className="min-w-0 space-y-2">
          <div className="flex flex-wrap gap-2 text-ui-sm">
            <button type="button" onClick={() => sendScene("question", questions)}>
              Refresh questions
            </button>
            <button
              type="button"
              onClick={() =>
                sendScene("question", [
                  ...questions,
                  {
                    qid: "fixture-choice",
                    actorName: "Reviewer",
                    question: "Which scope?",
                    context: "Choose one scope or provide your own.",
                    options: ["Only tests", "Include implementation", "a".repeat(200)],
                    askedAt: Date.now(),
                  },
                ])
              }
            >
              Add question
            </button>
            <button type="button" onClick={() => setReadonly((value) => !value)}>
              {readonly ? "Enable answers" : "Read only"}
            </button>
            {pending && (
              <>
                <button type="button" onClick={() => settle({ status: "accepted" })}>
                  Accept answer
                </button>
                <button
                  type="button"
                  onClick={() => settle({ status: "failed", reasonCode: "fault.network" })}
                >
                  Fail answer
                </button>
                <button
                  type="button"
                  onClick={() => settle({ status: "rejected", reasonCode: "proto.invalidPayload" })}
                >
                  Legacy runtime
                </button>
                <button type="button" onClick={() => remove(pending.input.qid)}>
                  Agent answered
                </button>
                <button
                  type="button"
                  onClick={() =>
                    settle({
                      status: "rejected",
                      reasonCode: "fault.command.workflowQuestionRejected.already_resolved",
                    })
                  }
                >
                  Reject late answer
                </button>
              </>
            )}
          </div>
          <output
            data-testid="fixture-answer"
            data-attempts={attempts}
            className="block break-all text-ui-xs"
          >
            {pending && JSON.stringify(pending.input)}
          </output>
        </section>
      )}
    </>
  );
}
