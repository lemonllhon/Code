import type { Event } from "@lcode/rpc";
import type { WorktreeScope } from "../worktree/contract.js";
import type { ExecutionSetSnapshot } from "@lcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface IProjectExecutionSetService {
  capabilities(): Promise<{
    protocolVersion: 1;
    multiRepository: true;
    emptyDeletion?: true;
    deletion?: true;
    memberWorktreeChoices?: true;
    sessionPreviewScope?: true;
  }>;
  /** 经工作集 owner 停止消费者，再复用 WorktreeService discard；失败保留同操作 journal。 */
  delete?(
    request: WorktreeScope & {
      executionSetId: string;
      expectedRevision: number;
      operationId: string;
    },
  ): Promise<void>;
  /** 只移除已归档且无资源/会话的计划，保留拒绝旧请求的墓碑；不删除用户文件。 */
  deleteEmpty?(
    request: WorktreeScope & { executionSetId: string; expectedRevision: number },
  ): Promise<void>;
  get(request: WorktreeScope & { executionSetId: string }): Promise<ExecutionSetSnapshot | null>;
  getSessionPreviewScope?(
    request: WorktreeScope & {
      executionSetId: string;
      sessionId: string;
      reference: import("@lcode/shared").ExecutionSetRef;
    },
  ): Promise<import("@lcode/shared").SessionPreviewScope>;
  list(request: WorktreeScope): Promise<ExecutionSetSnapshot[]>;
  bindings(
    request: WorktreeScope & { executionSetId: string },
  ): Promise<import("@lcode/shared").ExecutionSetRepositoryView[]>;
  retry(
    request: WorktreeScope & { executionSetId: string; operationId: string },
  ): Promise<ExecutionSetSnapshot>;
  rename(
    request: WorktreeScope & {
      executionSetId: string;
      name: string;
      expectedRevision: number;
      operationId: string;
    },
  ): Promise<ExecutionSetSnapshot>;
  archive(
    request: WorktreeScope & {
      executionSetId: string;
      operationId: string;
      acknowledgeIgnoredFiles?: boolean;
    },
  ): Promise<ExecutionSetSnapshot>;
  restore(
    request: WorktreeScope & { executionSetId: string; operationId: string },
  ): Promise<ExecutionSetSnapshot>;
  onDidChange: Event<ExecutionSetSnapshot>;
}
export type ProjectExecutionSetHostService = IProjectExecutionSetService &
  import("./hostContract.js").ProjectExecutionSetHostActions;
/** 仅表示已校验来源的工作集中缺少该会话的整组关联。 */
export class ExecutionSetSessionNotAttachedError extends Error {
  constructor() {
    super("Session is not attached to this execution set");
    this.name = "ExecutionSetSessionNotAttachedError";
  }
}
export const IProjectExecutionSetService =
  createServiceDescriptor<IProjectExecutionSetService>("projectExecutionSet");
