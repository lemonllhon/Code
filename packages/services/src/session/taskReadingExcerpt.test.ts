import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskIndexRepo } from "./taskIndexRepo.js";
import test from "node:test";
import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import { recentTaskReadingExcerpt } from "./taskReadingExcerpt.js";

function message(id: string, role: string, text: string, extra: Record<string, unknown> = {}) {
  return { info: { messageId: id, role, ...extra }, parts: [{ type: "text", text }] };
}

test("reading excerpt keeps only the latest visible exchange and never joins distinct inputs", () => {
  const read = (...messages: unknown[]) =>
    recentTaskReadingExcerpt(messages as LCodeSessionStateSnapshot["messages"]);
  const first = message("1", "user", "first");
  const second = message("2", "user", "second");
  const reply = message("3", "assistant", "result", { parentMessageId: "2" });
  const hidden = message("4", "user", "secret", { synthetic: true, visibility: "model_only" });
  assert.deepEqual(read(first, second, reply, hidden), {
    kind: "reply",
    text: "result",
    request: "second",
  });
  assert.deepEqual(read(first, reply), { kind: "reply", text: "result" });
  assert.deepEqual(read(first, reply, second), { kind: "request", text: "second" });
  assert.equal(read(hidden), undefined);
  assert.deepEqual(
    read(first, {
      ...reply,
      parts: [
        { type: "text", text: "Starting" },
        { type: "tool-call" },
        { type: "text", text: "Finished" },
      ],
    }),
    { kind: "reply", text: "Finished" },
  );
  assert.deepEqual(
    read(
      message("6", "user", "Ship silently appended instruction", {
        metadata: { epilogueStart: 4 },
      }),
    ),
    { kind: "request", text: "Ship" },
  );
  assert.ok(read(message("5", "user", "x".repeat(100000)))!.text.length <= 640);
});

test("an old index has a bounded historical excerpt; new content, identity and permanent removal stay isolated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reading-index-"));
  const repo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  const meta = {
    taskId: "same",
    workspacePath: "/ws",
    mode: "edit" as const,
    updatedAt: 1,
    createdAt: 1,
    title: "title",
    traceId: "fixture",
  };
  const remote = { ...meta, workspaceIdentity: "remote-other" };
  try {
    await repo.syncTaskMeta({ meta, searchableText: "a".repeat(200_000) });
    await repo.syncTaskMeta({ meta: remote, searchableText: "remote" });
    assert.deepEqual((await repo.getTaskMeta(meta))?.readingExcerpt, {
      kind: "history",
      text: "a".repeat(640),
    });
    const readingExcerpt = { kind: "reply" as const, text: "done", request: "ship" };
    await repo.syncTaskMeta({ meta: { ...meta, readingExcerpt }, searchableText: "updated" });
    await repo.syncTaskMeta({ meta: { ...meta, title: "renamed" } });
    assert.deepEqual((await repo.getTaskMeta(meta))?.readingExcerpt, readingExcerpt);
    assert.deepEqual((await repo.getTaskMeta(remote))?.readingExcerpt, {
      kind: "history",
      text: "remote",
    });
    await repo.purgeTaskHistory(meta);
    assert.equal(await repo.getTaskMeta(meta), null);
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});
