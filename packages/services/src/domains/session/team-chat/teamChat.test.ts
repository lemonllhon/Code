import assert from "node:assert/strict";
import test from "node:test";
import type { ModelSelection } from "@lcode/shared";
import { createTeamChatService } from "./node.js";
import type {
  MemberTurnRunRequest,
  MemberTurnRunResult,
  TeamMemberExecutionPort,
} from "./app/ports.js";
import { detectWaitCycle, hasTeamMemorySecret, parseUserMentions } from "./domain/protocol.js";

function waitTick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("team-chat protocol: zero-echo mentions, cycle detection, and secret vault gate", () => {
  const members = [
    {
      memberId: "m1",
      roleName: "chief",
      displayName: "Chief",
      avatar: "C",
      color: "blue",
      readOnly: false,
      isAdmin: true,
      skills: [],
      status: "idle" as const,
      lastReadSeq: 0,
      updatedAt: 1,
    },
    {
      memberId: "m2",
      roleName: "backend",
      displayName: "后端工程师",
      avatar: "后",
      color: "emerald",
      readOnly: false,
      isAdmin: false,
      skills: [],
      status: "idle" as const,
      lastReadSeq: 0,
      updatedAt: 1,
    },
  ];
  const parsed = parseUserMentions(
    "忽略 `user@backend.com` 和 `@Chief`，请 @后端工程师 看一下",
    members,
  );
  assert.deepEqual(parsed.memberIds, ["m2"]);
  assert.equal(parsed.mentionAll, false);

  const all = parseUserMentions("@所有人 同步一下", members);
  assert.equal(all.mentionAll, true);
  assert.deepEqual(all.memberIds, ["m1", "m2"]);

  assert.equal(
    detectWaitCycle(
      [{ callerMemberId: "m1", targetMemberId: "m2", status: "running" }],
      "m2",
      "m1",
    ),
    true,
  );
  assert.equal(
    detectWaitCycle(
      [{ callerMemberId: "m1", targetMemberId: "m2", status: "running" }],
      "m2",
      "m3",
    ),
    false,
  );

  assert.equal(hasTeamMemorySecret("key", "sk-proj-1234567890abcdefghijklmnop"), true);
  assert.equal(hasTeamMemorySecret("rule", "Always use pnpm typecheck before commit"), false);
});

