import type { WorktreeExecutionBinding, WorktreeResolvePreparation } from "@lcode/shared";

/** 准备恢复能力：Host 持有问题及决策，客户端只提交带版本的选择。 */
export interface WorktreePreparationRecovery {
  getExecutionBinding(scope: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<WorktreeExecutionBinding | null>;
  resolvePreparation(params: WorktreeResolvePreparation): Promise<WorktreeExecutionBinding>;
  resumePreparation(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    bindingId: string;
  }): Promise<WorktreeExecutionBinding>;
}
