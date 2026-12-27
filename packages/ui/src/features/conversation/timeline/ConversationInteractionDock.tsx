import type { ComponentProps } from "react";
import { WorkflowQuestionDock } from "@/features/workflow/WorkflowQuestionDock.js";
import type { WorkflowTimelineDisplay } from "@/features/workflow/timeline/timeline-activity.js";
import { currentSessionInteraction, V4InteractionDialogs } from "./V4InteractionDialogs.js";

type Props = ComponentProps<typeof V4InteractionDialogs> & {
  workflowDisplay: WorkflowTimelineDisplay;
  executionRecoveryBlocked: boolean;
  onWorkflowAnswer: ComponentProps<typeof WorkflowQuestionDock>["onAnswer"];
};

export function ConversationInteractionDock({
  workflowDisplay,
  executionRecoveryBlocked,
  onWorkflowAnswer,
  ...props
}: Props) {
  const { sessionId, workspaceIdentity, workspacePath, remoteSessionId, snapshot } = props;
  const { currentSnapshot, pending } = currentSessionInteraction(sessionId, snapshot);
  const runs = currentSnapshot?.workflowRuns?.runs;
  return (
    <>
      <V4InteractionDialogs {...props} />
      {/* 原工作流提问不在 pendingInteractions 中。审批和主代理问答优先，暂时隐藏期间保留草稿。 */}
      {runs?.length ? (
        <WorkflowQuestionDock
          key={JSON.stringify([workspaceIdentity?.trim() || workspacePath, remoteSessionId])}
          sessionId={sessionId}
          runs={runs}
          hidden={executionRecoveryBlocked || Boolean(pending)}
          disabled={workflowDisplay.stale || workflowDisplay.syncing}
          onAnswer={onWorkflowAnswer}
        />
      ) : null}
    </>
  );
}
