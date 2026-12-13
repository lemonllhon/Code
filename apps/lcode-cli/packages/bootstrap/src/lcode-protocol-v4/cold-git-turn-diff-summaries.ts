import {
  SessionEventType,
  type DiffHunk,
  type SessionEvent,
  type TurnFileChangeSummary,
  type TurnFileChangeSummaryItem,
  type TurnId,
} from "@lcode/contracts";
import type { V4ConversationFileChangesResult } from "@lcode/shared/lcode-protocol-v4";

function isSplitProductTurnId(turnId: string | null | undefined): boolean {
  return Boolean(turnId?.includes("~"));
}

function parseRawSummaryItems(rawItems: unknown): TurnFileChangeSummaryItem[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  return rawItems.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.path !== "string" || record.path.length === 0) return [];
    const toolNames = Array.isArray(record.toolNames)
      ? record.toolNames.filter((name): name is string => typeof name === "string" && name.length > 0)
      : [];
    const provenance =
      record.provenance === "git_turn_diff" || record.provenance === "builtin_file_tool"
        ? record.provenance
        : undefined;
    return [
      {
        path: record.path,
        additions:
          typeof record.additions === "number" && record.additions > 0 ? record.additions : 0,
        deletions:
          typeof record.deletions === "number" && record.deletions > 0 ? record.deletions : 0,
        writeCount:
          typeof record.writeCount === "number" && record.writeCount > 0 ? record.writeCount : 1,
        ...(provenance ? { provenance } : {}),
        ...(toolNames.length > 0 ? { toolNames } : {}),
      },
    ];
  });
}

export function mergeModelCompleteFileChangesIntoResult(input: {
  checkpointResult: V4ConversationFileChangesResult;
  events: readonly SessionEvent[];
  messageIds: readonly string[];
  targetTurnId?: TurnId | null;
}): V4ConversationFileChangesResult {
  const messageIdSet = new Set(input.messageIds);
  const allowTurnFallback = Boolean(
    input.targetTurnId && !isSplitProductTurnId(String(input.targetTurnId)),
  );
  const matchedEvent = [...input.events].reverse().find((candidate) => {
    if (candidate.type !== SessionEventType.ModelComplete) return false;
    const fc = (candidate.payload as { fileChanges?: { targetMessageId?: unknown } } | undefined)
      ?.fileChanges;
    if (typeof fc?.targetMessageId === "string" && messageIdSet.has(fc.targetMessageId)) {
      return true;
    }
    return allowTurnFallback && String(candidate.turnId ?? "") === String(input.targetTurnId);
  });

  const rawFileChanges = (matchedEvent?.payload as { fileChanges?: unknown } | undefined)
    ?.fileChanges;
  if (typeof rawFileChanges !== "object" || rawFileChanges === null) {
    return input.checkpointResult;
  }
  const modelItems = parseRawSummaryItems((rawFileChanges as { items?: unknown }).items);
  if (modelItems.length === 0) {
    return input.checkpointResult;
  }

  if (input.checkpointResult.items.length === 0) {
    const sorted = modelItems
      .map((item) => ({
        path: item.path,
        additions: item.additions,
        deletions: item.deletions,
        writeCount: item.writeCount,
        toolNames: item.toolNames ?? [],
        patches: [] as DiffHunk[],
      }))
      .sort((left, right) => left.path.localeCompare(right.path));
    return {
      files: sorted.length,
      additions: sorted.reduce((sum, item) => sum + item.additions, 0),
      deletions: sorted.reduce((sum, item) => sum + item.deletions, 0),
      items: sorted,
    };
  }

  // 同轮混合内置文件写工具 + Bash(git_turn_diff)：保留 checkpoint 的 patches，并补入未重叠的 git_turn_diff 文件。
  const byPath = new Map(input.checkpointResult.items.map((item) => [item.path, { ...item }]));
  for (const modelItem of modelItems) {
    if (modelItem.provenance !== "git_turn_diff") continue;
    const existing = byPath.get(modelItem.path);
    if (!existing) {
      byPath.set(modelItem.path, {
        path: modelItem.path,
        additions: modelItem.additions,
        deletions: modelItem.deletions,
        writeCount: modelItem.writeCount,
        toolNames: modelItem.toolNames ?? ["Bash"],
        patches: [],
      });
    } else if (modelItem.toolNames?.length) {
      existing.toolNames = Array.from(new Set([...existing.toolNames, ...modelItem.toolNames])).sort();
    }
  }
  const merged = Array.from(byPath.values()).sort((left, right) =>
    left.path.localeCompare(right.path),
  );
  return {
    files: merged.length,
    additions: merged.reduce((sum, item) => sum + item.additions, 0),
    deletions: merged.reduce((sum, item) => sum + item.deletions, 0),
    items: merged,
  };
}

export function mergeColdGitTurnDiffSummariesByMessageId(
  events: readonly SessionEvent[],
  messageIds: readonly string[],
  summaries: Map<string, TurnFileChangeSummary>,
): void {
  const messageIdSet = new Set(messageIds);
  for (const event of events) {
    if (event.type !== SessionEventType.ModelComplete) continue;
    const rawFc = (event.payload as { fileChanges?: unknown } | undefined)?.fileChanges;
    if (typeof rawFc !== "object" || rawFc === null) continue;
    const record = rawFc as Record<string, unknown>;
    const targetMessageId =
      typeof record.targetMessageId === "string" ? record.targetMessageId : undefined;
    if (!targetMessageId || !messageIdSet.has(targetMessageId)) continue;
    const items = parseRawSummaryItems(record.items);
    if (items.length === 0) continue;

    const existing = summaries.get(targetMessageId);
    if (!existing) {
      const rewindable =
        typeof record.rewindable === "boolean"
          ? record.rewindable
          : items.some((item) => item.provenance !== "git_turn_diff");
      summaries.set(targetMessageId, {
        files: items.length,
        additions: items.reduce((sum, item) => sum + item.additions, 0),
        deletions: items.reduce((sum, item) => sum + item.deletions, 0),
        items,
        rewindable,
        targetMessageId,
      });
      continue;
    }

    const byPath = new Map(existing.items.map((item) => [item.path, { ...item }]));
    let addedExtra = false;
    for (const item of items) {
      if (item.provenance !== "git_turn_diff") continue;
      const cur = byPath.get(item.path);
      if (!cur) {
        byPath.set(item.path, item);
        addedExtra = true;
      } else if (item.toolNames?.length) {
        cur.toolNames = Array.from(new Set([...(cur.toolNames ?? []), ...item.toolNames])).sort();
        addedExtra = true;
      }
    }
    if (addedExtra) {
      const mergedItems = Array.from(byPath.values()).sort((a, b) => a.path.localeCompare(b.path));
      summaries.set(targetMessageId, {
        files: mergedItems.length,
        additions: mergedItems.reduce((sum, item) => sum + item.additions, 0),
        deletions: mergedItems.reduce((sum, item) => sum + item.deletions, 0),
        items: mergedItems,
        rewindable: true,
        targetMessageId,
      });
    }
  }
}
