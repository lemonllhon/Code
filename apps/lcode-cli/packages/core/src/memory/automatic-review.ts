import { createHash } from "node:crypto";
import {
  isFileSystemPortError,
  MEMORY_LEARNING_REQUEST_MS,
  ProjectMemoryReviewDraftSchema,
  ProjectMemoryReviewItemSchema,
  ProjectMemoryVerificationSchema,
  type ProjectMemoryReview,
  type ProjectMemoryReviewDraft,
  type MemoryLearningLease,
} from "@lcode/contracts";
import type { ToolExecutionContext } from "../tool/types.js";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { runAutomaticReviewSegments } from "./automatic-review-segments.js";
import { MemoryReviewError, runReviewModelPhase, throwIfReviewAborted } from "./review-common.js";
import { readValidatedMemoryReviewSources } from "./review-validation.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import {
  withAutomaticMemoryLearning,
  type PreparedReviewSessions,
} from "./automatic-review-learning.js";

export interface AutomaticMemoryReviewResult {
  status: "completed" | "no-change" | "skipped";
  proposalId?: string;
  partial?: boolean;
  appliedCount: number;
  rejectedCount: number;
  conflictCount: number;
  evidenceSegmentCount?: number;
  modelRequestCount?: number;
  skippedReason?:
    | "history-full"
    | "reviews-full"
    | "preimages-full"
    | "recovery-required"
    | "already-consumed"
    | "learning-busy"
    | "learning-full";
  policyReason?: "no-user-prose" | "foreground-review" | "direct-memory-write";
}

export async function runAutomaticMemoryReview(input: {
  query: string;
  context: ToolExecutionContext;
}): Promise<AutomaticMemoryReviewResult> {
  const context = { ...input.context };
  context.observeMemoryReviewPhase?.("admission");
  if (
    context.reviewMode === "incremental" &&
    context.sessionStore?.readMemoryReviewEvidence &&
    !context.reviewSegment
  )
    return runAutomaticReviewSegments(context, (segment) =>
      runAutomaticMemoryReview({ ...input, context: segment }),
    );
  const port = context.fileSystemPort?.projectMemory;
  const rootDir = context.memoryRoot;
  if (!port || !rootDir) throw new MemoryReviewError("unavailable");
  throwIfReviewAborted(context);
  const capacity = await port.inspectCapacity(rootDir, {
    signal: context.abortSignal,
    trace: context.traceContext,
  });
  if (!capacity.available) {
    return {
      status: "no-change",
      appliedCount: 0,
      rejectedCount: 0,
      conflictCount: 0,
      ...(capacity.reason ? { skippedReason: capacity.reason } : {}),
    };
  }
  return withAutomaticMemoryLearning(context, (preparedSessions, learningLease) =>
    applyAutomaticMemoryReview({ ...input, context, preparedSessions, learningLease }),
  );
}

