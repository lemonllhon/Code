import type {
  TeamCall,
  TeamGoal,
  TeamMember,
  TeamMemoryEntry,
  TeamMessage,
  TeamRoom,
  TeamTask,
} from "@lcode/shared";
import { canReceiveDelegation } from "./protocol.js";

export interface MemberTurnPromptInput {
  room: TeamRoom;
  member: TeamMember;
  members: readonly TeamMember[];
  coordinationOnly?: boolean;
  unreadMessages: readonly TeamMessage[];
  goal: TeamGoal | null;
  tasks: readonly TeamTask[];
  memories: readonly TeamMemoryEntry[];
  assignedCall?: TeamCall;
  completedSiblingCalls?: readonly TeamCall[];
  isResume?: boolean;
  supplementText?: string;
}

function formatGoalLedger(goal: TeamGoal, member: TeamMember): string {
  const stage = goal.stages[goal.currentStageIndex];
  if (member.isAdmin) {
    return JSON.stringify({
      title: goal.title,
      objective: goal.objective,
      acceptance: goal.acceptance,
      constraints: goal.constraints,
      status: goal.status,
      currentStageIndex: goal.currentStageIndex,
      stages: goal.stages,
    });
  }
  return JSON.stringify({
    title: goal.title,
    objective: goal.objective,
    constraints: goal.constraints,
    currentStage: stage
      ? {
          title: stage.title,
          acceptance: stage.acceptance,
          myTasks: stage.tasks.filter((t) => t.memberId === member.memberId),
        }
      : null,
  });
}

/**
 * 构建成员轮次的 turn-local 群协议上下文（放在用户消息侧，不破坏系统提示前缀缓存）。
 */
export function buildMemberTurnPrompt(input: MemberTurnPromptInput): string {
  const {
    room,
    member,
    members,
    unreadMessages,
    goal,
    tasks,
    memories,
    assignedCall,
    completedSiblingCalls,
    isResume,
    supplementText,
  } = input;

  const lines: string[] = [
    `<lcode_team_context room="${room.name}" part="${room.partIndex}">`,
    `You are "${member.displayName}" (role: ${member.roleName}, ${member.isAdmin ? "Group Admin" : "Team Member"}${member.readOnly ? ", READ-ONLY: never edit files" : ""}).`,
    room.project
      ? `Bound project: ${room.project.projectLabel ?? room.project.workspacePath} (${room.project.isolation === "worktree" ? `Worktree branch ${room.project.worktreeBranch ?? "isolated"}` : "shared workspace"}).`
      : "Unbound free discussion group (no repository mounted yet).",
    `Members in group: ${members.map((m) => `${m.displayName}(${m.roleName}${m.isAdmin ? ",admin" : ""}${m.readOnly ? ",read-only" : ""})`).join(", ")}.`,
  ];

  if (member.systemPrompt?.trim()) {
    lines.push(`Role instructions: ${member.systemPrompt.trim()}`);
  }
  if (member.skills.length > 0) {
    lines.push(`Preferred skills for this role: ${member.skills.join(", ")}.`);
  }
  if (room.announcement.trim()) {
    lines.push(`Group announcement: ${room.announcement.trim()}`);
  }

  const groupMemories = memories.filter((m) => m.scope === "group");
  const roleMemories = memories.filter((m) => m.scope === "role");
  if (groupMemories.length > 0 || roleMemories.length > 0) {
    lines.push("<team_memories>");
    for (const item of [...groupMemories, ...roleMemories].slice(0, 12)) {
      lines.push(`- [${item.scope}] ${item.title}: ${item.content}`);
    }
    lines.push("</team_memories>");
  }

  if (goal) {
    lines.push(`<group_goal>${formatGoalLedger(goal, member)}</group_goal>`);
  }
  if (tasks.length > 0) {
    // 仓储按最近更新降序返回，优先展示本轮正在处理的卡片。
    const activeTasks = tasks.filter((t) => t.status !== "cancelled").slice(0, 10);
    lines.push(
      `<group_tasks>${JSON.stringify(
        activeTasks.map((t) => ({
          id: t.taskId,
          owner:
            members.find((m) => m.memberId === t.ownerMemberId)?.displayName ?? t.ownerMemberId,
          title: t.title,
          status: t.status,
          progress: t.progress,
          resultSummary: t.resultSummary,
        })),
      )}</group_tasks>`,
    );
  }

  if (unreadMessages.length > 0) {
    lines.push("<recent_room_messages>");
    for (const msg of unreadMessages.slice(-20)) {
      lines.push(formatTeamPromptMessage(msg));
    }
    lines.push("</recent_room_messages>");
  }

  if (completedSiblingCalls && completedSiblingCalls.length > 0) {
    lines.push("<verified_completed_work>");
    for (const sibling of completedSiblingCalls) {
      const owner =
        members.find((m) => m.memberId === sibling.targetMemberId)?.displayName ??
        sibling.targetMemberId;
      lines.push(`- ${owner}: ${sibling.goal} => DONE: ${sibling.resultSummary ?? "Completed"}`);
    }
    lines.push("Reuse the verified results above. Do NOT redo already completed sibling tasks.");
    lines.push("</verified_completed_work>");
  }

  if (assignedCall) {
    lines.push(
      isResume
        ? `CHECKPOINT RESUME (attempt ${assignedCall.attempt}): Continue your assigned task from the last confirmed workspace state without replaying completed actions. Task: ${assignedCall.goal}`
        : `EXPLICIT DELEGATED TASK: ${assignedCall.goal}`,
    );
  }
  if (supplementText?.trim()) {
    lines.push(`User supplement: ${supplementText.trim()}`);
  }

  if (input.coordinationOnly) {
    lines.push(...coordinationRules(members, Boolean(completedSiblingCalls?.length)));
  }
  lines.push(
    "<zero_echo_protocol>",
    "- Mentioning @Name in prose is DISPLAY-ONLY and does NOT wake other members.",
    "- Never write empty acknowledgment echo replies.",
    member.isAdmin
      ? '- Optional keys in the same lcode-team-actions JSON object: {"goal":{"action":"set|pass|rework|complete","title":"...","objective":"...","acceptance":"...","evidence":"...","stages":[...]},"tasks":[{"action":"open|update|complete","title":"..."}],"memories":[{"scope":"group|role","title":"...","content":"..."}]}. Never include secrets/tokens/keys in memories.'
      : '- Complete your task with concrete evidence. Optionally append ONE fenced ```lcode-team-actions``` JSON block for {"tasks":[...],"memories":[{"scope":"role|group","title":"...","content":"..."}]} (never include secrets/tokens/keys; only admin may delegate).',
    "</zero_echo_protocol>",
    "</lcode_team_context>",
  );

  return lines.join("\n");
}

