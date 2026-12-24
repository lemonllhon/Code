import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ITeamChatService, ModelSelectionView } from "@lcode/services";
import type {
  CreateTeamRoomInput,
  ParseQuickTeamProjectCandidate,
  TeamChatChangeEvent,
  TeamMemoryEntry,
  TeamMember,
  TeamRoomSnapshot,
  TeamRoomSummary,
} from "@lcode/shared";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TeamChatWorkspace } from "@/features/team-chat/TeamChatWorkspace.js";
import { TeamChatSidebarRoomsStrip } from "@/features/team-chat/TeamChatSidebarSection.js";
import { TeamFeedbackFixture, teamFeedbackService } from "./team-chat-feedback.js";
import {
  ProjectTeamGroupQuickButton,
  ProjectTeamRoomsList,
  TeamChatSidebarProvider,
} from "@/features/team-chat/TeamChatSidebarContext.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const modelView = {
  revision: 1,
  providers: [
    {
      providerId: "deepseek",
      providerName: "DeepSeek",
      config: { api: { type: "openai-chat-completions" } },
      models: [{ modelId: "deepseek-v4.1", modelName: "DeepSeek V4.1", config: {} }],
    },
    {
      providerId: "openai",
      providerName: "OpenAI",
      config: { api: { type: "openai-chat-completions" } },
      models: [{ modelId: "gpt-5.3", modelName: "GPT-5.3", config: {} }],
    },
    {
      providerId: "anthropic",
      providerName: "Anthropic",
      config: { api: { type: "anthropic" } },
      models: [{ modelId: "claude-4.5-sonnet", modelName: "Claude 4.5 Sonnet", config: {} }],
    },
  ],
} as unknown as ModelSelectionView;

const fixtureProjects: ParseQuickTeamProjectCandidate[] = [
  { workspaceKey: "local:E:/zcode-full", workspacePath: "E:/zcode-full", label: "zcode-full" },
  { workspaceKey: "local:E:/ProtoScope", workspacePath: "E:/ProtoScope", label: "ProtoScope" },
];

const SECRET_REGEX = /(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY)/i;

