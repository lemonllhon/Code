import { createAppWorkflowRunReadFacade } from "../app/app-workflow-run-facade.js";
import { createWorkflowRunJournalReader } from "../app/dynamic-workflow-run-journal-reader.js";
import { resolveDynamicWorkflowJournalStore } from "../app/dynamic-workflow-run-journal.js";
import { resolveWorkflowConcurrencyCeiling } from "../app/workflow-concurrency-ceiling.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

/** 已校验会话的 journal 读面，无 runtime、执行 lease 或孤儿收敛。 */
export function createPersistedWorkflowReadFacade(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
) {
  const journal = resolveDynamicWorkflowJournalStore(context.deps.sessionStore);
  return createAppWorkflowRunReadFacade(
    journal
      ? createWorkflowRunJournalReader(
          {
            journal,
            parentSessionId: sessionId,
            artifactStore: context.deps.conversationReadPorts?.artifactStore,
            logger: context.logger,
          },
          resolveWorkflowConcurrencyCeiling,
        )
      : undefined,
  );
}
