import {
  resolveWorkspaceKey,
  textFromLCodeMessageParts,
  type LCodeMessageWithParts,
  type LCodeSessionProjection,
  type LCodeSessionStateSnapshot,
  type TeamMemberLivePhase,
  type TeamRoomProjectBinding,
} from "@lcode/shared";
import type { LCodeAgentSessionTarget } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { MemberTurnRunResult } from "../app/ports.js";

export function memberResumeBlocker(
  snapshot: LCodeSessionStateSnapshot,
  target: LCodeAgentSessionTarget,
  project: TeamRoomProjectBinding | null,
): string | undefined {
  // 工作树的执行目录不同于群绑定的项目，必须比对原项目身份，并保留本地路径兼容。
  const workspace = snapshot.session.workspace;
  const { executionBindingId, originWorkspacePath, originWorkspaceIdentity } = workspace;
  const isWorktreeRoom = project?.isolation === "worktree";
  const origin =
    isWorktreeRoom && originWorkspacePath
      ? { workspacePath: originWorkspacePath, workspaceIdentity: originWorkspaceIdentity }
      : workspace;
  if (
    snapshot.session.sessionId !== target.sessionId ||
    resolveWorkspaceKey(origin) !== resolveWorkspaceKey(target) ||
    isWorktreeRoom !== Boolean(executionBindingId) ||
    (isWorktreeRoom && !originWorkspacePath) ||
    (project?.executionBindingId && project.executionBindingId !== executionBindingId)
  ) {
    return "恢复的会话、项目或工作树与原绑定不符，消息未发送。请检查群绑定后重试。";
  }
  return undefined;
}

/** 历史投影 currentTurnId 可长期存在，只有运行时仍在执行或待批才算忙碌。 */
export function memberTurnBusy(snapshot: LCodeSessionStateSnapshot) {
  return Boolean(snapshot.runtime.activeTurnId || snapshot.runtime.pendingRequestIds?.length);
}

export function memberTurnBaseline(prior?: LCodeSessionStateSnapshot) {
  return {
    messageCount: prior?.messages.length ?? 0,
    eventSeq: prior?.runtime.eventSeq ?? -1,
    turnCount: prior?.projection.turnCount ?? -1,
    lastErrorKey: JSON.stringify(prior?.projection.lastError ?? null),
  };
}

export function hasMemberTurnSettled(
  snapshot: LCodeSessionStateSnapshot,
  baseline: ReturnType<typeof memberTurnBaseline>,
  observedRunning: boolean,
): boolean {
  // 等待审批时可能暂时没有 activeTurnId，已有部分答复仍不代表执行结束。
  if (memberTurnBusy(snapshot)) return false;
  if (observedRunning) return true;
  // 模型创建可能在写入消息前就失败。旧错误也可一直留在恢复快照中，
  // 只有相对本轮基线的变化才是新失败的依据，不能按轮询经过的时间推断。
  const projection = snapshot.projection;
  if (
    projection.status === "error" &&
    projection.lastError &&
    (JSON.stringify(projection.lastError) !== baseline.lastErrorKey ||
      snapshot.runtime.eventSeq > baseline.eventSeq ||
      projection.turnCount > baseline.turnCount)
  ) {
    return true;
  }
  return snapshot.messages
    .slice(baseline.messageCount)
    .some((msg) => msg.info.role === "assistant");
}

