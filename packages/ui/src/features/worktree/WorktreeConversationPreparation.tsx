import {
  useDraftExecutionStore,
  type DraftExecutionSelection,
} from "@/features/worktree/store/draftExecutionStore.js";
import { useWorktreePreparation } from "@/features/worktree/hooks/useWorktreePreparation.js";
import { ConversationUserInputBody } from "@/features/conversation/timeline/ConversationUserInputBody.js";
import { ConversationUserInputBubble } from "@/features/conversation/timeline/ConversationUserInputBubble.js";
import { ConversationUserInputContent } from "@/features/conversation/timeline/ConversationUserInputContent.js";
import { parseComposerPromptContexts } from "@/features/composer/core/composerPromptContexts.js";
import { DraftWorktreePreparation } from "./DraftWorktreePreparation.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";
import { DraftExecutionSetPreparation } from "./DraftExecutionSetPreparation.js";

export function hasDraftWorktreePreparation(draft: DraftExecutionSelection | undefined): boolean {
  return draft?.mode === "worktree" && Boolean(draft.requestId || draft.creationEnvelope);
}

export function DraftWorktreeConversation({
  workspacePath,
  workspaceIdentity,
  draftScope,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  draftScope?: string;
}) {
  const scope = draftScope ?? (workspaceIdentity?.trim() || workspacePath);
  const draft = useDraftExecutionStore((state) => state.drafts[scope]);
  if (!hasDraftWorktreePreparation(draft)) return null;
  const input = (draft?.creationEnvelope?.payload as { firstInput?: { text?: string } } | undefined)
    ?.firstInput;
  const execution = (
    draft?.creationEnvelope?.payload as
      | { execution?: { collaboration?: boolean; executionSetId?: string } }
      | undefined
  )?.execution;
  const collaboration =
    execution?.collaboration || execution?.executionSetId || draft?.executionSetId;
  const { visibleContent } = parseComposerPromptContexts(input?.text ?? "", {
    workspacePath,
    workspaceIdentity,
  });
  return (
    <section
      className="min-w-0 space-y-5 px-4 pt-8 pb-5 @md/conversation:px-6"
      data-testid="draft-worktree-conversation"
    >
      {visibleContent ? (
        // 原因：准备期间还没有 CLI 消息。预览只读冻结输入，不生成假 row 或历史操作。
        <div className="flex min-w-0 flex-col items-end" data-testid="worktree-pending-input">
          <ConversationUserInputBubble>
            <ConversationUserInputBody
              key={draft?.creationEnvelope?.commandId}
              contentText={visibleContent}
              rowId={0}
            >
              <ConversationUserInputContent text={visibleContent} />
            </ConversationUserInputBody>
          </ConversationUserInputBubble>
        </div>
      ) : null}
      {collaboration ? (
        <DraftExecutionSetPreparation
          draftScope={scope}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
        />
      ) : (
        <DraftWorktreePreparation
          draftScope={scope}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
        />
      )}
    </section>
  );
}

export function SessionWorktreePreparation({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
}) {
  const state = useWorktreePreparation(workspacePath, workspaceIdentity, undefined, sessionId);
  // 同目录分叉解析到父绑定，父工作树的创建过程不能冒充本会话的创建过程。
  if (
    state.binding?.taskId !== sessionId ||
    !state.binding.preparation ||
    ["deleting", "deleted"].includes(state.binding.status)
  )
    return null;
  return <WorktreePreparationCard binding={state.binding} error={state.error} />;
}
