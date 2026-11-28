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
import { formatReadSessionContextModelContent } from "./read-session-context.js";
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

test("an unavailable archive returns a short result and a later retry can recover", async () => {
  const controller = new AbortController();
  let load: () => Promise<MessageWithParts[]> = async () => {
    throw new Error(`storage diagnostics ${"x".repeat(1800)}`);
  };
  const context = {
    workspaceRoot: session.directory,
    abortSignal: controller.signal,
    sessionStore: { getSession: async () => session, messages: () => load() },
  } as unknown as ToolExecutionContext;
  const input = {
    sessionId: session.id,
    query: "fixture",
    maxTokens: 32,
    toolResults: [reference],
  };
  const readPage = async () => {
    const result = await readSessionContextToolEntry.handler(input, context);
    assert.ok(result);
    return String(readSessionContextToolEntry.formatModelContent?.(result));
  };
  const failed = await readPage();
  assert.ok(failed.length <= 128);
  assert.match(failed, /try again/iu);
  assert.doesNotMatch(failed, /storage diagnostics/u);
  load = async () => messages;
  assert.match(await readPage(), /2\tbeta/u);
  const missing = await readSessionContextToolEntry.handler(
    { ...input, sessionId: `sess_${"x".repeat(300)}` },
    context,
  );
  assert.match(
    String(readSessionContextToolEntry.formatModelContent?.(missing)),
    /check the session reference/iu,
  );
  assert.ok(String(readSessionContextToolEntry.formatModelContent?.(missing)).length <= 128);
  controller.abort();
  await assert.rejects(readPage, { name: "AbortError" });
});

test("C03 batch archive retrieval preserves exact CRLF line contents without a model", async () => {
  const result = await read();
  assert.equal(result.status, "success");
  assert.match(result.content, /2\tbeta/);
  assert.match(result.content, /3\tgamma/);
  assert.equal(result.references?.length, 2);
});

test("an oversized line supplies an exact Unicode-safe continuation", async () => {
  const long = "x".repeat(17_000) + "😀proof" + "y".repeat(1_000) + "\r\nlast";
  const records = [
    {
      ...messages[0]!,
      parts: [
        {
          ...messages[0]!.parts[0]!,
          state: { status: "completed", output: long, input: {}, metadata: {} },
        },
      ],
    },
  ] as MessageWithParts[];
  const context = {
    workspaceRoot: session.directory,
    abortSignal: new AbortController().signal,
    sessionStore: { getSession: async () => session, messages: async () => records },
  } as unknown as ToolExecutionContext;
  const request = {
    ...reference,
    startLine: 1,
    maxLines: 2,
    contentHash: toolResultContentHash(long),
  };
  async function page(range: typeof request & { startColumn?: number }, maxTokens = 12000) {
    return (await readSessionContextToolEntry.handler(
      {
        sessionId: session.id,
        query: "proof",
        maxTokens,
        toolResults: [range],
      },
      context,
    )) as { content: string; truncated: boolean };
  }
  const first = await page(request);
  assert.deepEqual(await page({ ...request, maxLines: 6000 }, 16000), first);
  const next = /Continue with startLine: (\d+), startColumn: (\d+)/u.exec(first.content);
  assert.ok(next);
  assert.equal(first.truncated, true);
  const second = await page({
    ...request,
    startLine: Number(next[1]),
    startColumn: Number(next[2]),
  });
  assert.match(second.content, /😀proof/u);
  assert.match(second.content, /2\tlast/u);
  assert.equal(second.truncated, false);
  const missing = await page({ ...request, startLine: 8 });
  assert.match(missing.content, /outside/u);
  const splitCharacter = await page({ ...request, startColumn: 17_002 });
  assert.match(splitCharacter.content, /splits a Unicode character/u);
  const small = (await readSessionContextToolEntry.handler(
    { sessionId: session.id, query: "proof", maxTokens: 64, toolResults: [request] },
    context,
  )) as Parameters<typeof formatReadSessionContextModelContent>[0];
  assert.ok(formatReadSessionContextModelContent(small).length <= 256);
  assert.match(small.content, /Continue with startLine: 1, startColumn: [1-9]\d*/u);
});

test("C04 unknown hashes fail closed instead of returning a different result", async () => {
  const result = await read({ hash: "0".repeat(64) });
  assert.doesNotMatch(result.content, /alpha|beta|gamma/);
  assert.match(result.content, /unavailable/);
});

test("a long call ID still leaves room for a body and cursor in a small archive page", async () => {
  const toolCallId = "x".repeat(512);
  const original = messages[0]!;
  const part = original.parts[0]!;
  const body = "segment ".repeat(200);
  const records = [
    {
      ...original,
      parts: [
        {
          ...part,
          callID: toolCallId,
          state: { status: "completed", output: body, input: {}, metadata: {} },
        },
      ],
    },
  ];
  const context = {
    workspaceRoot: session.directory,
    abortSignal: new AbortController().signal,
    sessionStore: { getSession: async () => session, messages: async () => records },
  } as unknown as ToolExecutionContext;
  const result = (await readSessionContextToolEntry.handler(
    {
      sessionId: session.id,
      query: "fixture",
      maxTokens: 64,
      toolResults: [{ toolCallId, contentHash: toolResultContentHash(body) }],
    },
    context,
  )) as Parameters<typeof formatReadSessionContextModelContent>[0];
  const visible = formatReadSessionContextModelContent(result);
  assert.ok(visible.length <= 256);
  assert.match(visible, /1\tsegment/u);
  assert.match(visible, /Continue with startLine: 1, startColumn: [1-9]\d+/u);
});

test("a later tool part with a reused call ID cannot hide the original archived result", async () => {
  const recorded = messages[0]!;
  const another = {
    ...recorded,
    info: { ...recorded.info, id: "msg_new" },
    parts: [
      {
        ...recorded.parts[0]!,
        id: "part_new",
        messageID: "msg_new",
        state: { status: "completed", output: "different output", input: {}, metadata: {} },
      },
    ],
  } as MessageWithParts;
  const result = await read({ records: [...messages, another] });
  assert.match(result.content, /2\tbeta/u);
  assert.doesNotMatch(result.content, /different output/u);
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
  assert.equal(ReadSessionContextInputSchema.safeParse({ ...input, maxTokens: 31 }).success, false);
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