function createInMemoryTeamChatFixtureService(): ITeamChatService {
  let rejectNextResume = false;
  let rejectNextApproval = false;
  let observeOriginal = false;
  let rejectFirstWorktreePreview = true;
  let rejectFirstBind = true;
  let rejectFirstArchiveList = true;
  let delayBeforeDelete = false;
  let delayNextProgress = false;
  async function waitForRelease() {
    await new Promise<void>((resolve) =>
      window.addEventListener("team-fixture:release-old-data", () => resolve(), { once: true }),
    );
  }
  const deleteTokenByRoom = new Map<string, string>();
  const listeners = new Set<(event: TeamChatChangeEvent) => void>();
  const emitter = {
    event: (listener: (event: TeamChatChangeEvent) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire: (event: TeamChatChangeEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
  const rooms = new Map<string, TeamRoomSnapshot>();
  let seqCounter = 0;
  let idCounter = 0;
  let backendRunCount = 0;
  let frontendRunCount = 0;

  const nextId = (prefix: string) => `${prefix}_${++idCounter}`;
  const notify = (roomId: string, kind: TeamChatChangeEvent["kind"]) => {
    const snap = rooms.get(roomId);
    emitter.fire({ roomId, seq: snap?.latestSeq ?? 0, revision: snap?.revision ?? 0, kind });
  };

  const appendMsg = (
    snap: TeamRoomSnapshot,
    msg: Omit<
      TeamRoomSnapshot["messages"][number],
      "seq" | "messageId" | "roomId" | "partIndex" | "createdAt"
    >,
  ) => {
    const seq = ++seqCounter;
    snap.messages = [
      ...snap.messages,
      {
        ...msg,
        roomId: snap.room.roomId,
        messageId: nextId("tmsg"),
        partIndex: snap.room.partIndex,
        seq,
        createdAt: Date.now(),
      },
    ];
    snap.latestSeq = seq;
    snap.revision += 1;
  };

  const toSummary = (snap: TeamRoomSnapshot): TeamRoomSummary => ({
    room: snap.room,
    members: snap.members,
    activeGoalTitle: snap.goal?.title,
    activeGoalStageLabel: snap.goal
      ? `${snap.goal.stages.filter((s) => s.status === "passed").length}/${snap.goal.stages.length}`
      : undefined,
    pendingApprovalCount: snap.approvals.filter((a) => a.status === "pending").length,
    rateLimitedMemberCount: snap.members.filter((m) => m.status === "rate_limited").length,
    lastMessagePreview: snap.messages.at(-1)?.text.slice(0, 80),
    lastMessageAt: snap.messages.at(-1)?.createdAt,
    latestSeq: snap.latestSeq,
  });

  const service: ITeamChatService = {
    onDidChange: emitter.event,

    async listRooms(filter) {
      if (filter?.includeArchived && rejectFirstArchiveList) {
        rejectFirstArchiveList = false;
        throw new Error("fixture: archive list unavailable");
      }
      const summaries = [...rooms.values()]
        .filter((snap) => filter?.includeArchived || !snap.room.archivedAt)
        .map(toSummary);
      if (delayBeforeDelete) await waitForRelease();
      return summaries;
    },

    async previewRoomDeletion({ roomId }) {
      const snap = rooms.get(roomId);
      if (!snap) throw new Error("Room not found");
      const hasWorktree = snap.room.project?.isolation === "worktree";
      if (hasWorktree && rejectFirstWorktreePreview) {
        rejectFirstWorktreePreview = false;
        throw new Error("fixture: TEAM_DELETE_CONFLICT (ownership)");
      }
      const pending = Boolean(snap.room.deletionPending);
      const confirmationToken = nextId("preview");
      deleteTokenByRoom.set(roomId, confirmationToken);
      return {
        roomId,
        roomName: snap.room.name,
        memberCount: snap.members.length,
        sessionCount: hasWorktree ? 3 : 0,
        completedCount: pending && hasWorktree ? 1 : 0,
        messageCount: pending ? null : hasWorktree ? 59 : 0,
        // 原工作区恢复连接后，剩余会话仍有待确认项，不能仅因清理已开始就隐藏停止提示。
        hasActive: hasWorktree,
        hasWorktree,
        pending,
        confirmationToken,
      };
    },

    async getRoomSnapshot({ roomId, afterSeq }) {
      const snap = rooms.get(roomId);
      if (!snap) return null;
      if (delayBeforeDelete) await waitForRelease();
      const snapshot = {
        ...snap,
        fromSeq: afterSeq ?? 0,
        isIncremental: Boolean(afterSeq),
        messages: afterSeq ? snap.messages.filter((m) => m.seq > afterSeq) : [...snap.messages],
      };
      if (delayNextProgress) {
        delayNextProgress = false;
        const released = waitForRelease();
        window.dispatchEvent(new Event("team-fixture:progress-held"));
        await released;
      }
      return snapshot;
    },

    async parseQuickTeam(input) {
      const isolation = /独立分支|worktree/i.test(input.prompt) ? "worktree" : "shared";
      const matched = input.projects.find((p) =>
        input.prompt.toLowerCase().includes(p.label.toLowerCase()),
      );
      return {
        roomName: matched ? `${matched.label} 登录模块交付小队` : "团队协作小队",
        project: matched
          ? {
              workspaceKey: matched.workspaceKey,
              workspacePath: matched.workspacePath,
              projectLabel: matched.label,
              isolation,
            }
          : null,
        projectMatchReason: matched ? `自动命中项目「${matched.label}」` : "自由群",
        isolation,
        members: [
          {
            roleName: "chief",
            displayName: "Chief",
            avatar: "C",
            color: "blue",
            isAdmin: true,
            readOnly: false,
          },
          {
            roleName: "backend",
            displayName: "后端工程师",
            avatar: "后",
            color: "emerald",
            isAdmin: false,
            readOnly: false,
            modelSelection: { providerId: "deepseek", modelId: "deepseek-v4.1" },
          },
          {
            roleName: "frontend",
            displayName: "前端工程师",
            avatar: "前",
            color: "cyan",
            isAdmin: false,
            readOnly: false,
            modelSelection: { providerId: "openai", modelId: "gpt-5.3" },
          },
          {
            roleName: "reviewer",
            displayName: "代码审查专家",
            avatar: "审",
            color: "orange",
            isAdmin: false,
            readOnly: true,
            modelSelection: { providerId: "anthropic", modelId: "claude-4.5-sonnet" },
          },
        ],
        initialPrompt: input.prompt,
      };
    },

    async createRoom(input: CreateTeamRoomInput) {
      const now = Date.now();
      const roomId = nextId("room");
      const members: TeamMember[] = input.members.map((m) => ({
        memberId: m.memberId ?? nextId("tmem"),
        roleName: m.roleName,
        displayName: m.displayName,
        avatar: m.avatar ?? m.displayName.slice(0, 1),
        color: m.color ?? "blue",
        readOnly: Boolean(m.readOnly),
        isAdmin: Boolean(m.isAdmin),
        modelSelection: m.modelSelection,
        fallbackSelection: m.fallbackSelection,
        skills: m.skills ?? [],
        status: "idle",
        lastReadSeq: 0,
        updatedAt: now,
      }));
      const snap: TeamRoomSnapshot = {
        room: {
          roomId,
          name: input.name,
          announcement: "",
          project: input.project ?? null,
          permissionMode: input.permissionMode ?? "build",
          adminMemberId: members.find((m) => m.isAdmin)?.memberId ?? members[0]?.memberId ?? null,
          partIndex: 1,
          status: "idle",
          stagnantCount: 0,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        members,
        messages: [],
        calls: [],
        goal: null,
        pastGoals: [],
        tasks: [],
        approvals: [],
        memories: [],
        latestSeq: 0,
        fromSeq: 0,
        isIncremental: false,
        revision: 1,
      };
      rooms.set(roomId, snap);
      notify(roomId, "created");
      return { ...snap };
    },

    async sendMessage(input) {
      const snap = rooms.get(input.roomId);
      if (!snap) throw new Error("Room not found");
      appendMsg(snap, {
        envelope: "invite",
        senderType: "user",
        senderName: "你",
        text: input.text,
        mentions: [],
        attachments: input.attachments ?? [],
      });

      if (
        snap.room.status === "paused_rate_limit" &&
        /^(继续|continue)$/i.test(input.text.trim())
      ) {
        await service.controlRoom({ action: "resumeCheckpoint", roomId: input.roomId });
        return {
          roomId: input.roomId,
          messageId: snap.messages.at(-1)!.messageId,
          seq: snap.latestSeq,
          resumedCheckpoint: true,
          invitedMemberIds: [],
        };
      }

      if (input.text.includes("模拟审批")) {
        rejectNextApproval = input.text.includes("交付失败");
        const backend = snap.members.find((m) => m.roleName === "backend") ?? snap.members[0]!;
        snap.approvals = [
          ...snap.approvals,
          {
            approvalId: nextId("tapp"),
            roomId: input.roomId,
            memberId: backend.memberId,
            interactionId: "int_push",
            title: "执行 git push --force-with-lease",
            detail: "需要批准推送分支至远端仓库",
            riskLevel: "high",
            status: "pending",
            createdAt: Date.now(),
          },
        ];
        if (rejectNextApproval) {
          const current = snap.approvals.at(-1)!;
          backend.boundSessionId = "current-backend-session";
          current.childSessionId = backend.boundSessionId;
          snap.approvals = [
            ...snap.approvals,
            { ...current, approvalId: "old-part", childSessionId: "previous-session" },
            { ...current, approvalId: "other-room", roomId: "another-room" },
            { ...current, approvalId: "other-member", memberId: snap.room.adminMemberId! },
            { ...current, approvalId: "unbound", childSessionId: undefined },
            { ...current, approvalId: "removed", memberId: "missing", childSessionId: undefined },
          ];
        }
        snap.room.status = "paused_approval";
        notify(input.roomId, "updated");
      } else if (input.text === "模拟成员工具进度") {
        const backend = snap.members.find((m) => m.roleName === "backend")!;
        const frontend = snap.members.find((m) => m.roleName === "frontend")!;
        const reviewer = snap.members.find((m) => m.roleName === "reviewer")!;
        const workers = [backend, frontend, reviewer];
        snap.members = snap.members.map((m) =>
          workers.includes(m)
            ? {
                ...m,
                status: "working",
                activeTaskSummary: m === backend ? "核对登录接口" : undefined,
              }
            : m,
        );
        const backendTools = [
          { tool: "Glob", status: "completed", target: "src" },
          { tool: "Read", status: "completed", target: "package.json" },
          { tool: "Read", status: "completed", target: "index.ts" },
          { tool: "Read", status: "completed", target: "login.ts" },
          { tool: "Grep", status: "completed", target: "api" },
          {
            tool: "Read",
            status: "completed",
            target: "validateAuthenticationRequestParameters.test.ts",
          },
          { tool: "Read", status: "completed", target: "types.ts" },
          { tool: "Grep", status: "completed", target: "http" },
          { tool: "Read", status: "completed", target: "router.ts" },
          { tool: "Read", status: "completed", target: "config.ts" },
          { tool: "Grep", status: "error", target: "routes" },
          { tool: "Read", status: "completed", target: "server.ts" },
        ] satisfies NonNullable<TeamRoomSnapshot["liveTurns"]>[number]["recentTools"];
        const base = {
          text: "",
          activeTools: [],
          elapsedMs: 74000,
          updatedAt: Date.now(),
        };
        snap.liveTurns = [
          {
            ...base,
            memberId: backend.memberId,
            phase: "thinking",
            toolCount: 26,
            recentTools: backendTools,
          },
          {
            ...base,
            memberId: frontend.memberId,
            phase: "running_tools",
            activeTools: ["Read"],
            toolCount: 3,
            recentTools: [{ tool: "Read", status: "running", target: "login.tsx" }],
          },
          // 旧版快照不带 recentTools，也应能看到本轮累计次数。
          { ...base, memberId: reviewer.memberId, phase: "thinking", toolCount: 5 },
        ];
        notify(input.roomId, "progress");
        // 用事件推进同一 seq 的进度，不靠定时器抢在任务结束前检查。
        window.addEventListener(
          "team-fixture:hold-progress",
          () => {
            delayNextProgress = true;
            notify(input.roomId, "progress");
          },
          { once: true },
        );
        window.addEventListener(
          "team-fixture:stream-tools",
          () => {
            snap.liveTurns = snap.liveTurns?.map((turn) =>
              turn.memberId === backend.memberId
                ? { ...turn, text: "正在核对接口定义。", phase: "streaming", updatedAt: Date.now() }
                : turn,
            );
            notify(input.roomId, "progress");
          },
          { once: true },
        );
        window.addEventListener(
          "team-fixture:finish-tools",
          () => {
            snap.members = snap.members.map((m) => ({
              ...m,
              status: "idle",
              activeTaskSummary: undefined,
            }));
            snap.liveTurns = [];
            appendMsg(snap, {
              envelope: "visible",
              senderType: "member",
              senderMemberId: backend.memberId,
              senderName: backend.displayName,
              senderRole: backend.roleName,
              text: "接口核对完成。",
              mentions: [],
              attachments: [],
              toolSummary: {
                toolCount: 26,
                editedFiles: 0,
                elapsedMs: 76000,
                details: backendTools.map(
                  ({ tool, status, target }) => `${tool} ${target} (${status})`,
                ),
              },
            });
            notify(input.roomId, "message");
          },
          { once: true },
        );
      } else if (input.text.includes("模拟流式")) {
        const chief = snap.members.find((m) => m.isAdmin) ?? snap.members[0]!;
        chief.status = "working";
        snap.liveTurns = [
          {
            memberId: chief.memberId,
            phase: "streaming",
            text: "正在分析仓库结构与变更...",
            activeTools: ["Read"],
            toolCount: 1,
            elapsedMs: 2400,
            updatedAt: Date.now(),
          },
        ];
        notify(input.roomId, "progress");
        setTimeout(() => {
          chief.status = "idle";
          snap.liveTurns = [];
          appendMsg(snap, {
            envelope: "visible",
            senderType: "member",
            senderMemberId: chief.memberId,
            senderName: chief.displayName,
            senderRole: chief.roleName,
            text: "流式分析完成。",
            mentions: [],
            attachments: [],
          });
          notify(input.roomId, "message");
        }, 400);
      } else if (input.text.startsWith("模拟并行失败")) {
        const chief = snap.members.find((m) => m.isAdmin)!;
        const backend = snap.members.find((m) => m.roleName === "backend")!;
        const frontend = snap.members.find((m) => m.roleName === "frontend")!;
        const batchId = nextId("batch");
        const failedId = nextId("call");
        backend.status = "failed";
        backend.lastFailureSource = { kind: "call", callId: failedId };
        backend.lastErrorCode = "execution_error";
        frontend.status = "working";
        snap.room.status = "running";
        snap.calls = [backend, frontend].map((member) => ({
          callId: member === backend ? failedId : nextId("call"),
          roomId: input.roomId,
          batchId,
          callerMemberId: chief.memberId,
          targetMemberId: member.memberId,
          goal: member.roleName,
          status: member === backend ? "failed" : "running",
          attempt: 1,
          startedAt: Date.now(),
          ...(member === backend ? { endedAt: Date.now(), errorCode: member.lastErrorCode } : {}),
        }));
        notify(input.roomId, "updated");
      } else if (input.text.startsWith("模拟断点")) {
        const chief = snap.members.find((m) => m.isAdmin)!;
        const frontend = snap.members.find((m) => m.roleName === "frontend")!;
        const kind = input.text.split(" ")[1] ?? "";
        rejectNextResume = kind === "session_not_found" || kind === "member_turn_unconfirmed";
        observeOriginal = [
          "member_turn_timeout",
          "member_turn_unconfirmed",
          "legacy_busy",
          "mixed_busy",
        ].includes(kind);
        frontend.status = kind === "pending" ? "working" : "idle";
        snap.room.status = "idle";
        if (kind === "stagnant") {
          snap.room.status = "paused_stagnant";
        } else {
          chief.status = "failed";
          chief.boundSessionId = "original-chief-session";
          chief.lastErrorCode =
            kind === "legacy"
              ? "execution_error"
              : kind === "mixed" || kind === "pending"
                ? "session_unavailable"
                : kind;
          chief.lastErrorMessage =
            kind === "legacy" ? "v4 command sendText rejected (proto.sessionNotFound)" : undefined;
          if (kind === "legacy_busy" || kind === "mixed_busy") {
            chief.lastErrorCode = "session_unavailable";
            chief.lastErrorMessage =
              "原会话仍在执行或等待审批，消息未发送。请先处理上一轮任务再重试。";
          }
          if (kind === "mixed" || kind === "mixed_busy") {
            if (kind === "mixed_busy")
              snap.members = [frontend, ...snap.members.filter((m) => m !== frontend)];
            frontend.status = "rate_limited";
            frontend.lastErrorCode = "http_429";
            snap.room.status = "paused_rate_limit";
            const batchId = nextId("batch");
            snap.calls = [chief, frontend].map((member) => ({
              callId: nextId("call"),
              roomId: input.roomId,
              batchId,
              callerMemberId: snap.members.find((m) => m.roleName === "backend")!.memberId,
              targetMemberId: member.memberId,
              goal: "回归验证",
              status: member === chief ? "failed" : "rate_limited",
              errorCode: member.lastErrorCode,
              attempt: 1,
              startedAt: Date.now(),
              endedAt: Date.now(),
            }));
          }
        }
        notify(input.roomId, "updated");
      } else if (input.text.includes("模拟限流")) {
        const chief = snap.members.find((m) => m.isAdmin) ?? snap.members[0]!;
        const backend = snap.members.find((m) => m.roleName === "backend") ?? chief;
        const frontend = snap.members.find((m) => m.roleName === "frontend") ?? chief;
        backendRunCount += 1;
        frontendRunCount += 1;
        const batchId = nextId("batch");
        appendMsg(snap, {
          envelope: "visible",
          senderType: "member",
          senderMemberId: chief.memberId,
          senderName: chief.displayName,
          senderRole: chief.roleName,
          text: `收到！@${backend.displayName} 和 @${frontend.displayName} 并行开工。`,
          mentions: [`@${backend.displayName}`, `@${frontend.displayName}`],
          attachments: [],
        });
        appendMsg(snap, {
          envelope: "result",
          senderType: "member",
          senderMemberId: backend.memberId,
          senderName: backend.displayName,
          senderRole: backend.roleName,
          senderModel: "deepseek/deepseek-v4.1",
          text: `后端接口完成（run #${backendRunCount}），单测 6/6 全过。`,
          mentions: [],
          attachments: [],
          toolSummary: {
            toolCount: 2,
            editedFiles: 1,
            elapsedMs: 1200,
            details: ["Edit auth.ts", "Run vitest"],
          },
        });
        backend.status = "done";
        frontend.status = "rate_limited";
        frontend.lastErrorCode = "http_429";
        snap.calls = [
          {
            callId: nextId("call"),
            roomId: input.roomId,
            batchId,
            callerMemberId: chief.memberId,
            targetMemberId: backend.memberId,
            goal: "后端实现",
            status: "done",
            attempt: 1,
            startedAt: Date.now(),
            endedAt: Date.now(),
          },
          {
            callId: nextId("call"),
            roomId: input.roomId,
            batchId,
            callerMemberId: chief.memberId,
            targetMemberId: frontend.memberId,
            goal: "前端实现",
            status: "rate_limited",
            attempt: 1,
            startedAt: Date.now(),
            endedAt: Date.now(),
            errorCode: "http_429",
          },
        ];
        snap.tasks = [
          ...snap.tasks,
          ...snap.calls.map((call) => ({
            taskId: `task_${call.callId}`,
            roomId: input.roomId,
            ownerMemberId: call.targetMemberId,
            title: call.goal,
            status: call.status === "done" ? ("done" as const) : ("blocked" as const),
            notes: [],
            createdAt: call.startedAt,
            updatedAt: call.endedAt ?? call.startedAt,
          })),
        ];
        snap.room.status = "paused_rate_limit";
        notify(input.roomId, "updated");
      } else {
        notify(input.roomId, "message");
      }
      return {
        roomId: input.roomId,
        messageId: snap.messages.at(-1)!.messageId,
        seq: snap.latestSeq,
        resumedCheckpoint: false,
        invitedMemberIds: [],
      };
    },

    async mutateRoom(mutation) {
      const snap = rooms.get(mutation.roomId);
      if (!snap) return null;
      if (mutation.kind === "delete") {
        if (
          !mutation.confirmationToken ||
          deleteTokenByRoom.get(mutation.roomId) !== mutation.confirmationToken
        ) {
          throw new Error("fixture: missing or stale confirmation");
        }
        deleteTokenByRoom.delete(mutation.roomId);
        if (snap.room.archivedAt && !snap.room.deletionPending) {
          snap.room = { ...snap.room, deletionPending: true };
          notify(mutation.roomId, "updated");
          throw new Error("fixture: TEAM_DELETE_FAILED");
        }
        if (snap.room.project?.isolation === "worktree" && !snap.room.deletionPending) {
          snap.room = { ...snap.room, deletionPending: true };
          notify(mutation.roomId, "updated");
          throw new Error("fixture: TEAM_DELETE_UNAVAILABLE (disconnected)");
        }
        if (snap.room.deletionPending || snap.room.archivedAt) {
          // 模拟删除前的更新触发查询，旧响应要等浏览器观察到删除结果后才返回。
          delayBeforeDelete = true;
          notify(mutation.roomId, "updated");
          delayBeforeDelete = false;
        }
        const existed = rooms.delete(mutation.roomId);
        if (existed) notify(mutation.roomId, "deleted");
        return null;
      } else if (mutation.kind === "rename") {
        snap.room = {
          ...snap.room,
          name: mutation.name.trim() || snap.room.name,
          updatedAt: Date.now(),
        };
      } else if (mutation.kind === "archive") {
        snap.room = {
          ...snap.room,
          status:
            snap.room.status === "idle" || snap.room.status === "archived"
              ? mutation.archived
                ? "archived"
                : "idle"
              : snap.room.status,
          archivedAt: mutation.archived ? Date.now() : undefined,
          updatedAt: Date.now(),
        };
      } else if (mutation.kind === "bindProject") {
        if (rejectFirstBind) {
          rejectFirstBind = false;
          throw new Error("fixture: TEAM_DELETE_BUSY");
        }
        snap.room = {
          ...snap.room,
          project: mutation.project,
          partIndex: snap.room.partIndex + 1,
          updatedAt: Date.now(),
        };
      } else if (mutation.kind === "setPermissionMode") {
        snap.room = {
          ...snap.room,
          permissionMode: mutation.permissionMode,
          updatedAt: Date.now(),
        };
      } else if (mutation.kind === "updateGoal") {
        snap.goal = mutation.goal;
      } else if (mutation.kind === "addMember") {
        const m = mutation.member;
        snap.members = [
          ...snap.members,
          {
            memberId: m.memberId ?? nextId("tmem"),
            roleName: m.roleName,
            displayName: m.displayName,
            avatar: m.avatar ?? m.displayName.slice(0, 1),
            color: m.color ?? "indigo",
            readOnly: Boolean(m.readOnly),
            isAdmin: Boolean(m.isAdmin),
            modelSelection: m.modelSelection,
            fallbackSelection: m.fallbackSelection,
            skills: m.skills ?? [],
            status: "idle",
            lastReadSeq: snap.latestSeq,
            updatedAt: Date.now(),
          },
        ];
      } else if (mutation.kind === "removeMember") {
        snap.members = snap.members.filter((m) => m.memberId !== mutation.memberId);
      } else if (mutation.kind === "updateMemberModel") {
        snap.members = snap.members.map((m) =>
          m.memberId === mutation.memberId
            ? {
                ...m,
                ...(mutation.modelSelection !== undefined
                  ? { modelSelection: mutation.modelSelection ?? undefined }
                  : {}),
                ...(mutation.fallbackSelection !== undefined
                  ? { fallbackSelection: mutation.fallbackSelection ?? undefined }
                  : {}),
              }
            : m,
        );
      } else if (mutation.kind === "updateMemberSkills") {
        snap.members = snap.members.map((m) =>
          m.memberId === mutation.memberId ? { ...m, skills: mutation.skills } : m,
        );
      } else if (mutation.kind === "upsertTask") {
        const existingIdx = mutation.taskId
          ? snap.tasks.findIndex((t) => t.taskId === mutation.taskId)
          : -1;
        const nextTask = {
          taskId: mutation.taskId ?? nextId("task"),
          roomId: snap.room.roomId,
          ownerMemberId: mutation.ownerMemberId,
          title: mutation.title,
          status: mutation.status ?? ("active" as const),
          notes: existingIdx >= 0 ? snap.tasks[existingIdx]!.notes : [],
          createdAt: existingIdx >= 0 ? snap.tasks[existingIdx]!.createdAt : Date.now(),
          updatedAt: Date.now(),
        };
        snap.tasks =
          existingIdx >= 0
            ? snap.tasks.map((t, idx) => (idx === existingIdx ? nextTask : t))
            : [...snap.tasks, nextTask];
      } else if (mutation.kind === "addMemory") {
        if (SECRET_REGEX.test(mutation.title) || SECRET_REGEX.test(mutation.content)) {
          throw new Error("TEAM_MEMORY_SECRET_BLOCKED");
        }
        const now = Date.now();
        const entry: TeamMemoryEntry = {
          memoryId: nextId("tmemry"),
          scope: mutation.scope,
          scopeKey: mutation.scopeKey,
          title: mutation.title,
          content: mutation.content,
          createdAt: now,
          updatedAt: now,
        };
        snap.memories = [entry, ...snap.memories];
      } else if (mutation.kind === "deleteMemory") {
        snap.memories = snap.memories.filter((m) => m.memoryId !== mutation.memoryId);
      }
      notify(mutation.roomId, "updated");
      return { ...snap };
    },

    async controlRoom(input) {
      const snap = rooms.get(input.roomId);
      if (!snap) throw new Error("Room not found");
      if (input.action === "resumeCheckpoint") {
        if (snap.room.status === "running" && snap.calls.some((c) => c.status === "failed")) {
          const call = snap.calls.find((c) => c.status === "failed")!;
          const target = snap.members.find((m) => m.memberId === call.targetMemberId)!;
          if (input.memberId !== target.memberId || input.applyToAllBlocked)
            throw new Error("Parallel retry must target the failed member");
          // 模拟派发回包在新一次失败通知后才送达。保留同批成员，不能因重试清空整个批次。
          const dispatched = structuredClone(snap);
          dispatched.members.find((m) => m.memberId === target.memberId)!.status = "working";
          dispatched.calls.find((c) => c.callId === call.callId)!.status = "running";
          if (input.modelSelection) target.modelSelection = input.modelSelection;
          call.attempt += 1;
          const failedAgain = call.attempt === 2;
          if (!failedAgain) {
            target.status = "done";
            call.status = "done";
          }
          appendMsg(snap, {
            envelope: "event",
            senderType: "system",
            senderName: "群协调器",
            text: `${target.roleName} ${input.modelSelection?.modelId ?? "原模型"} ${failedAgain ? "再次失败" : "已完成"}`,
            mentions: [],
            attachments: [],
          });
          notify(input.roomId, "message");
          if (failedAgain) await waitForRelease();
          return dispatched;
        }
        if (rejectNextResume) {
          rejectNextResume = false;
          throw new Error("fixture: submission failed");
        }
        const observing = observeOriginal;
        if (observing) {
          if (
            input.modelSelection ||
            !snap.members.some((m) => m.memberId === input.memberId && m.isAdmin)
          )
            throw new Error("Observation must target the original member without switching models");
          await new Promise<void>((resolve) => {
            window.addEventListener("team-fixture:finish-observation", () => resolve(), {
              once: true,
            });
            window.dispatchEvent(new Event("team-fixture:observing"));
          });
          observeOriginal = false;
        }
        if (
          snap.members.some((m) => m.status === "failed") ||
          snap.room.status === "paused_stagnant"
        ) {
          const target = snap.members.find((m) => m.memberId === input.memberId);
          appendMsg(snap, {
            envelope: "event",
            senderType: "system",
            senderName: "系统协调",
            text: input.modelSelection
              ? `换模对象 ${input.applyToAllBlocked ? "全部" : target?.roleName} ${input.modelSelection.modelId}`
              : observing
                ? "已查看原任务"
                : "仅重试",
            mentions: [],
            attachments: [],
          });
          snap.members = snap.members.map((m) => ({
            ...m,
            status: "idle",
            lastErrorCode: undefined,
            lastErrorMessage: undefined,
          }));
          snap.calls = [];
          snap.room.status = "idle";
          notify(input.roomId, "updated");
          return { ...snap };
        }
        const frontend = snap.members.find((m) => m.status === "rate_limited") ?? snap.members[0]!;
        if (input.modelSelection) frontend.modelSelection = input.modelSelection;
        frontendRunCount += 1;
        frontend.status = "done";
        frontend.lastErrorCode = undefined;
        snap.calls = snap.calls.map((c) =>
          c.status === "rate_limited" ? { ...c, status: "done" } : c,
        );
        snap.tasks = snap.tasks.map((task) =>
          snap.calls.some((c) => task.taskId === `task_${c.callId}` && c.status === "done")
            ? { ...task, status: "done" }
            : task,
        );
        snap.room.status = "idle";
        appendMsg(snap, {
          envelope: "result",
          senderType: "member",
          senderMemberId: frontend.memberId,
          senderName: frontend.displayName,
          senderRole: frontend.roleName,
          senderModel: frontend.modelSelection
            ? `${frontend.modelSelection.providerId}/${frontend.modelSelection.modelId}`
            : undefined,
          text:
            "断点续跑完成（`frontendRun=" +
            frontendRunCount +
            "`, `backendRun=" +
            backendRunCount +
            "`）",
          mentions: [],
          attachments: [],
        });
      } else if (input.action === "resolveApproval") {
        if (rejectNextApproval) {
          rejectNextApproval = false;
          throw new Error("fixture: approval delivery failed");
        }
        const approved = input.decision === "approve" || input.decision === "approve_always";
        snap.approvals = snap.approvals.map((a) =>
          a.approvalId === input.approvalId
            ? {
                ...a,
                status: approved ? "approved" : "rejected",
                resolvedAt: Date.now(),
              }
            : a,
        );
        snap.room.status = snap.members.some((m) => m.status === "working") ? "running" : "idle";
        appendMsg(snap, {
          envelope: "event",
          senderType: "system",
          senderName: "系统协调",
          text: approved ? "审批已通过并继续执行" : "审批已拒绝",
          mentions: [],
          attachments: [],
        });
      }
      notify(input.roomId, "updated");
      return { ...snap };
    },

    async listMemories(input) {
      const snap = rooms.get(input.roomId);
      return snap?.memories ?? [];
    },
  };
  return service;
}

const teamChatService = createInMemoryTeamChatFixtureService();
const services = {
  teamChatService,
  feedbackService: teamFeedbackService,
  modelSelectionService: {
    getView: async () => modelView,
    onDidChange: () => ({ dispose() {} }),
  },
  subagentsService: {
    list: async () => ({
      agents: [],
      userAgents: [
        {
          id: "sec_auditor",
          name: "sec_auditor",
          description: "安全审计专家",
          systemPrompt: "Audit auth flows and permissions.",
          color: "orange",
          disallowedTools: ["Edit", "Write"],
          skills: ["code-review"],
        },
      ],
      pluginAgents: [],
      capability: { canCreate: true },
    }),
  },
  skillsService: {
    list: async () => ({
      skills: [
        {
          id: "code-review",
          name: "code-review",
          description: "Code Review",
          body: "",
          path: "",
          scope: "workspace",
          enabled: true,
        },
        {
          id: "tdd-workflow",
          name: "tdd-workflow",
          description: "TDD Workflow",
          body: "",
          path: "",
          scope: "user",
          enabled: true,
        },
      ],
      capability: {},
      diagnostics: [],
    }),
  },
  gitService: {
    getRepositorySummary: async (req: { workspacePath: string }) => ({
      workspacePath: req.workspacePath,
      repoRoot: req.workspacePath,
      workspaceInRepoPath: "",
      autoRefreshWatchPaths: [],
      branchName: "feat/login-worktree",
      trackingBranchName: null,
      headRefType: "branch",
      ahead: 2,
      behind: 0,
      isDirty: true,
      isGitAvailable: true,
      isRepository: true,
    }),
    getChanges: async () => [{ path: "auth.ts" }, { path: "login.tsx" }, { path: "auth.test.ts" }],
  },
} as unknown as IServiceAccessor;

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider
    initialLocale={
      new URLSearchParams(location.search).get("locale") === "en-US" ? "en-US" : "zh-CN"
    }
  >
    <PlatformProvider platform={platform}>
      <ServiceProvider services={services}>
        <TabStoreProvider>
          <TooltipProvider>
            <TeamChatSidebarProvider activeRoomId={null}>
              <div style={{ display: "flex", height: "100vh", width: "100vw", overflow: "hidden" }}>
                <div
                  data-testid="fixture-sidebar-project-strip"
                  className="hidden w-52 shrink-0 flex-col border-r border-border bg-surface-subtle/40 p-2 md:flex"
                >
                  <div className="flex items-center justify-between px-1 py-1 text-ui-xs font-semibold">
                    <span>ProtoScope</span>
                    <ProjectTeamGroupQuickButton workspaceKey="local:E:/ProtoScope" />
                  </div>
                  <ProjectTeamRoomsList workspaceKey="local:E:/ProtoScope" />
                  {teamFeedbackService && <TeamChatSidebarRoomsStrip />}
                </div>
                <div style={{ minWidth: 0, flex: 1, height: "100%", overflow: "hidden" }}>
                  <TeamChatWorkspace projects={fixtureProjects} />
                </div>
              </div>
            </TeamChatSidebarProvider>
            {teamFeedbackService && <TeamFeedbackFixture />}
          </TooltipProvider>
        </TabStoreProvider>
      </ServiceProvider>
    </PlatformProvider>
  </LCodeIntlProvider>,
);
