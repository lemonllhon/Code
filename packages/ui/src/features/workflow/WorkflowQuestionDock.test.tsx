import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkflowRunState } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { WorkflowQuestionDock } from "./WorkflowQuestionDock.js";
import { workflowRunEventLines } from "./run-pane/workflowRunPanel.js";

const run: WorkflowRunState = {
  runId: "active",
  status: "running",
  usage: { spentTokens: 0, nodesUsed: 0 },
  actors: [],
  nodes: [],
  lastEventSequence: 1,
  pendingQuestions: [
    { qid: "q1", actorName: "Planner", question: "Pick A or B?", context: "Notes" },
  ],
};

test("the run history distinguishes a withdrawn question from an answer", () => {
  const [withdrawn] = workflowRunEventLines(
    [{ sequence: 2, type: "escalation-withdrawn", payload: { qid: "q1" } }],
    ({ id }) => id,
  );
  assert.equal(withdrawn?.label, "chat.toolCall.workflow.run.event.escalationWithdrawn");
  assert.equal(withdrawn?.detail, "q1");
});

function render(runs: WorkflowRunState[], disabled = false) {
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <WorkflowQuestionDock
        sessionId="parent"
        runs={runs}
        disabled={disabled}
        onAnswer={async () => assert.fail("render must not answer")}
      />
    </LCodeIntlProvider>,
  );
}

test("a pending question opens immediately without guessing choices or stealing keyboard focus", () => {
  const html = render([run]);
  assert.match(html, /Planner/);
  assert.match(html, /Pick A or B/);
  assert.match(html, /Notes/);
  assert.match(html, /workflow-question-answer/);
  assert.match(html, /aria-expanded="true"/);
  assert.doesNotMatch(html, /autofocus|workflow-question-option/i);
  assert.match(html, /<button[^>]*disabled[^>]*>提交回答/);
});

test("explicit options remain editable, while stale and settled runs cannot be answered", () => {
  const choices = {
    ...run,
    pendingQuestions: [{ qid: "q2", question: "Pick", options: ["A", "B"] }],
  };
  const html = render([choices, run]);
  assert.equal(html.match(/data-testid="workflow-question-option"/g)?.length, 2);
  assert.match(html, /workflow-question-next/);
  assert.match(render([choices], true), /<textarea[^>]*disabled/);
  for (const status of ["completed", "stopped", "errored"] as const) {
    assert.equal(render([{ ...run, status }]), "");
  }
  assert.equal(render([{ ...run, pendingQuestions: [] }]), "");
});