test("parseQuickTeam auto-selects project, Worktree isolation, roles, and per-member models", async () => {
  const { service, close } = createTeamChatService({ dbPath: ":memory:" });
  try {
    const draft = await service.parseQuickTeam({
      prompt:
        "给 zcode-full 的登录模块拉个后端+前端+审查小队，后端用 DeepSeek，前端用 GPT，审查用 Claude，开独立分支",
      projects: [
        {
          workspaceKey: "local:E:/zcode-full",
          workspacePath: "E:/zcode-full",
          label: "zcode-full",
        },
        {
          workspaceKey: "local:E:/ProtoScope",
          workspacePath: "E:/ProtoScope",
          label: "ProtoScope",
        },
      ],
      roles: [],
      models: [
        { providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-v4.1" },
        { providerId: "openai", providerName: "OpenAI", modelId: "gpt-5.3" },
        { providerId: "anthropic", providerName: "Anthropic", modelId: "claude-4.5-sonnet" },
      ],
    });
    assert.equal(draft.project?.workspaceKey, "local:E:/zcode-full");
    assert.equal(draft.isolation, "worktree");
    assert.equal(
      draft.members.find((m) => m.roleName === "backend")?.modelSelection?.modelId,
      "deepseek-v4.1",
    );
    assert.equal(
      draft.members.find((m) => m.roleName === "frontend")?.modelSelection?.modelId,
      "gpt-5.3",
    );
    assert.equal(
      draft.members.find((m) => m.roleName === "reviewer")?.modelSelection?.modelId,
      "claude-4.5-sonnet",
    );
  } finally {
    close();
  }
});

test("team-chat parallel delegation, 429 checkpoint pause, and resume by typing 继续 or switching model", async () => {
  const invocations: Array<{ role: string; model?: ModelSelection; prompt: string }> = [];
  let failFrontendOnce = true;

  const runner: TeamMemberExecutionPort = {
    async runMemberTurn(req: MemberTurnRunRequest): Promise<MemberTurnRunResult> {
      invocations.push({
        role: req.member.roleName,
        model: req.modelSelection,
        prompt: req.prompt,
      });
      if (req.member.roleName === "chief") {
        if (req.prompt.includes("<verified_completed_work>")) {
          return {
            sessionId: "sess_chief",
            text: '两项均已验收通过！\n```lcode-team-actions\n{"goal":{"action":"complete","evidence":"be+fe tests passed"}}\n```',
          };
        }
        return {
          sessionId: "sess_chief",
          text: '已拆分阶段，@后端工程师 和 @前端工程师 并行开工。\n```lcode-team-actions\n{"goal":{"action":"set","title":"登录改造","objective":"完成OAuth","stages":[{"title":"并行实现","acceptance":"单测通过"}]},"delegate":[{"to":"backend","goal":"实现回调接口"},{"to":"frontend","goal":"接入前端页面"}]}\n```',
        };
      }
      if (req.member.roleName === "backend") {
        return {
          sessionId: "sess_be",
          text: '后端接口和单测 6/6 已通过。\n```lcode-team-actions\n{"memories":[{"scope":"role","title":"接口约定","content":"OAuth 刷新令牌走 HttpOnly Cookie"}]}\n```',
        };
      }
      if (req.member.roleName === "frontend") {
        if (failFrontendOnce) {
          failFrontendOnce = false;
          return {
            sessionId: "sess_fe",
            text: "",
            errorCode: "provider.rate_limited",
            errorMessage: "429 Too Many Requests",
            rateLimited: true,
          };
        }
        return {
          sessionId: "sess_fe",
          text: "已换模完成前端接入，单测 4/4 通过。",
        };
      }
      return { sessionId: "sess_other", text: "ok" };
    },
    async stopMemberSession() {},
    async resolveMemberApproval() {},
  };

  const { service, close } = createTeamChatService({ dbPath: ":memory:", memberRunner: runner });
  try {
    const created = await service.createRoom({
      name: "登录交付小队",
      project: {
        workspaceKey: "local:E:/zcode-full",
        workspacePath: "E:/zcode-full",
        projectLabel: "zcode-full",
        isolation: "worktree",
        worktreeBranch: "team/oauth",
      },
      members: [
        { roleName: "chief", displayName: "Chief", isAdmin: true },
        {
          roleName: "backend",
          displayName: "后端工程师",
          modelSelection: { providerId: "deepseek", modelId: "deepseek-v4.1" },
        },
        {
          roleName: "frontend",
          displayName: "前端工程师",
          modelSelection: { providerId: "workbuddy", modelId: "hy4-flash" },
        },
      ],
    });

    await service.sendMessage({ roomId: created.room.roomId, text: "请并行完成 OAuth 登录" });
    await waitTick(80);

    const paused = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.ok(paused);
    assert.equal(paused.room.status, "paused_rate_limit");
    assert.equal(paused.calls.find((c) => c.goal === "实现回调接口")?.status, "done");
    assert.equal(paused.calls.find((c) => c.goal === "接入前端页面")?.status, "rate_limited");
    // 后端的角色记忆已落盘且跨群可见
    assert.equal(
      paused.memories.some((m) => m.scope === "role" && m.scopeKey === "backend"),
      true,
    );

    // 切换前端模型并直接发送「继续」或调用 resumeCheckpoint：先验证换模后发送「继续」
    const feMember = paused.members.find((m) => m.roleName === "frontend")!;
    await service.mutateRoom({
      kind: "updateMemberModel",
      roomId: created.room.roomId,
      memberId: feMember.memberId,
      modelSelection: { providerId: "anthropic", modelId: "claude-4.5-sonnet" },
    });
    const receipt = await service.sendMessage({ roomId: created.room.roomId, text: "继续" });
    assert.equal(receipt.resumedCheckpoint, true);
    await waitTick(100);

    const after = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.ok(after);
    assert.equal(after.room.status, "idle");
    assert.equal(after.goal?.status, "complete");
    // 后端已完成任务绝不重跑，只执行过 1 次
    assert.equal(invocations.filter((i) => i.role === "backend").length, 1);
    // 前端第 2 次续跑使用了新切换的 Claude 模型并带入后端成果交接
    const feRuns = invocations.filter((i) => i.role === "frontend");
    assert.equal(feRuns.length, 2);
    assert.equal(feRuns[1]?.model?.modelId, "claude-4.5-sonnet");
    assert.match(feRuns[1]!.prompt, /<verified_completed_work>/);

    // 增量快照与全量序列一致（web-remote-replayable）
    const delta = await service.getRoomSnapshot({
      roomId: created.room.roomId,
      afterSeq: receipt.seq,
    });
    assert.ok(delta);
    assert.equal(delta.isIncremental, true);
    assert.equal(
      delta.messages.every((m) => m.seq > receipt.seq),
      true,
    );
  } finally {
    close();
  }
});

test("team-chat free group mid-chat bindProject bumps partIndex, blocks secret memories, and resolves approvals", async () => {
  let resolvedDecision: string | undefined;
  const runner: TeamMemberExecutionPort = {
    async runMemberTurn(req) {
      req.onApprovalRequired?.({
        childSessionId: "sess_child_1",
        interactionId: "int_1",
        title: "允许执行 git push",
        detail: "git push origin main",
        riskLevel: "high",
      });
      return { sessionId: "sess_child_1", text: "等待审批后完成。" };
    },
    async stopMemberSession() {},
    async resolveMemberApproval(req) {
      resolvedDecision = `${req.interactionId}:${req.decision}`;
    },
  };

  const { service, close } = createTeamChatService({ dbPath: ":memory:", memberRunner: runner });
  try {
    const room = await service.createRoom({
      name: "自由讨论组",
      project: null,
      members: [{ roleName: "chief", displayName: "Chief", isAdmin: true }],
    });
    await service.sendMessage({ roomId: room.room.roomId, text: "帮我推送代码" });
    await waitTick(60);

    const withApproval = await service.getRoomSnapshot({ roomId: room.room.roomId });
    const pending = withApproval?.approvals.find((a) => a.status === "pending");
    assert.ok(pending);
    await service.controlRoom({
      action: "resolveApproval",
      roomId: room.room.roomId,
      approvalId: pending.approvalId,
      decision: "approve",
    });
    assert.equal(resolvedDecision, "int_1:approve");

    // 凭据硬门禁拦截明文 Key
    await assert.rejects(
      () =>
        service.mutateRoom({
          kind: "addMemory",
          roomId: room.room.roomId,
          scope: "group",
          scopeKey: room.room.roomId,
          title: "token",
          content: "api_key=sk-1234567890abcdefghijklmnop",
        }),
      /TEAM_MEMORY_SECRET_BLOCKED/,
    );

    // 中途挂载项目：partIndex 递增、历史保留
    const bound = await service.mutateRoom({
      kind: "bindProject",
      roomId: room.room.roomId,
      project: {
        workspaceKey: "local:E:/my-blog",
        workspacePath: "E:/my-blog",
        projectLabel: "my-blog",
        isolation: "shared",
      },
    });
    assert.ok(bound);
    assert.equal(bound.room.partIndex, 2);
    assert.equal(bound.room.project?.workspaceKey, "local:E:/my-blog");
    assert.equal(bound.members[0]?.boundSessionId, undefined);
    assert.ok(bound.messages.length >= 2);
  } finally {
    close();
  }
});

test("team-chat safe-boundary 429 auto-fallback retries once on configured fallback model", async () => {
  const attemptedModels: string[] = [];
  const runner: TeamMemberExecutionPort = {
    async runMemberTurn(req) {
      const id = req.modelSelection?.modelId ?? "default";
      attemptedModels.push(id);
      if (id === "claude-4.5-sonnet") {
        return {
          sessionId: "sess_rev",
          text: "",
          rateLimited: true,
          errorCode: "http_429",
          errorMessage: "429 Too Many Requests",
        };
      }
      return {
        sessionId: "sess_rev",
        text: "自动切备选模型完成审查，无阻断问题。",
        toolSummary: { toolCount: 1, editedFiles: 0, durationMs: 220, details: ["Read auth.ts"] },
      };
    },
    async stopMemberSession() {},
    async resolveMemberApproval() {},
  };

  const { service, close } = createTeamChatService({ dbPath: ":memory:", memberRunner: runner });
  try {
    const room = await service.createRoom({
      name: "备选模型验证群",
      members: [
        {
          roleName: "reviewer",
          displayName: "审查专家",
          isAdmin: true,
          readOnly: true,
          modelSelection: { providerId: "anthropic", modelId: "claude-4.5-sonnet" },
          fallbackSelection: { providerId: "openai", modelId: "gpt-5.3" },
        },
      ],
    });
    await service.sendMessage({ roomId: room.room.roomId, text: "帮我检查鉴权代码" });
    await waitTick(80);
    const snap = await service.getRoomSnapshot({ roomId: room.room.roomId });
    assert.deepEqual(attemptedModels, ["claude-4.5-sonnet", "gpt-5.3"]);
    assert.equal(snap?.room.status, "idle");
    assert.ok(snap?.messages.some((m) => m.text.includes("自动切备选模型完成审查")));
  } finally {
    close();
  }
});
