import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChatGPTExport, parseCodexSession } from "./externalSessionImportParser.js";
import { scanCodexSessions } from "./externalSessionImportRepo.js";
import { buildImportedTaskId } from "./claude-native/buildImportedClaudeTaskFile.js";
import { lcodeSessionImportHistorySchema } from "@lcode/shared";

const timestamp = "2026-10-01T00:00:00Z";
const meta = (source: unknown = "cli") => ({
  type: "session_meta",
  timestamp,
  payload: { id: "session-1", cwd: "/fixture/repo", timestamp, source },
});
const event = (type: string, message: string) => ({
  type: "event_msg",
  timestamp,
  payload: { type, message },
});
const response = (role: string, text: string) => ({
  type: "response_item",
  timestamp,
  payload: {
    type: "message",
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }],
  },
});
const node = (parent: string | null, role: string, text: string, extra = {}) => ({
  parent,
  message: {
    author: { role },
    create_time: 1_759_276_800,
    content: { content_type: "text", parts: [text] },
    ...extra,
  },
});
const conversation = () => ({
  id: "chat-1",
  title: "Imported chat",
  create_time: 1_759_276_800,
  update_time: 1_759_276_900,
  current_node: "a2",
  mapping: {
    root: { parent: null, message: null },
    sys: node("root", "system", "secret"),
    u1: node("sys", "user", "question"),
    old: node("u1", "assistant", "old branch"),
    a2: node("u1", "assistant", "chosen answer"),
  },
});

test("Codex imports visible events once and ignores tool/system/reasoning records", () => {
  const source = parseCodexSession(
    [
      meta(),
      response("system", "instructions"),
      response("user", "question"),
      event("user_message", "question"),
      response("assistant", "answer"),
      event("agent_message", "answer"),
      event("agent_reasoning", "private"),
    ],
    "fixture.jsonl",
    1,
  );
  assert.deepEqual(
    source.messages.map((m) => [m.role, m.content]),
    [
      ["user", "question"],
      ["assistant", "answer"],
    ],
  );
  assert.equal(source.migrationSource, "codex");
  assert.equal(source.createdAt, Date.parse(timestamp));
  assert.throws(() => parseCodexSession([meta({ subagent: { thread_spawn: {} } })], "fixture", 1));
});

test("Codex legacy response history and role-specific event fallback preserve visible text", () => {
  const source = parseCodexSession(
    [
      meta(),
      response("user", "<environment_context>cwd</environment_context>"),
      response("user", "hello"),
      response("assistant", "world"),
    ],
    "fixture",
    1,
  );
  assert.deepEqual(
    source.messages.map((m) => m.content),
    ["hello", "world"],
  );
  const mixed = parseCodexSession(
    [meta(), event("user_message", "hi"), response("assistant", "there")],
    "fixture",
    1,
  );
  assert.deepEqual(
    mixed.messages.map((m) => m.content),
    ["hi", "there"],
  );
});

test("ChatGPT follows only current branch and retains title/timestamps", () => {
  const sources = parseChatGPTExport(JSON.stringify([conversation()]), "/fixture/target");
  assert.equal(sources.length, 1);
  assert.deepEqual(
    sources[0]!.messages.map((m) => m.content),
    ["question", "chosen answer"],
  );
  assert.equal(sources[0]!.title, "Imported chat");
  assert.equal(sources[0]!.updatedAt, 1_759_276_900_000);
  assert.equal(sources[0]!.workspacePath, "/fixture/target");
  assert.throws(() => parseChatGPTExport("{}", "/fixture/target"));
  assert.throws(() => parseChatGPTExport("broken", "/fixture/target"));
});

test("ChatGPT rejects ambiguous/broken branches, hidden/tool/reasoning and non-text content", () => {
  const cyclic = conversation();
  cyclic.mapping.a2.parent = "a2";
  const missing = { ...conversation(), current_node: "missing" };
  const noCurrent = { ...conversation(), current_node: null };
  assert.equal(
    parseChatGPTExport(JSON.stringify([cyclic, missing, noCurrent]), "/fixture").length,
    0,
  );
  const hidden = conversation();
  hidden.mapping.a2 = node("u1", "assistant", "hidden", {
    metadata: { is_visually_hidden_from_conversation: true },
  });
  assert.deepEqual(
    parseChatGPTExport(JSON.stringify([hidden]), "/fixture")[0]!.messages.map((m) => m.content),
    ["question"],
  );
});

test("Codex discovery handles archives, filtering, deduplication, malformed logs and missing roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-migration-"));
  try {
    await mkdir(join(root, "sessions", "2026"), { recursive: true });
    await mkdir(join(root, "archived_sessions"));
    const raw = [meta(), event("user_message", "question")]
      .map((r) => JSON.stringify(r))
      .join("\n");
    await writeFile(join(root, "sessions", "2026", "rollout-1.jsonl"), raw);
    await writeFile(join(root, "archived_sessions", "rollout-copy.jsonl"), raw);
    await writeFile(join(root, "sessions", "broken.jsonl"), "broken");
    await writeFile(join(root, "sessions", "child.jsonl"), JSON.stringify(meta({ subagent: {} })));
    assert.equal((await scanCodexSessions({}, root)).length, 1);
    assert.equal((await scanCodexSessions({}, root))[0]!.previewTitle, "question");
    assert.equal((await scanCodexSessions({ workspacePath: "/other" }, root)).length, 0);
    assert.equal((await scanCodexSessions({ modifiedSince: Date.now() + 60_000 }, root)).length, 0);
    assert.equal((await scanCodexSessions({}, join(root, "missing"))).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migration IDs isolate sources and workspace identities, protocol accepts all sources", () => {
  const ids = ["claude", "codex", "chatgpt"].map((provider) =>
    buildImportedTaskId({ provider, workspacePath: "/fixture", sessionId: "same" }),
  );
  assert.equal(new Set(ids).size, 3);
  assert.notEqual(
    buildImportedTaskId({
      provider: "codex",
      workspacePath: "/fixture",
      sessionId: "same",
      workspaceIdentity: "remote-a",
    }),
    buildImportedTaskId({
      provider: "codex",
      workspacePath: "/fixture",
      sessionId: "same",
      workspaceIdentity: "remote-b",
    }),
  );
  for (const source of ["claudeCode", "codex", "chatgpt"]) {
    assert.equal(
      lcodeSessionImportHistorySchema.safeParse({
        source,
        messages: [{ role: "user", content: "hi", timestamp: 1 }],
      }).success,
      true,
    );
  }
});