function coordinationRules(members: readonly TeamMember[], summary: boolean): string[] {
  const available = members
    .filter(canReceiveDelegation)
    .map(({ memberId, displayName, roleName, skills, readOnly }) => ({
      memberId,
      displayName,
      roleName,
      skills,
      readOnly,
    }));
  const lines = [
    "<team_coordination>",
    "You coordinate this group. You have no project tools. Never perform the work yourself or use private subagents.",
    summary
      ? "Summarize the verified results and remaining gaps. Only delegate a distinct next step if still required by the user's request. Never repeat completed work."
      : "For any work request (including investigation, review, testing, reports, implementation or continuing unfinished work), you MUST delegate to the best matching available group members now. Do not just describe a plan or claim completion.",
    'Answer greetings, questions about the group, progress checks or clarifications directly. For discussion or when blocked, end with the same fenced block containing {"delegate":[]} instead of assigning work.',
    `Available assignees: ${JSON.stringify(available)}`,
  ];
  if (available.length) {
    lines.push(
      "Assign independent work in parallel, at most one goal per member (max 12). Match role and skills. Give read-only members analysis only. Keep edits disjoint. State the scope, constraints and evidence required for each goal.",
      "End your brief reply with ONE fenced JSON block as below. Use exact memberId values. The group creates a board card per delegate automatically. Do not open duplicate tasks.",
      "```lcode-team-actions",
      '{"delegate":[{"to":"<memberId>","goal":"<specific assignment>","taskTitle":"<short title>"}]}',
      "```",
    );
  }
  lines.push(
    "If no suitable member is available, explain what is blocked and ask for the missing role or clarification.",
    "</team_coordination>",
  );
  return lines;
}

export function requestCoordinationDecision(members: readonly TeamMember[]): string {
  return [
    "Your previous reply had no valid group action. No member has been assigned. Provide the corrected coordination decision for the same request. Do not repeat the work.",
    ...coordinationRules(members, false),
  ].join("\n");
}

/** 旧任务恢复须与最初送达的邀请逐字比对，包括序号和附件，不能按当前群消息猜测。 */
export function formatTeamPromptMessage(msg: TeamMessage): string {
  const attNote =
    msg.attachments.length > 0
      ? ` [attachments: ${msg.attachments.map((a) => (a.path ? `${a.name} (${a.path})` : a.name)).join(", ")}]`
      : "";
  return `[#${msg.seq} ${msg.senderName} (${msg.envelope})]: ${msg.text}${attNote}`;
}
