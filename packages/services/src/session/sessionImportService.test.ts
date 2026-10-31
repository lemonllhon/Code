import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionImportRequestSchema } from "@lcode/shared";
import { TaskIndexRepo } from "./taskIndexRepo.js";
import { importClaudeNativeSessions } from "./claude-native/claudeNativeSessionImportService.js";
import {
  buildImportedSessionTaskFile,
  buildImportedTaskId,
} from "./claude-native/buildImportedClaudeTaskFile.js";
import { parseClaudeNativeSessionFile } from "./claude-native/claudeNativeSessionImportParser.js";
import { scanExternalSessions } from "./sessionImportSources.js";
import { getLegacyTaskSessionSnapshotPath, getDataBaseDir, setDataBaseDir } from "../paths.js";

const conversation = (id: string) => ({
  id,
  title: id,
  create_time: 1_759_276_800,
  update_time: 1_759_276_900,
  current_node: "a",
  mapping: {
    u: {
      parent: null,
      message: { author: { role: "user" }, content: { content_type: "text", parts: ["question"] } },
    },
    a: {
      parent: "u",
      message: {
        author: { role: "assistant" },
        content: { content_type: "text", parts: ["answer"] },
      },
    },
  },
});

test("ChatGPT migration writes searchable history, isolates workspace identity, and continues after a failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-import-service-"));
  const previousBase = getDataBaseDir();
  setDataBaseDir(root);
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  const workspacePath = join(root, "workspace");
  await mkdir(workspacePath);
  const chatgptJson = JSON.stringify([
    conversation("first"),
    conversation("fail"),
    conversation("last"),
  ]);
  const importedIds: string[] = [];
  const request = {
    provider: "chatgpt" as const,
    workspacePath,
    workspaceIdentity: "remote-fixture",
    chatgptJson,
    sessionIds: ["first", "fail", "unknown", "last", "first"],
  };
  try {
    const candidates = await scanExternalSessions({
      ...request,
      sessionIds: undefined,
    } as never).catch(() => null);
    assert.equal(candidates, null, "unknown scan fields are rejected at the RPC boundary");
    assert.equal(
      (await scanExternalSessions({ provider: "chatgpt", workspacePath, chatgptJson, limit: 1 }))
        .length,
      1,
    );
    assert.equal(
      (
        await scanExternalSessions({
          provider: "chatgpt",
          workspacePath,
          chatgptJson,
          modifiedSince: Date.now(),
        })
      ).length,
      0,
    );
    const result = await importClaudeNativeSessions({
      ...request,
      taskIndexRepo: repo,
      createImportedSession: async (source) => {
        if (source.sessionId === "fail") throw new Error("fixture_import_failure");
        const taskId = buildImportedTaskId({
          ...source,
          workspaceIdentity: request.workspaceIdentity,
        });
        importedIds.push(taskId);
        const file = buildImportedSessionTaskFile(source, undefined, taskId);
        return { ...file.meta, mode: "build", workspaceIdentity: request.workspaceIdentity };
      },
      onTaskImported: () => {},
    });
    assert.equal(result.imported.length, 2);
    assert.equal(result.failed[0]!.reason, "fixture_import_failure");
    assert.equal(result.skipped[0]!.sessionId, "unknown");
    const rows = await repo.listTaskMetas({
      workspacePath,
      workspaceIdentity: request.workspaceIdentity,
    });
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.migrationSource === "chatgpt" && row.model === undefined));
    assert.equal((await repo.listTaskMetas({ workspacePath })).length, 0);
    const filePath = getLegacyTaskSessionSnapshotPath(
      workspacePath,
      importedIds[0]!,
      request.workspaceIdentity,
    );
    const snapshot = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(
      snapshot.messages.map((m: { content: string }) => m.content),
      ["question", "answer"],
    );
    assert.equal(snapshot.meta.mode, undefined);
    assert.equal(snapshot.meta.updatedAt, 1_759_276_900_000);
    const repeated = await importClaudeNativeSessions({
      ...request,
      sessionIds: ["first"],
      taskIndexRepo: repo,
      onTaskImported: () => {},
    });
    // 无运行时回调的兼容路径也应按 identity 生成同一个目标 ID。
    assert.equal(repeated.imported[0]!.taskId, importedIds[0]);
    assert.equal(
      (await repo.listTaskMetas({ workspacePath, workspaceIdentity: request.workspaceIdentity }))
        .length,
      2,
    );
    assert.equal(JSON.parse(await readFile(filePath, "utf8")).messages.length, 2);
    const missing = await importClaudeNativeSessions({
      ...request,
      workspacePath: join(root, "missing"),
      taskIndexRepo: repo,
      onTaskImported: () => {},
    });
    assert.ok(
      missing.skipped.every((item) =>
        ["workspace_path_missing", "session_not_found_or_workspace_mismatch"].includes(item.reason),
      ),
    );
    await assert.rejects(
      scanExternalSessions({ provider: "chatgpt", workspacePath, chatgptJson: "invalid" }),
    );
    assert.equal(
      sessionImportRequestSchema.safeParse({ provider: "other", sessionIds: ["first"] }).success,
      false,
    );
  } finally {
    repo.close();
    setDataBaseDir(previousBase);
    await rm(root, { recursive: true, force: true });
  }
});

