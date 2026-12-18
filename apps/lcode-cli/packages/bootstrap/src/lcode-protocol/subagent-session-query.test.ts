import assert from "node:assert/strict";
import test from "node:test";
import {
  createSessionEvent,
  SessionEventType,
  type MessageId,
  type MessageWithParts,
  type PartId,
  type SessionEvent,
  type SessionId,
  type SessionInfo,
  type SessionProjection,
} from "@lcode/contracts";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { loadHydrationSubagentsSeed } from "./subagent-hydration-seed.js";
import { projectSessionSubagents } from "./subagent-session-query.js";

function timedEvent(
  type: SessionEventType,
  sessionId: SessionId,
  payload: Record<string, unknown>,
  timestampMs: number,
): SessionEvent {
  return {
    ...createSessionEvent(type, sessionId, payload),
    timestamp: new Date(timestampMs),
  };
}

function makeChildSession(parentId: SessionId, childId: string, updated: number): SessionInfo {
  return {
    id: childId as SessionId,
    parentID: parentId,
    taskType: "subagent_child",
    directory: "/workspace/repo",
    time: { created: 100, updated },
  } as SessionInfo;
}

function makeAssistantInfo(
  id: string,
  sessionID: SessionId,
  created: number,
  completed?: number,
): MessageWithParts["info"] {
  return {
    id: id as MessageId,
    sessionID,
    role: "assistant",
    parentID: `user-${sessionID}` as MessageId,
    mode: "build",
    agent: "lcode-agent",
    path: { cwd: "/workspace/repo", root: "/workspace/repo" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    ...(completed !== undefined ? { finish: "stop" } : {}),
    time: completed !== undefined ? { created, completed } : { created },
  };
}

function makeAssistantCompletion(
  sessionId: string,
  text: string,
  completedAt: number,
): MessageWithParts {
  return {
    info: makeAssistantInfo(
      `msg-${sessionId}-${completedAt}`,
      sessionId as SessionId,
      completedAt - 50,
      completedAt,
    ),
    parts: [
      {
        id: `part-${sessionId}-${completedAt}` as PartId,
        sessionID: sessionId as SessionId,
        messageID: `msg-${sessionId}-${completedAt}` as MessageId,
        type: "text",
        text,
      },
    ],
  };
}

function makeUserPrompt(sessionId: string, text: string, createdAt: number): MessageWithParts {
  return {
    info: {
      id: `user-${sessionId}-${createdAt}` as MessageId,
      sessionID: sessionId as SessionId,
      role: "user",
      agent: "lcode-agent",
      time: { created: createdAt },
    },
    parts: [
      {
        id: `part-u-${sessionId}-${createdAt}` as PartId,
        sessionID: sessionId as SessionId,
        messageID: `user-${sessionId}-${createdAt}` as MessageId,
        type: "text",
        text,
      },
    ],
  };
}

test("projectSessionSubagents surfaces finished siblings in ended while parallel foreground Agent batch is still running", () => {
  const parentId = "sess_parent_batch" as SessionId;
  const parentSession = {
    id: parentId,
    taskType: "interactive",
    directory: "/workspace/repo",
    time: { created: 10, updated: 900 },
  } as SessionInfo;

  // 同一条父 assistant 消息并发调度 4 个前台 Agent，整批收敛前 4 条 SQLite part 均保持 status="running"
  const messages: MessageWithParts[] = [
    {
      info: makeAssistantInfo("msg-parent-a1", parentId, 100),
      parts: [1, 2, 3, 4].map((index) => ({
        id: `part-agent-${index}` as PartId,
        sessionID: parentId,
        messageID: "msg-parent-a1" as MessageId,
        type: "tool" as const,
        callID: `call-${index}`,
        tool: "Agent",
        state: {
          status: "running" as const,
          input: {
            description: `审查子任务 ${index}`,
            subagent_type: "reviewer",
          },
          time: { start: 100 },
        },
      })),
    },
  ];

  const parentEvents: SessionEvent[] = [
    ...[1, 2, 3, 4].map((index) =>
      timedEvent(
        SessionEventType.SubagentSpawned,
        parentId,
        {
          agentId: `agent-${index}`,
          agentType: "reviewer",
          childSessionId: `sess_subagent_agent-${index}`,
          description: `审查子任务 ${index}`,
          parentToolCallId: `call-${index}`,
          status: "running",
        },
        100 + index,
      ),
    ),
    // 前 3 个子智能体已结束并发出 SubagentStopped，第 4 个仍在运行
    ...[1, 2, 3].map((index) =>
      timedEvent(
        SessionEventType.SubagentStopped,
        parentId,
        {
          agentId: `agent-${index}`,
          agentType: "reviewer",
          childSessionId: `sess_subagent_agent-${index}`,
          description: `审查子任务 ${index}`,
          parentToolCallId: `call-${index}`,
          status: "completed",
          summaryText: `结论摘要 ${index}`,
        },
        300 + index * 100,
      ),
    ),
  ];

  const parentProjection = {
    status: "running",
    activeToolCalls: [
      { toolCallId: "call-1", toolName: "Agent", status: "completed" },
      { toolCallId: "call-2", toolName: "Agent", status: "completed" },
      { toolCallId: "call-3", toolName: "Agent", status: "completed" },
      { toolCallId: "call-4", toolName: "Agent", status: "running" },
    ],
    backgroundTasks: [],
  } as unknown as SessionProjection;

  const childSessionsById = new Map<string, SessionInfo>(
    [1, 2, 3, 4].map((index) => [
      `sess_subagent_agent-${index}`,
      makeChildSession(parentId, `sess_subagent_agent-${index}`, 300 + index * 100),
    ]),
  );
  const childMessagesById = new Map<string, readonly MessageWithParts[]>([
    [
      "sess_subagent_agent-1",
      [makeAssistantCompletion("sess_subagent_agent-1", "结论摘要 1", 400)],
    ],
    [
      "sess_subagent_agent-2",
      [makeAssistantCompletion("sess_subagent_agent-2", "结论摘要 2", 500)],
    ],
    [
      "sess_subagent_agent-3",
      [makeAssistantCompletion("sess_subagent_agent-3", "结论摘要 3", 600)],
    ],
    ["sess_subagent_agent-4", [makeUserPrompt("sess_subagent_agent-4", "执行中", 104)]],
  ]);
  const childProjectionsById = new Map<string, SessionProjection>([
    [
      "sess_subagent_agent-4",
      {
        status: "running",
        activeToolCalls: [],
        backgroundTasks: [],
      } as unknown as SessionProjection,
    ],
  ]);

  const result = projectSessionSubagents({
    revision: 7,
    parentSession,
    messages,
    parentEvents,
    parentProjection,
    childSessionsById,
    childMessagesById,
    childProjectionsById,
  });

  assert.deepEqual(
    result.running.map((item) => item.childSessionId),
    ["sess_subagent_agent-4"],
  );
  assert.deepEqual(
    result.ended.map((item) => ({
      childSessionId: item.childSessionId,
      status: item.status,
      summary: item.summary,
      title: item.title,
    })),
    [
      {
        childSessionId: "sess_subagent_agent-3",
        status: "success",
        summary: "结论摘要 3",
        title: "审查子任务 3",
      },
      {
        childSessionId: "sess_subagent_agent-2",
        status: "success",
        summary: "结论摘要 2",
        title: "审查子任务 2",
      },
      {
        childSessionId: "sess_subagent_agent-1",
        status: "success",
        summary: "结论摘要 1",
        title: "审查子任务 1",
      },
    ],
  );
});

test("SendMessage resume clears prior stoppedStatus while running and adopts latest summary upon re-completion", () => {
  const parentId = "sess_parent_resume" as SessionId;
  const childId = "sess_subagent_agent-r1";
  const parentSession = {
    id: parentId,
    taskType: "interactive",
    directory: "/workspace/repo",
    time: { created: 10, updated: 900 },
  } as SessionInfo;

  const messages: MessageWithParts[] = [
    {
      info: makeAssistantInfo("msg-a1", parentId, 100, 200),
      parts: [
        {
          id: "part-1" as PartId,
          sessionID: parentId,
          messageID: "msg-a1" as MessageId,
          type: "tool",
          callID: "call-initial",
          tool: "Agent",
          state: {
            status: "completed",
            title: "Agent",
            metadata: {},
            input: { description: "初轮审查", subagent_type: "reviewer" },
            output: "初轮输出\nagentId: agent-r1",
            time: { start: 100, end: 200 },
          },
        },
      ],
    },
  ];

  const baseEvents: SessionEvent[] = [
    timedEvent(
      SessionEventType.SubagentSpawned,
      parentId,
      {
        agentId: "agent-r1",
        agentType: "reviewer",
        childSessionId: childId,
        description: "初轮审查",
        parentToolCallId: "call-initial",
        status: "running",
      },
      100,
    ),
    timedEvent(
      SessionEventType.SubagentStopped,
      parentId,
      {
        agentId: "agent-r1",
        agentType: "reviewer",
        childSessionId: childId,
        parentToolCallId: "call-initial",
        status: "completed",
        summaryText: "初轮摘要",
      },
      200,
    ),
    // SendMessage 使用新的 parentToolCallId 恢复同一 agentId/childSessionId
    timedEvent(
      SessionEventType.SubagentSpawned,
      parentId,
      {
        agentId: "agent-r1",
        agentType: "reviewer",
        background: true,
        childSessionId: childId,
        description: "续接复核",
        parentToolCallId: "call-resume",
        resumed: true,
        status: "running",
      },
      300,
    ),
  ];

  // 恢复运行中：子会话末尾是尚未回答的新 user 提示，不应误读上一轮 assistant 的完成态
  const whileResumed = projectSessionSubagents({
    revision: 3,
    parentSession,
    messages,
    parentEvents: baseEvents,
    parentProjection: {
      status: "running",
      activeToolCalls: [
        { toolCallId: "call-resume", toolName: "SendMessage", status: "completed" },
      ],
      backgroundTasks: [
        {
          taskId: "agent-r1",
          taskKind: "subagent",
          childSessionId: childId,
          status: "running",
          startedAt: new Date(300),
        },
      ],
    } as unknown as SessionProjection,
    childSessionsById: new Map([[childId, makeChildSession(parentId, childId, 310)]]),
    childMessagesById: new Map([
      [
        childId,
        [
          makeAssistantCompletion(childId, "初轮摘要", 200),
          makeUserPrompt(childId, "请继续核对第二部分", 305),
        ],
      ],
    ]),
    childProjectionsById: new Map(),
  });

  assert.equal(whileResumed.running.length, 1);
  assert.equal(whileResumed.ended.length, 0);

  // 恢复轮次完成：采用最新轮次的摘要与结束时间
  const afterResumedStop = projectSessionSubagents({
    revision: 4,
    parentSession,
    messages,
    parentEvents: [
      ...baseEvents,
      timedEvent(
        SessionEventType.SubagentStopped,
        parentId,
        {
          agentId: "agent-r1",
          agentType: "reviewer",
          childSessionId: childId,
          parentToolCallId: "call-resume",
          status: "completed",
          summaryText: "二轮最新摘要",
        },
        450,
      ),
    ],
    childSessionsById: new Map([[childId, makeChildSession(parentId, childId, 450)]]),
    childMessagesById: new Map([
      [
        childId,
        [
          makeAssistantCompletion(childId, "初轮摘要", 200),
          makeUserPrompt(childId, "请继续核对第二部分", 305),
          makeAssistantCompletion(childId, "二轮最新摘要", 450),
        ],
      ],
    ]),
    childProjectionsById: new Map(),
  });

  assert.equal(afterResumedStop.running.length, 0);
  assert.equal(afterResumedStop.ended.length, 1);
  assert.equal(afterResumedStop.ended[0]?.summary, "二轮最新摘要");
  assert.equal(afterResumedStop.ended[0]?.endedAt, 450);
});

test("loadHydrationSubagentsSeed excludes finished siblings during in-flight foreground batch", async () => {
  const parentId = "sess_parent_seed" as SessionId;
  const parentSession = {
    id: parentId,
    taskType: "interactive",
    directory: "/workspace/repo",
    time: { created: 10, updated: 500 },
  } as SessionInfo;

  const messages: MessageWithParts[] = [
    {
      info: makeAssistantInfo("msg-seed-a1", parentId, 100),
      parts: [1, 2].map((index) => ({
        id: `part-seed-${index}` as PartId,
        sessionID: parentId,
        messageID: "msg-seed-a1" as MessageId,
        type: "tool" as const,
        callID: `seed-call-${index}`,
        tool: "Agent",
        state: {
          status: "running" as const,
          input: { description: `任务 ${index}`, subagent_type: "reviewer" },
          time: { start: 100 },
        },
      })),
    },
  ];

  const liveEvents: SessionEvent[] = [
    createSessionEvent(SessionEventType.SubagentSpawned, parentId, {
      agentId: "seed-1",
      childSessionId: "sess_subagent_seed-1",
      parentToolCallId: "seed-call-1",
      status: "running",
    }),
    createSessionEvent(SessionEventType.SubagentSpawned, parentId, {
      agentId: "seed-2",
      childSessionId: "sess_subagent_seed-2",
      parentToolCallId: "seed-call-2",
      status: "running",
    }),
    createSessionEvent(SessionEventType.SubagentStopped, parentId, {
      agentId: "seed-1",
      childSessionId: "sess_subagent_seed-1",
      parentToolCallId: "seed-call-1",
      status: "completed",
      summaryText: "已完成 1",
    }),
  ];

  const liveParent = {
    stateRevision: 9,
    eventStore: { getEvents: async () => liveEvents },
    app: {
      runtime: {
        getProjection: async () =>
          ({
            status: "running",
            activeToolCalls: [
              { toolCallId: "seed-call-1", toolName: "Agent", status: "completed" },
              { toolCallId: "seed-call-2", toolName: "Agent", status: "running" },
            ],
            backgroundTasks: [],
          }) as unknown as SessionProjection,
      },
    },
  };

  const context = {
    sessions: new Map([
      [
        "sess_subagent_seed-2",
        {
          app: {
            runtime: {
              getProjection: async () =>
                ({
                  status: "running",
                  activeToolCalls: [],
                  backgroundTasks: [],
                }) as unknown as SessionProjection,
            },
          },
        },
      ],
    ]),
    deps: {
      sessionStore: {
        getSession: async (id: SessionId) =>
          id === "sess_subagent_seed-1" || id === "sess_subagent_seed-2"
            ? makeChildSession(parentId, String(id), 300)
            : null,
        messages: async () => [],
      },
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const seed = await loadHydrationSubagentsSeed({
    context,
    sessionId: parentId,
    parentSession,
    liveParent: liveParent as never,
    messages,
  });

  assert.deepEqual(seed.childSessionIds, ["sess_subagent_seed-1", "sess_subagent_seed-2"]);
  assert.deepEqual(
    seed.running.map((item) => item.childSessionId),
    ["sess_subagent_seed-2"],
  );
});
