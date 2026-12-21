import { z } from "zod";
import { isTeamSessionFailure, type TeamCall, type TeamMember } from "@lcode/shared";

const ALL_MENTION_ALIASES = new Set(["all", "everyone", "所有人", "全体"]);

const CONTINUE_PATTERNS = [
  /^继续(?:执行|编排|跑|吧|呀|！|!|。|\.)*$/u,
  /^接着(?:执行|跑|干|做|来|吧|！|!|。|\.)*$/u,
  /^(?:continue|resume)(?:\s+(?:now|please|plan|team|work))?[.!]*$/iu,
];

const OBVIOUS_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u,
  /\b(?:sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|AIza[0-9A-Za-z_-]{25,})\b/u,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/iu,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|private[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/iu,
];

const delegateActionSchema = z.object({
  to: z.string().trim().min(1),
  goal: z.string().trim().min(1).max(4000),
  taskTitle: z.string().trim().min(1).max(200).optional(),
});

const goalActionSchema = z.object({
  action: z.enum(["set", "pass", "rework", "complete"]),
  title: z.string().trim().min(1).max(200).optional(),
  objective: z.string().trim().min(1).max(2000).optional(),
  acceptance: z.string().max(2000).optional(),
  evidence: z.string().max(2000).optional(),
  reworkNote: z.string().max(1000).optional(),
  stages: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        acceptance: z.string().max(1000).optional(),
        tasks: z
          .array(
            z.object({
              member: z.string().trim().min(1),
              title: z.string().trim().min(1).max(300),
            }),
          )
          .max(16)
          .optional(),
      }),
    )
    .max(12)
    .optional(),
});

const taskActionSchema = z.object({
  action: z.enum(["open", "update", "complete", "cancel"]),
  taskId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  progress: z.string().max(300).optional(),
  resultSummary: z.string().max(2000).optional(),
});

const memoryActionSchema = z.object({
  scope: z.enum(["group", "role"]),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(2000),
});

export const teamActionsEnvelopeSchema = z.object({
  delegate: z.array(delegateActionSchema).max(12).optional(),
  goal: goalActionSchema.optional(),
  tasks: z.array(taskActionSchema).max(12).optional(),
  memories: z.array(memoryActionSchema).max(8).optional(),
});
export type TeamActionsEnvelope = z.infer<typeof teamActionsEnvelopeSchema>;

function stripCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/gu, " ").replace(/`[^`\n]+`/gu, " ");
}

/**
 * 解析用户消息中的显式 @提及。仅用于用户 invite 路由；
 * 成员消息正文中的 @名字 严格只作展示高亮，绝不触发新唤醒（三态零回声）。
 */
export function parseUserMentions(
  text: string,
  members: readonly TeamMember[],
): { mentionAll: boolean; memberIds: string[]; displayTokens: string[] } {
  const cleaned = stripCodeBlocks(text);
  let mentionAll = false;
  const matchedIds = new Set<string>();
  const displayTokens: string[] = [];

  const aliasEntries: Array<{ token: string; lower: string; memberId?: string; isAll?: boolean }> =
    [];
  for (const alias of ALL_MENTION_ALIASES) {
    aliasEntries.push({ token: alias, lower: alias.toLowerCase(), isAll: true });
  }
  for (const member of members) {
    aliasEntries.push({
      token: member.displayName,
      lower: member.displayName.toLowerCase(),
      memberId: member.memberId,
    });
    if (member.roleName.toLowerCase() !== member.displayName.toLowerCase()) {
      aliasEntries.push({
        token: member.roleName,
        lower: member.roleName.toLowerCase(),
        memberId: member.memberId,
      });
    }
  }
  aliasEntries.sort((left, right) => right.lower.length - left.lower.length);

  for (let i = 0; i < cleaned.length; i += 1) {
    if (cleaned[i] !== "@") continue;
    const prev = i > 0 ? cleaned[i - 1]! : "";
    if (/[A-Za-z0-9_.]/.test(prev)) continue;
    const tail = cleaned.slice(i + 1);
    const lowerTail = tail.toLowerCase();
    for (const entry of aliasEntries) {
      if (!lowerTail.startsWith(entry.lower)) continue;
      const boundary = tail[entry.lower.length] ?? "";
      if (boundary && /[A-Za-z0-9_-]/.test(boundary)) continue;
      if (entry.isAll) {
        mentionAll = true;
        displayTokens.push(entry.token);
      } else if (entry.memberId) {
        matchedIds.add(entry.memberId);
        displayTokens.push(entry.token);
      }
      i += entry.lower.length;
      break;
    }
  }

  return {
    mentionAll,
    memberIds: mentionAll ? members.map((member) => member.memberId) : [...matchedIds],
    displayTokens,
  };
}

/** 识别纯续跑口令，当群存在限流或停滞断点时无缝触发断点续跑。 */
export function isContinueDirective(text: string): boolean {
  const normalized = text.trim();
  if (!normalized || normalized.length > 40) return false;
  return CONTINUE_PATTERNS.some((pattern) => pattern.test(normalized));
}

/** 等待图 DFS 判环：禁止直接或传递的成员循环委派。 */
export function detectWaitCycle(
  activeCalls: readonly Pick<TeamCall, "callerMemberId" | "targetMemberId" | "status">[],
  callerMemberId: string,
  targetMemberId: string,
): boolean {
  if (callerMemberId === targetMemberId) return true;
  const graph = new Map<string, Set<string>>();
  for (const call of activeCalls) {
    if (call.status !== "queued" && call.status !== "running") continue;
    const edges = graph.get(call.callerMemberId) ?? new Set<string>();
    edges.add(call.targetMemberId);
    graph.set(call.callerMemberId, edges);
  }
  const visited = new Set<string>();
  const stack = [targetMemberId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === callerMemberId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = graph.get(current);
    if (next) {
      for (const neighbor of next) stack.push(neighbor);
    }
  }
  return false;
}

/** 计算批次结果硬信号签名，用于连续 3 次无实质推进时自动暂停。 */
export function computeProgressSignature(
  calls: readonly Pick<TeamCall, "targetMemberId" | "status" | "resultSummary" | "errorCode">[],
): string {
  return [...calls]
    .sort((a, b) => a.targetMemberId.localeCompare(b.targetMemberId))
    .map((call) => {
      const normalized = (call.resultSummary ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 160)
        .toLowerCase();
      return `${call.targetMemberId}:${call.status}:${call.errorCode ?? ""}:${normalized}`;
    })
    .join("|");
}

/** 校验群/角色记忆内容，硬拦截私钥、Token、密码与 API Key（Vault 与记忆硬隔离）。 */
export function hasTeamMemorySecret(title: string, content: string): boolean {
  const combined = `${title}\n${content}`;
  return OBVIOUS_SECRET_PATTERNS.some((pattern) => pattern.test(combined));
}

export function assertNoSecretInTeamMemory(title: string, content: string): void {
  if (hasTeamMemorySecret(title, content)) {
    throw new Error(
      "TEAM_MEMORY_SECRET_BLOCKED: Credentials, tokens, and private keys cannot be saved in group or role memory.",
    );
  }
}

/** 解析并剥离成员回复末尾的 ```lcode-team-actions``` 结构化协作块。 */
export function parseTeamActionsFromReply(rawText: string): {
  cleanText: string;
  actions: TeamActionsEnvelope | null;
} {
  const regex = /```lcode-team-actions\s*\n([\s\S]*?)```/gu;
  let lastParsed: TeamActionsEnvelope | null = null;
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(rawText)) !== null) {
    // 讨论中引用的协议样例没有调度权，只有回复末尾的动作块可以提交。
    if (rawText.slice(regex.lastIndex).trim()) continue;
    const jsonBody = match[1]?.trim();
    if (!jsonBody) continue;
    let rawJson: unknown = null;
    try {
      rawJson = JSON.parse(jsonBody);
    } catch (_invalidActionJson) {
      // 模型输出半截或格式错误的结构化动作块时安全降级为纯可见文本，不中断群时间线。
    }
    const parsed = rawJson === null ? null : teamActionsEnvelopeSchema.safeParse(rawJson);
    if (parsed?.success && Object.keys(parsed.data).length > 0) lastParsed = parsed.data;
  }
  const cleanText = rawText.replace(regex, "").trim();
  return { cleanText, actions: lastParsed };
}

/** 识别 429 / 限流错误码与文案，用于触发安全备用切换或断点暂停。 */
export function isRateLimitFailure(
  errorCode?: string,
  errorMessage?: string,
  rateLimited?: boolean,
): boolean {
  // 恢复原会话在供应商调用之前，路径或会话 ID 中偶然出现 429 不能触发备用模型。
  if (isTeamSessionFailure(errorCode, errorMessage)) return false;
  if (rateLimited) return true;
  const code = (errorCode ?? "").toLowerCase();
  if (
    code.includes("rate_limit") ||
    code.includes("429") ||
    code === "provider.rate_limited" ||
    code === "too_many_requests"
  ) {
    return true;
  }
  const msg = (errorMessage ?? "").toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("限流") ||
    msg.includes("频率限制") ||
    msg.includes("concurrency limit")
  );
}

/** 根据成员名称、角色名或 memberId 解析群内目标成员。 */
export function resolveMemberByHandle(
  members: readonly TeamMember[],
  handle: string,
): TeamMember | undefined {
  const normalized = handle.trim().replace(/^@+/u, "").toLowerCase();
  if (!normalized) return undefined;
  // 可同时有多位同角色成员。明确 ID 优先，含糊的名称不能误派给第一位。
  const byId = members.find((m) => m.memberId === handle.trim());
  if (byId) return byId;
  const matching = members.filter(
    (m) =>
      m.memberId.toLowerCase() === normalized ||
      m.roleName.toLowerCase() === normalized ||
      m.displayName.toLowerCase() === normalized,
  );
  return matching.length === 1 ? matching[0] : undefined;
}

export function canReceiveDelegation(member: TeamMember): boolean {
  return !member.isAdmin && (member.status === "idle" || member.status === "done");
}
