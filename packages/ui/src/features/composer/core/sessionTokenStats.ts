import { ESTIMATED_TOKEN_CHAR_DIVISOR } from "@lcode/shared";
import {
  isSessionWorkflowRunLive,
  type ConversationSnapshot,
  type SessionPhase,
  type SessionUsageState,
} from "@lcode/shared/lcode-protocol-v4";

type SessionCumulative = SessionUsageState["cumulative"];
type ConversationRows = ConversationSnapshot["rows"]["window"];

export interface ChildSessionUsage {
  inputTokens: number;
  outputTokens: number;
  unknownCount: number;
}

/** 连接级有界终态子会话用量摘要；仅派生自权威终态快照，不落库、不跨连接保留。 */
export interface SettledSessionUsageSummary {
  inputTokens: number;
  outputTokens: number;
  known: boolean;
  averageSpeed: { rate: number; completedAt: number } | null;
}

export function collectChildSessionIds(
  snapshot: ConversationSnapshot | null,
  parentSessionId: string,
): string[] {
  if (!snapshot) return [];
  const ids = new Set<string>();
  for (const id of snapshot.subagents?.childSessionIds ?? []) {
    if (id && id !== parentSessionId) ids.add(id);
  }
  for (const run of snapshot.workflowRuns?.runs ?? []) {
    for (const actor of run.actors) {
      if (!actor.sessionId || actor.sessionId === parentSessionId) continue;
      // 仅排除 queued：actor 创建时可能还没有会话，提前订阅会将错误 store 留在 keep-warm。
      if (
        run.nodes.some(
          (node) =>
            node.actorSiteId === actor.siteId &&
            node.actorOrdinal === actor.ordinal &&
            node.phase !== "queued",
        )
      ) {
        ids.add(actor.sessionId);
      }
    }
  }
  return [...ids];
}

/**
 * 从父会话权威投影提取当前仍可能产生实时增量或新账单的活跃子会话 ID 集合。
 * 未在此集合中的子会话处于已完结态，首次采集到终态快照摘要后即可释放实时订阅。
 */
export function collectActiveChildSessionIds(
  snapshot: ConversationSnapshot | null,
  parentSessionId: string,
): string[] {
  if (!snapshot) return [];
  const active = new Set<string>();
  for (const running of snapshot.subagents?.running ?? []) {
    if (running.childSessionId && running.childSessionId !== parentSessionId) {
      active.add(running.childSessionId);
    }
  }
  for (const work of snapshot.backgroundWorks ?? []) {
    if (
      work.endedAt === undefined &&
      work.childSessionId &&
      work.childSessionId !== parentSessionId
    ) {
      active.add(work.childSessionId);
    }
  }
  for (const run of snapshot.workflowRuns?.runs ?? []) {
    if (!isSessionWorkflowRunLive(run.status)) continue;
    for (const actor of run.actors) {
      if (!actor.sessionId || actor.sessionId === parentSessionId) continue;
      if (
        run.nodes.some(
          (node) =>
            node.actorSiteId === actor.siteId &&
            node.actorOrdinal === actor.ordinal &&
            node.phase !== "queued",
        )
      ) {
        active.add(actor.sessionId);
      }
    }
  }
  return [...active];
}

export function extractSettledSessionUsageSummary(
  snapshot: ConversationSnapshot | null | undefined,
): SettledSessionUsageSummary | null {
  if (!snapshot || isLiveOutputPhase(snapshot.control.phase)) return null;
  if (snapshot.usage.modelOutput?.activeRequestId) return null;
  const cumulative = snapshot.usage.cumulative ?? null;
  const tokenTotal = readChildSessionTokenTotal(snapshot);
  const recorded = snapshot.usage.modelOutput;
  const output = recorded?.turnId === snapshot.rows.window.at(-1)?.turnId ? recorded : null;
  const request = output?.lastRequest;
  const measured = request ? (request.outputTokens * 1_000) / request.durationMs : null;
  const validAverage =
    request &&
    Number.isFinite(request.outputTokens) &&
    request.outputTokens > 0 &&
    Number.isFinite(request.durationMs) &&
    request.durationMs > 0 &&
    Number.isFinite(request.completedAt) &&
    request.completedAt >= 0 &&
    measured !== null &&
    Number.isFinite(measured) &&
    measured > 0;
  const averageSpeed = validAverage ? { rate: measured!, completedAt: request.completedAt } : null;
  if (tokenTotal === null || !cumulative) {
    return {
      inputTokens: 0,
      outputTokens: 0,
      known: false,
      averageSpeed,
    };
  }
  return {
    inputTokens: cumulative.inputTokens,
    outputTokens: cumulative.outputTokens,
    known: true,
    averageSpeed,
  };
}

export function aggregateChildSessionUsage(
  children: readonly (ConversationSnapshot | null)[],
): ChildSessionUsage {
  const total = { inputTokens: 0, outputTokens: 0, unknownCount: 0 };
  for (const child of children) {
    const cumulative = child?.usage.cumulative ?? null;
    if (!child || readChildSessionTokenTotal(child) === null) {
      total.unknownCount += 1;
      continue;
    }
    total.inputTokens += cumulative!.inputTokens;
    total.outputTokens += cumulative!.outputTokens;
  }
  return total;
}