test("Claude parser and task ID remain compatible while external runtime settings are removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-claude-import-"));
  const sourcePath = join(root, "session.jsonl");
  try {
    await writeFile(
      sourcePath,
      [
        {
          type: "user",
          sessionId: "claude-1",
          cwd: root,
          timestamp: "2026-10-01T00:00:00Z",
          message: { role: "user", content: "question" },
        },
        {
          type: "assistant",
          sessionId: "claude-1",
          cwd: root,
          timestamp: "2026-10-01T00:00:01Z",
          message: {
            role: "assistant",
            model: "source-model",
            content: [{ type: "text", text: "answer" }],
          },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    const source = await parseClaudeNativeSessionFile({
      filePath: sourcePath,
      sourcePath,
      workspacePath: root,
      sessionId: "claude-1",
    });
    const file = buildImportedSessionTaskFile(source);
    assert.match(file.meta.taskId, /^claude-import-/);
    assert.equal(file.meta.migrationSource, "claudeCode");
    assert.equal(file.meta.model, undefined);
    assert.equal(file.meta.mode, undefined);
    assert.deepEqual(
      file.messages.map((message) => message.content),
      ["question", "answer"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Codex service imports only discovered rollouts and leaves source files unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-codex-import-"));
  const previousBase = getDataBaseDir();
  const previousCodexHome = process.env.CODEX_HOME;
  const codexHome = join(root, "codex");
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  setDataBaseDir(root);
  process.env.CODEX_HOME = codexHome;
  try {
    const directory = join(codexHome, "sessions");
    await mkdir(directory, { recursive: true });
    const timestamp = "2026-10-01T00:00:00Z";
    const records = [
      {
        type: "session_meta",
        timestamp,
        payload: { id: "codex-1", cwd: root, source: "cli", timestamp },
      },
      { type: "event_msg", timestamp, payload: { type: "user_message", message: "question" } },
      { type: "event_msg", timestamp, payload: { type: "agent_message", message: "answer" } },
    ];
    const raw = records.map((record) => JSON.stringify(record)).join("\n");
    const sourcePath = join(directory, "rollout.jsonl");
    await writeFile(sourcePath, raw);
    const corrupt = [
      { ...records[0], payload: { ...records[0]!.payload, id: "corrupt" } },
      ...Array.from({ length: 32 }, () => ({ type: "turn_context", payload: {} })),
    ];
    await writeFile(
      join(directory, "corrupt.jsonl"),
      `${corrupt.map((record) => JSON.stringify(record)).join("\n")}\ninvalid`,
    );
    const candidates = await scanExternalSessions({ provider: "codex", workspacePath: root });
    assert.equal(candidates.length, 2);
    const result = await importClaudeNativeSessions({
      provider: "codex",
      workspacePath: root,
      sessionIds: ["corrupt", "codex-1", "unknown"],
      taskIndexRepo: repo,
      onTaskImported: () => {},
    });
    assert.equal(result.imported.length, 1);
    assert.equal(result.imported[0]!.provider, "codex");
    assert.equal(result.failed[0]!.sessionId, "corrupt");
    assert.equal(result.skipped[0]!.sessionId, "unknown");
    assert.equal((await repo.listTaskMetas({ workspacePath: root }))[0]!.migrationSource, "codex");
    assert.equal(await readFile(sourcePath, "utf8"), raw);
    assert.match(result.imported[0]!.taskId, /^codex-import-/);
  } finally {
    repo.close();
    setDataBaseDir(previousBase);
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await rm(root, { recursive: true, force: true });
  }
});
