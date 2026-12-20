import { useCallback, useMemo, useRef } from "react";
import type {
  CommandAck,
  CommandPayloadMap,
  TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";
import type { ComposerSubmissionConfig } from "@/features/composer/core/composerSubmissionConfig.js";
import type {
  ConversationComposerSendOptions,
  ConversationComposerSendResult,
} from "./ConversationComposer.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import { buildPlanSummaryText } from "./orchestrationLabels.js";

export type OrchestrationControlDispatcher = (
  type: "controlOrchestratedSubagent",
  payload: CommandPayloadMap["controlOrchestratedSubagent"],
  sessionId: string,
) => Promise<CommandAck>;

/**
 * 统一封装任务编排卡片与 SessionPane 之间的导入、一键执行与子任务控制桥接，
 * 确保提案卡「确认并立即执行」复用 Composer 提交与 Host 能力门禁同一路径，不新增旁路派发。
 */
export function useOrchestrationRowBridge(
  _workspacePath: string,
  _workspaceIdentity: string | undefined,
  sessionId: string | null | undefined,
  blocked: boolean,
  dispatchControl: OrchestrationControlDispatcher,
) {
  const executeRef = useRef<((plan: TaskOrchestration) => Promise<boolean>) | null>(null);
  const rowActions = useMemo<
    Pick<
      ConversationRowRenderContext,
      "onImportAssignments" | "onExecuteAssignments" | "onControlAssignment"
    >
  >(() => {
    if (!sessionId || blocked) return {};
    return {
      onExecuteAssignments: async (plan) => (await executeRef.current?.(plan)) === true,
      onControlAssignment: async (payload) => {
        const ack = await dispatchControl("controlOrchestratedSubagent", payload, sessionId);
        return ack.status === "accepted" || ack.status === "duplicate";
      },
    };
  }, [blocked, dispatchControl, sessionId]);

  const bindExecutor = useCallback(
    (
      createSubmissionFromComposer: () => ComposerSubmissionConfig | null,
      handleSendText: (
        text: string,
        options?: ConversationComposerSendOptions,
      ) => Promise<ConversationComposerSendResult>,
    ) => {
      executeRef.current = async (plan) => {
        if (!sessionId || blocked) return false;
        const submission = createSubmissionFromComposer();
        if (!submission) return false;
        const result = await handleSendText(buildPlanSummaryText(plan), {
          submission: { ...submission, orchestration: plan },
        });
        return result === "sent";
      };
    },
    [blocked, sessionId],
  );

  return { rowActions, bindExecutor };
}
