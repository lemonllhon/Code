import type {
  WorktreeScope,
  CheckoutLease,
  IWorktreeHostService,
} from "#src/domains/workspace-git/worktree/contract.js";
import type {
  ExecutionSetSnapshot,
  ExecutionSetPrepareRequest,
  ExecutionSetRef,
  ProjectContextSnapshot,
} from "@lcode/shared";
/** 仅可信 CLI admission / Host 使用；UI 无法注入项目事实或伪造停止证明。 */
export interface ProjectExecutionSetHostActions {
  admitMemberSession(
    request: import("#src/domains/workspace-git/worktree/contract.js").WorktreePrepareRequest,
    binding: import("#src/domains/workspace-git/worktree/contract.js").WorktreeBinding,
    register: () => Promise<
      import("#src/domains/workspace-git/worktree/contract.js").WorktreeBinding
    >,
  ): Promise<import("#src/domains/workspace-git/worktree/contract.js").WorktreeBinding>;
  assertMemberExecution(
    binding: import("#src/domains/workspace-git/worktree/contract.js").WorktreeBinding,
  ): Promise<void>;
  getPreparation(
    request: WorktreeScope & { operationId: string },
  ): Promise<ExecutionSetSnapshot | null>;
  prepare(request: ExecutionSetPrepareRequest): Promise<ExecutionSetSnapshot>;
  synchronizeProject(
    request: WorktreeScope & {
      executionSetId: string;
      sessionId: string;
      projectContext: ProjectContextSnapshot;
    },
  ): Promise<ExecutionSetSnapshot>;
  attachSession(
    request: WorktreeScope & {
      executionSetId: string;
      sessionId: string;
      operationId: string;
      projectContext?: ProjectContextSnapshot;
    },
  ): Promise<ExecutionSetRef>;
  resolveContext(
    request: WorktreeScope & { executionSetId: string; sessionId: string; metadataOnly?: true },
  ): Promise<{
    reference: ExecutionSetRef;
    context: ProjectContextSnapshot;
    historicalScopes?: WorktreeScope[];
  }>;
  acquireExecution(
    request: WorktreeScope & {
      executionSetId: string;
      sessionId: string;
      ownerId: string;
      projectContext?: ProjectContextSnapshot;
    },
    permits?: Pick<IWorktreeHostService, "acquireCheckout" | "releaseCheckout">,
  ): Promise<CheckoutLease[]>;
}