export function readChildSessionTokenTotal(child: ConversationSnapshot): number | null {
  const total = readSessionTokenTotal(
    child.usage.cumulative,
    child.usage.contextWindow?.usedTokens ?? 0,
  );
  // 旧运行时会输出完成回答却丢弃 child ModelComplete；不能将缺失账单显示为 0。
  if (
    total === 0 &&
    child.rows.window.some(
      (row) =>
        (row.kind === "assistantText" || row.kind === "reasoning") &&
        row.state === "complete" &&
        row.text.trim().length > 0,
    )
  ) {
    return null;
  }
  return total;
}

/**
 * Composer 统计入口可展示的会话合计。
 * 会话尚无任何已结算请求时累计为 0；此时 0 不是消耗总量，返回 null 让入口隐藏数字，
 * 而不是在起始阶段渲染误导性的 0（specs/conversation-session-token-statistics.md）。
 */
export function readDisplayableSessionTokenTotal(
  ownSessionTotal: number | null,
  childTokenTotal: number,
): number | null {
  if (ownSessionTotal === null) return null;
  const total = ownSessionTotal + childTokenTotal;
  return total > 0 ? total : null;
}

export interface StreamingOutputSample {
  responseId: string;
  estimatedTokens: number;
}

export interface LiveOutputObservation {
  sessionId: string;
  sample: StreamingOutputSample;
}

export interface LiveOutputTracker {
  responseId: string;
  samples: readonly { at: number; tokens: number }[];
}

const WINDOW_MS = 2_500;
const STALE_MS = 1_500;
const MIN_SPAN_MS = 200;

export function readSessionTokenTotal(
  cumulative: SessionCumulative | null,
  contextUsedTokens = 0,
): number | null {
  if (
    !cumulative ||
    !Number.isFinite(cumulative.inputTokens) ||
    !Number.isFinite(cumulative.outputTokens) ||
    cumulative.inputTokens < 0 ||
    cumulative.outputTokens < 0
  ) {
    return null;
  }
  const total = cumulative.inputTokens + cumulative.outputTokens;
  // 旧冷会话可以恢复上下文水位，却没有历史用量分项；此时 0 不是会话总量。
  return total === 0 && contextUsedTokens > 0 ? null : total;
}

export function isLiveOutputPhase(phase: SessionPhase): boolean {
  return phase === "prewarming" || phase === "running";
}

export function readLiveOutputObservation(
  snapshot: ConversationSnapshot | null | undefined,
): LiveOutputObservation | null {
  if (!snapshot || !isLiveOutputPhase(snapshot.control.phase)) return null;
  const sample = readStreamingOutputSample(snapshot.rows.window);
  return sample ? { sessionId: snapshot.sessionId, sample } : null;
}

export function readStreamingOutputSample(rows: ConversationRows): StreamingOutputSample | null {
  let latest: ConversationRows[number] | undefined;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "toolCall" || row?.kind === "turnHeader" || row?.kind === "userInput")
      return null;
    if (row?.kind === "assistantText" || row?.kind === "reasoning") {
      latest = row;
      break;
    }
  }
  if (
    !latest ||
    (latest.kind !== "assistantText" && latest.kind !== "reasoning") ||
    latest.state !== "streaming"
  )
    return null;

  const responseId = latest.assistantResponseId ?? `row:${latest.rowId}`;
  let weightedChars = 0;
  for (const row of rows) {
    if (row.kind !== "assistantText" && row.kind !== "reasoning") continue;
    if (
      latest.assistantResponseId
        ? row.assistantResponseId !== latest.assistantResponseId
        : row !== latest
    )
      continue;
    const chineseChars = row.text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
    weightedChars += row.text.length + chineseChars;
  }
  return { responseId, estimatedTokens: Math.ceil(weightedChars / ESTIMATED_TOKEN_CHAR_DIVISOR) };
}

export function recordStreamingOutputSample(
  tracker: LiveOutputTracker | null,
  sample: StreamingOutputSample,
  at: number,
): LiveOutputTracker {
  if (!Number.isFinite(at) || !Number.isFinite(sample.estimatedTokens))
    return tracker ?? { responseId: sample.responseId, samples: [] };
  const previous = tracker?.samples.at(-1);
  if (
    !tracker ||
    tracker.responseId !== sample.responseId ||
    (previous && (sample.estimatedTokens < previous.tokens || at < previous.at))
  ) {
    return { responseId: sample.responseId, samples: [{ at, tokens: sample.estimatedTokens }] };
  }
  if (previous?.tokens === sample.estimatedTokens) return tracker;

  const samples = [...tracker.samples, { at, tokens: sample.estimatedTokens }];
  // 留下窗口边界前的一个样本作为基线，避免定时器刷新时把速度误算成 0。
  const firstInWindow = samples.findIndex((entry) => entry.at >= at - WINDOW_MS);
  return { responseId: sample.responseId, samples: samples.slice(Math.max(0, firstInWindow - 1)) };
}

export function readStreamingOutputRate(
  tracker: LiveOutputTracker | null,
  now: number,
): number | null {
  if (!tracker || !Number.isFinite(now)) return null;
  const last = tracker.samples.at(-1);
  if (!last || now - last.at > STALE_MS) return null;
  const first =
    tracker.samples.find((entry) => entry.at >= now - WINDOW_MS) ?? tracker.samples.at(-2);
  if (!first || last === first || last.at - first.at < MIN_SPAN_MS) return null;
  const rate = ((last.tokens - first.tokens) * 1000) / (last.at - first.at);
  return Number.isFinite(rate) && rate > 0 ? Math.round(rate) : null;
}

export function retainObservedOutputRate(
  previous: number | null,
  measured: number | null,
): number | null {
  return measured !== null && measured > 0 ? measured : previous;
}
