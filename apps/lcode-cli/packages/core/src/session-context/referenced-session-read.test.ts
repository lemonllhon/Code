import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import {
  ReadSessionContextOutputSchema,
  type SessionInfo,
  type SessionStorePort,
  type MessageWithParts,
} from "@lcode/contracts";
import { readSessionContextToolEntry } from "../tool/handlers/read-session-context.js";
import type { ToolExecutionContext } from "../tool/types.js";

const current = {
  id: "sess_current",
  directory: resolve("project-a"),
  time: { created: 1, updated: 1 },
} as SessionInfo;
const source = {
  id: "sess_source",
  directory: resolve("worktrees/project-b"),
  time: { created: 1, updated: 1 },
} as SessionInfo;
function user(
  text: string,
  overrides: Record<string, unknown> = {},
  synthetic = false,
): MessageWithParts {
  return {
    info: {
      id: "msg_user",
      sessionID: current.id,
      role: "user",
      time: { created: 1 },
      anchor: { origin: "realUser", turnId: "turn_current" },
      ...overrides,
    },
    parts: [
      {
        id: "part_user",
        sessionID: current.id,
        messageID: "msg_user",
        type: "text",
        text,
        synthetic,
      },
    ],
  } as MessageWithParts;
}
function fixture(
  messages: MessageWithParts[],
  input: { identity?: string; turnId?: string; reverted?: boolean } = {},
) {
  let sourceReads = 0;
  const sessionStore = {
    getSession: async (id: string) =>
      id === current.id
        ? {
            ...current,
            ...(input.reverted
              ? {
                  revert: {
                    branchCutAfterMessageID: "msg_user",
                    keptMessageIDs: ["msg_keep"],
                    targetMessageID: "msg_user",
                  },
                }
              : {}),
          }
        : id === source.id
          ? { ...source, workspaceID: input.identity }
          : null,
    messages: async ({ sessionID }: { sessionID: string }) => {
      if (sessionID === current.id)
        return input.reverted
          ? [
              user("未引用来源", {
                id: "msg_keep",
                anchor: { origin: "realUser", turnId: "turn_old" },
              }),
              ...messages,
            ]
          : messages;
      sourceReads++;
      return [
        {
          ...user("跨项目来源内容"),
          info: {
            ...user("").info,
            sessionID: source.id,
            role: "assistant",
            time: { created: 1, completed: 2 },
            finish: "stop",
          },
        },
      ];
    },
  } as SessionStorePort;
  const context = {
    sessionId: current.id,
    turnId: input.turnId ?? "turn_current",
    workspaceRoot: current.directory,
    workingDirectory: current.directory,
    sessionStore,
    toolCallId: "reference_read",
    traceId: "reference_trace",
    abortSignal: new AbortController().signal,
  } as ToolExecutionContext;
  return { context, sourceReads: () => sourceReads };
}
async function read(context: ToolExecutionContext, extra = {}) {
  return ReadSessionContextOutputSchema.parse(
    await readSessionContextToolEntry.handler(
      {
        sessionId: source.id,
        query: "来源内容",
        strategy: "relevant",
        ...extra,
      },
      context,
    ),
  );
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${deliveryKind}: accepted user reference reads another project or workspace identity`, async () => {
    for (const identity of [undefined, "workspace-b"]) {
      const state = fixture([user("请参考 [来源](#sess_source)")], { identity });
      const output = await read({ ...state.context, deliveryKind });
      assert.equal(output.status, "success");
      assert.match(output.content, /跨项目来源内容/);
      assert.equal(state.sourceReads(), 1);
    }
  });
}

for (const { name, message, options } of [
  { name: "unreferenced id", message: user("没有引用") },
  {
    name: "another turn",
    message: user("#sess_source", { anchor: { origin: "realUser", turnId: "turn_old" } }),
  },
  { name: "assistant text", message: user("#sess_source", { role: "assistant" }) },
  { name: "synthetic user text", message: user("#sess_source", {}, true) },
  {
    name: "non-user origin",
    message: user("#sess_source", { anchor: { origin: "system", turnId: "turn_current" } }),
  },
  { name: "discarded branch", message: user("#sess_source"), options: { reverted: true } },
]) {
  test(`cross-project read rejects ${name}`, async () => {
    const state = fixture([message], options);
    assert.equal((await read(state.context)).status, "not_found");
    assert.equal(state.sourceReads(), 0);
  });
}

test("missing turn and unreferenced ids cannot grant access", async () => {
  const state = fixture([user("#sess_source")]);
  assert.equal((await read({ ...state.context, turnId: undefined })).status, "not_found");
  assert.equal((await read(state.context, { sessionId: "sess_other" })).status, "not_found");
  assert.equal(state.sourceReads(), 0);
});

test("referenced handoff returns a versioned summary while cross-project capsule writes stay disabled", async () => {
  const state = fixture([user("#sess_source")]);
  const output = await read(state.context, { strategy: "handoff" });
  assert.equal(output.status, "success");
  assert.ok(output.sourceVersion);
  assert.match(output.content, /跨项目来源内容/);
  let commits = 0;
  state.context.sessionStore!.commitContextCapsule = async () => {
    commits++;
    throw new Error("cross-project capsule must not be written");
  };
  assert.equal(
    (await read(state.context, { strategy: "handoff", persistCapsule: true })).status,
    "failed",
  );
  assert.equal(commits, 0);
});

test("compaction retains current accepted input references but cannot invent authorization", async () => {
  const compact = {
    info: { id: "msg_compact", sessionID: current.id, role: "assistant", time: { created: 2 } },
    parts: [
      { id: "part_compact", sessionID: current.id, messageID: "msg_compact", type: "compaction" },
    ],
  } as MessageWithParts;
  assert.equal((await read(fixture([user("#sess_source"), compact]).context)).status, "success");
  assert.equal(
    (
      await read(
        fixture([user("普通输入"), compact, user("#sess_source", { role: "assistant" })]).context,
      )
    ).status,
    "not_found",
  );
});

test("referenced source changing workspace during transcript read fails closed", async () => {
  const state = fixture([user("#sess_source")]);
  const store = state.context.sessionStore!;
  const getSession = store.getSession;
  const messages = store.messages;
  let changed = false;
  store.getSession = async (id) => {
    const result = await getSession(id);
    return result && id === source.id && changed
      ? { ...result, workspaceID: "moved-workspace" as SessionInfo["workspaceID"] }
      : result;
  };
  store.messages = async (input) => {
    const result = await messages(input);
    if (input.sessionID === source.id) changed = true;
    return result;
  };
  assert.equal((await read(state.context)).status, "not_found");
});