export function collectAssistantOutput(
  messages: readonly LCodeMessageWithParts[],
  previousMessageCount: number,
  startedAt: number,
  yielded: boolean,
  projectionError?: LCodeSessionProjection["lastError"],
): {
  text: string;
  toolSummary?: MemberTurnRunResult["toolSummary"];
  errorCode?: string;
  errorMessage?: string;
} {
  const slice = messages.slice(Math.max(0, previousMessageCount));
  const textParts: string[] = [];
  let toolCount = 0;
  let editedFiles = 0;
  const details: string[] = [];
  let errorCode: string | undefined;
  let errorMessage: string | undefined;

  for (const msg of slice) {
    if (msg.info.role !== "assistant") continue;
    const text = textFromLCodeMessageParts(msg.parts).trim();
    if (text) textParts.push(text);
    for (const part of msg.parts) {
      if (part.type !== "tool") continue;
      toolCount += 1;
      if (
        part.tool === "Edit" ||
        part.tool === "Write" ||
        part.tool === "ApplyPatch" ||
        part.tool === "NotebookEdit"
      ) {
        editedFiles += 1;
      }
      if (details.length < 12) {
        details.push(`${part.tool} (${part.state.status})`);
      }
    }
    if (msg.info.error && typeof msg.info.error === "object") {
      const errObj = msg.info.error as Record<string, unknown>;
      const dataObj =
        errObj.data && typeof errObj.data === "object"
          ? (errObj.data as Record<string, unknown>)
          : undefined;
      if (typeof dataObj?.code === "string") errorCode = dataObj.code;
      else if (typeof errObj.name === "string") errorCode = errObj.name;
      if (typeof dataObj?.message === "string") errorMessage = dataObj.message;
      else if (typeof errObj.message === "string") errorMessage = errObj.message;
    }
  }

  // 模型创建阶段直接报错（如缺 reasoningLevel）时 CLI 尚未写入 assistant message，
  // 错误落在 projection.lastError，这里必须回落提取以立即反馈给用户。
  if (!errorCode && projectionError) {
    errorCode = projectionError.code ?? projectionError.type;
  }
  if (!errorMessage && projectionError) {
    errorMessage = projectionError.message || projectionError.detail;
  }

  return {
    text: textParts.join("\n").trim(),
    ...(toolCount > 0
      ? {
          toolSummary: {
            toolCount,
            editedFiles,
            elapsedMs: Math.max(0, Date.now() - startedAt),
            details,
            yieldedFloor: yielded,
          },
        }
      : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const rec = input as Record<string, unknown>;
  if (typeof rec.command === "string" && rec.command.trim()) {
    return rec.command.trim().slice(0, 260);
  }
  if (Array.isArray(rec.commands) && rec.commands.length > 0) {
    const joined = rec.commands
      .map((item) =>
        typeof item === "string"
          ? item
          : item && typeof item === "object" && "command" in item
            ? String((item as { command?: unknown }).command ?? "")
            : "",
      )
      .filter(Boolean)
      .join(" ; ");
    if (joined) return joined.slice(0, 260);
  }
  for (const key of ["file_path", "filePath", "path", "url", "query"] as const) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      return `${key}: ${rec[key].trim().slice(0, 220)}`;
    }
  }
  const raw = JSON.stringify(input);
  return raw && raw !== "{}" ? raw.slice(0, 220) : "";
}

export function describePendingApproval(
  snapshot: LCodeSessionStateSnapshot,
  interactionId: string,
  memberName: string,
): { title: string; detail: string; riskLevel: "low" | "medium" | "high" } {
  const perm = snapshot.projection?.pendingPermissions?.find(
    (entry) => entry.requestId === interactionId,
  );
  if (!perm) {
    return {
      title: `${memberName} 等待执行确认`,
      detail: `交互请求 ${interactionId}`,
      riskLevel: "high",
    };
  }
  const inputSummary = summarizeToolInput(perm.input);
  const detailParts = [perm.reason?.trim(), inputSummary].filter(Boolean);
  const riskLevel =
    perm.riskLevel === "low" || perm.riskLevel === "medium" ? perm.riskLevel : "high";
  return {
    title: `${memberName} 请求执行 ${perm.toolName}`,
    detail: detailParts.join("\n") || `工具 ${perm.toolName} 等待审批`,
    riskLevel,
  };
}

function stripLiveTeamActionsFence(rawText: string): string {
  // 剥离完整或尚未闭合的 ```lcode-team-actions 协作块，避免流式气泡中闪出原始 JSON 指令。
  return rawText
    .replace(/```lcode-team-actions\s*\n[\s\S]*?```/gu, "")
    .replace(/```lcode-team-actions[\s\S]*$/u, "")
    .trim();
}

export function extractLiveTurnProgress(
  snapshot: LCodeSessionStateSnapshot,
  previousMessageCount: number,
  startedAt: number,
): {
  phase: TeamMemberLivePhase;
  text: string;
  activeTools: string[];
  toolCount: number;
  elapsedMs: number;
} {
  const slice = snapshot.messages.slice(Math.max(0, previousMessageCount));
  const textParts: string[] = [];
  const activeToolSet = new Set<string>();
  let toolCount = 0;

  for (const call of snapshot.projection?.activeToolCalls ?? []) {
    if (call.status === "running" || call.status === "pending") {
      activeToolSet.add(call.toolName);
    }
  }
  for (const msg of slice) {
    if (msg.info.role !== "assistant") continue;
    const raw = textFromLCodeMessageParts(msg.parts).trim();
    if (raw) textParts.push(raw);
    for (const part of msg.parts) {
      if (part.type !== "tool") continue;
      toolCount += 1;
      if (part.state.status === "running" || part.state.status === "pending") {
        activeToolSet.add(part.tool);
      }
    }
  }

  const text = stripLiveTeamActionsFence(textParts.join("\n")).slice(-16000);
  const activeTools = [...activeToolSet].slice(0, 8);
  const phase: TeamMemberLivePhase =
    text.length > 0 ? "streaming" : activeTools.length > 0 ? "running_tools" : "thinking";
  return {
    phase,
    text,
    activeTools,
    toolCount,
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}
