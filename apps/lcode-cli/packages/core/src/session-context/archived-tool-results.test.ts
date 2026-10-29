import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  ReadSessionContextInputSchema,
  type MessageWithParts,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
} from "@lcode/contracts";
import { toolResultContentHash } from "../compact/tool-result-reference.js";
import { readSessionContextToolEntry } from "../tool/handlers/read-session-context.js";
import type { ToolExecutionContext } from "../tool/types.js";

const session = {
  id: "sess_fixture",
  directory: resolve("archive-fixture"),
  time: { created: 1, updated: 1 },
} as SessionInfo;
const output = "alpha\r\nbeta\r\ngamma";
const messages = [
  {
    info: { id: "msg_original", role: "assistant", sessionID: session.id },
    parts: [
      {
        id: "part_original",
        type: "tool",
        messageID: "msg_original",
        sessionID: session.id,
        tool: "Bash",
        callID: "call-original",
        state: { status: "completed", output, input: {}, metadata: {} },
      },
    ],
  },
] as unknown as MessageWithParts[];
const reference = {
  toolCallId: "call-original",
  contentHash: toolResultContentHash(output),
  startLine: 2,
  maxLines: 1,
};

async function read(
  options: { hash?: string; target?: SessionInfo; records?: MessageWithParts[] } = {},
) {
  const context = {
    sessionId: "sess_current" as SessionId,
    workspaceRoot: session.directory,
    abortSignal: new AbortController().signal,
    toolCallId: "call-read",
    traceId: "trace-fixture",
    model: {
      generateText: async () => {
        throw new Error("Archive retrieval must not invoke a model");
      },
    },
    sessionStore: {
      getSession: async () => options.target ?? session,
      messages: async () => options.records ?? messages,
    } as unknown as SessionStorePort,
  } as unknown as ToolExecutionContext;
  return (await readSessionContextToolEntry.handler(
    {
      sessionId: session.id,
      query: "exact historical tool result",
      toolResults: [
        { ...reference, contentHash: options.hash ?? reference.contentHash },
        { ...reference, startLine: 3, contentHash: options.hash ?? reference.contentHash },
      ],
    },
    context,
  )) as { content: string; status: string; references?: unknown[] };
}

test("C03 batch archive retrieval preserves exact CRLF line contents without a model", async () => {
  const result = await read();
  assert.equal(result.status, "success");
  assert.match(result.content, /2\tbeta/);
  assert.match(result.content, /3\tgamma/);
  assert.equal(result.references?.length, 2);
});

test("C04 unknown hashes fail closed instead of returning a different result", async () => {
  const result = await read({ hash: "0".repeat(64) });
  assert.doesNotMatch(result.content, /alpha|beta|gamma/);
  assert.match(result.content, /unavailable/);
});

test("C08 archived outputs remain workspace scoped", async () => {
  const result = await read({
    target: { ...session, directory: resolve("other-archive-fixture") },
  });
  assert.equal(result.status, "not_found");
  assert.doesNotMatch(result.content, /alpha|beta|gamma/);
});

test("C06 discarded rewind branch cannot be reintroduced through archive references", async () => {
  const target = {
    ...session,
    revert: {
      targetMessageID: "msg_original",
      keptMessageIDs: [],
      branchCutAfterMessageID: "msg_original",
    },
  } as unknown as SessionInfo;
  const result = await read({ target });
  assert.match(result.content, /unavailable/);
  assert.doesNotMatch(result.content, /alpha|beta|gamma/);
});

test("C03 archive contract bounds batch/range and excludes capsule mutation", () => {
  const input = { sessionId: session.id, query: "fixture", toolResults: [reference] };
  assert.equal(ReadSessionContextInputSchema.safeParse(input).success, true);
  assert.equal(
    ReadSessionContextInputSchema.safeParse({ ...input, toolResults: Array(9).fill(reference) })
      .success,
    false,
  );
  assert.equal(
    ReadSessionContextInputSchema.safeParse({ ...input, strategy: "handoff", persistCapsule: true })
      .success,
    false,
  );
});