async function applyAutomaticMemoryReview(input: {
  query: string;
  context: ToolExecutionContext;
  preparedSessions?: PreparedReviewSessions;
  learningLease?: MemoryLearningLease;
}): Promise<AutomaticMemoryReviewResult> {
  const { context } = input;
  const port = context.fileSystemPort!.projectMemory!;
  const rootDir = context.memoryRoot!;
  context.observeMemoryReviewPhase?.("generation");
  // 根因：后台增量学习的 generation 与 verification 两次串行模型请求过去共享同一个 120s segment 超时，
  // 导致 generation 耗时 60–80s 后 verification 预算被饿死（实测 3/3 request_timeout 均死在核验阶段）。
  // 修复依据：增量模式两阶段各自绑定独立单请求超时 MEMORY_LEARNING_REQUEST_MS；全量前景模式保持调用方原 signal。
  const phaseContext = () =>
    context.reviewMode === "incremental"
      ? {
          ...context,
          abortSignal: AbortSignal.any([
            context.abortSignal,
            AbortSignal.timeout(MEMORY_LEARNING_REQUEST_MS),
          ]),
        }
      : context;
  const draft = ProjectMemoryReviewDraftSchema.parse(
    await runReviewModelPhase("generation", () =>
      generateMemoryReviewDraft({ ...input, context: phaseContext() }),
    ),
  );
  if (draft.items.length === 0) {
    return {
      status: "no-change",
      appliedCount: 0,
      rejectedCount: 0,
      conflictCount: 0,
      ...(context.sessionMemoryCommandId ? { partial: draft.partial } : {}),
      ...(context.reviewMode === "incremental" ? { modelRequestCount: 1 } : {}),
    };
  }

  // 第二次请求只有冻结候选和实际来源，不继承生成者的对话/推理；模型没有写端口。
  context.observeMemoryReviewPhase?.("verification");
  const verification = ProjectMemoryVerificationSchema.parse(
    await runReviewModelPhase("verification", () =>
      verifyMemoryReviewDraft({ draft, context: phaseContext() }),
    ),
  );
  const ids = new Set(draft.items.map((item) => item.id));
  const accepted = new Set(verification.acceptedItemIds);
  const eligible = verification.rankingEligibleItemIds ?? [];
  if (
    accepted.size !== verification.acceptedItemIds.length ||
    verification.acceptedItemIds.some((id) => !ids.has(id)) ||
    verification.reasons.length !== ids.size ||
    new Set(verification.reasons.map((decision) => decision.itemId)).size !== ids.size ||
    verification.reasons.some((decision) => !ids.has(decision.itemId)) ||
    new Set(eligible).size !== eligible.length ||
    eligible.some((id) => !accepted.has(id))
  ) {
    throw new MemoryReviewError("invalid_response");
  }
  throwIfReviewAborted(context);
  const options = { signal: context.abortSignal, trace: context.traceContext };
  context.observeMemoryReviewPhase?.("commit");
  // 生成者summary未经过逐项核验，不能作为持久事实或list诊断再次传播。
  const storedDraft = {
    ...draft,
    summary: `Reviewed ${draft.items.length} candidates; accepted ${accepted.size}.`,
  };
  const proposal = await port.saveReview({ rootDir, draft: storedDraft, verification }, options);
  assertStoredDraftMatches(proposal, storedDraft);
  let appliedCount = 0;
  let conflictCount = 0;
  for (const item of draft.items) {
    if (!accepted.has(item.id)) continue;
    throwIfReviewAborted(context);
    try {
      if (Object.hasOwn(proposal.appliedItems, item.id)) continue;
      const evidence = await readValidatedMemoryReviewSources({
        sources: draft.sources.filter((source) => item.sourceIds.includes(source.id)),
        context,
      });
      const expectedSourceHashes = evidence
        .filter((material) => material.source.kind === "memory")
        .map((material) => {
          if (!material.expectedHash) throw new MemoryReviewError("stale_source");
          return { fileName: material.source.reference, hash: material.expectedHash };
        });
      const expectedItemHash = `sha256:${createHash("sha256")
        .update(JSON.stringify(ProjectMemoryReviewItemSchema.parse(item)))
        .digest("hex")}`;
      await port.applyReview(
        {
          rootDir,
          proposalId: proposal.id,
          revision: proposal.revision,
          itemId: item.id,
          expectedItemHash,
          expectedSourceHashes,
          ...(input.learningLease ? { learningLease: input.learningLease } : {}),
        },
        options,
      );
      appliedCount += 1;
    } catch (error) {
      throwIfReviewAborted(context);
      if (
        (isFileSystemPortError(error) && error.code === "stale_write") ||
        (error instanceof MemoryReviewError && error.code === "stale_source")
      ) {
        // 前景编辑优先，旧证据不能覆盖新正文；仅后续新快照可重新形成候选。
        conflictCount += 1;
        continue;
      }
      throw error;
    }
  }
  return {
    status: "completed",
    proposalId: proposal.id,
    ...(context.sessionMemoryCommandId ? { partial: draft.partial } : {}),
    appliedCount,
    rejectedCount: draft.items.length - accepted.size,
    conflictCount,
    ...(context.reviewMode === "incremental" ? { modelRequestCount: 2 } : {}),
  };
}

function assertStoredDraftMatches(
  proposal: ProjectMemoryReview,
  draft: ProjectMemoryReviewDraft,
): void {
  if (
    JSON.stringify(ProjectMemoryReviewDraftSchema.parse(proposal.draft)) !== JSON.stringify(draft)
  ) {
    throw new MemoryReviewError("stale_source");
  }
}
