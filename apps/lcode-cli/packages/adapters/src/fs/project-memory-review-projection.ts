import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  ProjectMemoryReviewDraftSchema,
  ProjectMemoryReviewItemSchema,
  ProjectMemoryVerificationSchema,
  type ProjectMemoryChange,
  type ProjectMemoryOperationOptions,
  type ProjectMemoryPort,
  type ProjectMemoryReview,
} from "@lcode/contracts";
import { hashBuffer, throwIfAborted } from "./file-system-common.js";
import { memoryError } from "./project-memory-io.js";
import {
  assertMemoryFileUnlocked,
  captureMemoryBeforeText,
  recordConsolidationOp,
} from "./project-memory-governance.js";
import type { MemoryJournal } from "./project-memory-journal.js";
import type { MemoryLearning } from "./project-memory-learning.js";
import { checkMemoryTarget, memoryRelativePath } from "./project-memory-paths.js";
import {
  assertCurrentReviewSources,
  validateReviewSourceHashes,
} from "./project-memory-review-sources.js";
import type { MemoryStore } from "./project-memory-store.js";

export function projectReview(
  review: ProjectMemoryReview,
  changes: readonly ProjectMemoryChange[],
): ProjectMemoryReview {
  const appliedItems = new Map<string, string>();
  for (const change of changes) {
    if (change.proposalId !== review.id || change.status !== "committed" || !change.proposalItemId)
      continue;
    if (appliedItems.has(change.proposalItemId))
      throw memoryError(
        "io_error",
        review.id,
        "Duplicate committed Project Memory proposal application",
      );
    appliedItems.set(change.proposalItemId, change.id);
  }
  return { ...review, appliedItems: Object.fromEntries(appliedItems) };
}

export async function saveLockedMemoryReview(
  store: MemoryStore,
  input: Parameters<ProjectMemoryPort["saveReview"]>[0],
  options?: ProjectMemoryOperationOptions,
): Promise<ProjectMemoryReview> {
  const parsed = ProjectMemoryReviewDraftSchema.safeParse(input.draft);
  if (!parsed.success)
    throw memoryError("invalid_path", input.rootDir, "Invalid Project Memory review draft");
  for (const item of parsed.data.items) {
    // 只验证，不创建提案里的目录或正文；未批准提案永远不进入 recall 根。
    memoryRelativePath(store.root, `${store.root.rootDir}/${item.fileName}`);
  }
  const review: ProjectMemoryReview = {
    schemaVersion: 1,
    id: randomUUID(),
    createdAt: Date.now(),
    revision: 1,
    draft: parsed.data,
    ...(input.verification
      ? { verification: ProjectMemoryVerificationSchema.parse(input.verification) }
      : {}),
    appliedItems: {},
  };
  throwIfAborted(options?.signal);
  await store.saveReview(review);
  return review;
}

export async function applyLockedMemoryReview(
  state: { store: MemoryStore; journal: MemoryJournal; changes: ProjectMemoryChange[] },
  learning: MemoryLearning,
  input: Parameters<ProjectMemoryPort["applyReview"]>[0],
  options?: ProjectMemoryOperationOptions,
): Promise<{ committed: ProjectMemoryChange; mutatedPath: string | undefined }> {
  const { store, journal, changes } = state;
  if (input.learningLease) await learning.assertLease(store.root, input.learningLease);
  const review = await store.readReview(input.proposalId);
  const item = review.draft.items.find((entry) => entry.id === input.itemId);
  if (!item)
    throw memoryError("not_found", input.itemId, "Project Memory proposal item does not exist");
  const itemHash = hashBuffer(
    Buffer.from(JSON.stringify(ProjectMemoryReviewItemSchema.parse(item))),
  );
  if (review.revision !== input.revision || itemHash !== input.expectedItemHash) {
    throw memoryError(
      "stale_write",
      input.proposalId,
      "Project Memory proposal differs from the approved item or revision",
    );
  }
  validateReviewSourceHashes(store.root, review, item, input.expectedSourceHashes);
  const prior = changes.filter(
    (change) =>
      change.proposalId === review.id &&
      change.proposalItemId === item.id &&
      change.status !== "not-committed",
  );
  if (prior.length > 1)
    throw memoryError("io_error", review.id, "Duplicate Project Memory application records");
  if (prior[0]) {
    const applied = prior[0];
    if (
      applied.status !== "committed" ||
      applied.fileName !== item.fileName ||
      applied.beforeHash !== item.expectedHash ||
      (item.range ? applied.replacementHash : applied.afterHash) !==
        hashBuffer(Buffer.from(item.content))
    ) {
      throw memoryError(
        "stale_write",
        input.proposalId,
        "Project Memory proposal needs recovery or differs from its committed journal",
      );
    }
    return { committed: applied, mutatedPath: undefined };
  }
  await assertCurrentReviewSources(store.root, input.expectedSourceHashes, options?.signal);
  await checkMemoryTarget(store.root, item.fileName, true);
  // 锁定记忆受用户保护，自动复盘或整理应用不得覆写。
  await assertMemoryFileUnlocked(store.root, item.fileName);
  const beforeSnap = await captureMemoryBeforeText(store.root, item.fileName);
  // proposal 不在提交后重写；跨崩溃幂等键和 appliedItems 都来自同一份 journal。
  const committed = await journal.commit(
    {
      fileName: item.fileName,
      content: Buffer.from(item.content),
      range: item.range,
      expectedHash: item.expectedHash,
      createParents: true,
      proposalId: review.id,
      proposalItemId: item.id,
    },
    changes,
    options,
  );
  await recordConsolidationOp(
    store.root,
    {
      batchId: review.id,
      summary: review.draft.summary,
      operation: {
        kind: committed.beforeHash === null ? "created" : "modified",
        fileName: committed.fileName,
        beforeHash: committed.beforeHash,
        afterHash: committed.afterHash,
        ...(beforeSnap.content !== undefined ? { beforeContent: beforeSnap.content } : {}),
        changeId: committed.id,
      },
    },
    options,
  );
  return {
    committed,
    mutatedPath: join(store.root.rootDir, committed.fileName),
  };
}
