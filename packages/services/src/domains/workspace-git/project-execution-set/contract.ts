import { z } from "zod";
import type { Event } from "@lcode/rpc";
import type { WorktreeScope } from "#src/domains/workspace-git/worktree/contract.js";
import {
  executionSetScopeSchema,
  MAX_EXECUTION_SET_BINDING_HISTORY,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

const id = z.string().regex(/^[a-f0-9]{32}$/);
const text = z.string().trim().min(1).max(32768);

export const sessionPreviewMemberSchema = executionSetScopeSchema.extend({
  memberId: text,
  repositoryId: id,
  bindingId: id,
  sourcePath: text,
  active: z.boolean(),
});
export type SessionPreviewMember = z.infer<typeof sessionPreviewMemberSchema>;

export const sessionPreviewScopeSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    revision: z.number().int().nonnegative(),
    execution: executionSetScopeSchema,
    members: z.array(sessionPreviewMemberSchema).max(MAX_EXECUTION_SET_BINDING_HISTORY * 20),
  }),
  z.strictObject({
    status: z.enum(["unattached", "referenceMismatch", "unavailable"]),
    member: text.optional(),
  }),
]);
export type SessionPreviewScope = z.infer<typeof sessionPreviewScopeSchema>;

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
  ): Promise<SessionPreviewScope>;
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
