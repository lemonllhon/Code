import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scanCodexSessions, readCodexImportSource } from "./externalSessionImportRepo.js";
import { sessionImportRequestSchema, sessionImportScanSchema } from "@lcode/shared";
import { writeCodexImportFixture } from "#src/domains/session/testing/sessionImportTestFixture.js";
import { normalizeCodexPath } from "./codexSessionMetadata.js";
import { sameImportWorkspace } from "./externalSessionImportRepo.js";
import { TaskIndexRepo } from "./taskIndexRepo.js";
import { importClaudeNativeSessions } from "./claude-native/claudeNativeSessionImportService.js";
import {
  getDataBaseDir,
  setDataBaseDir,
  getLegacyTaskSessionSnapshotPath,
} from "#src/foundation/paths.js";

test("Codex catalog preserves multi-root projects, names, activity and archive boundaries without requiring rollouts", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-codex-catalog-"));
  const first = join(root, "frontend");
  const second = join(root, "backend");
  const statePath = join(root, "state_5.sqlite");
  const historyPath = join(root, "thread_history_1.sqlite");
  try {
    await mkdir(first);
    await mkdir(second);
    const state = new DatabaseSync(statePath);
    state.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT,
      name TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, source TEXT,
      archived INTEGER, project_id TEXT, history_mode TEXT);
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, position INTEGER);
      CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);`);
    state.prepare("INSERT INTO projects VALUES (?, ?, ?)").run("a", "Product", 0);
    state.prepare("INSERT INTO projects VALUES (?, ?, ?)").run("b", "Product", 1);
    const addRoot = state.prepare("INSERT INTO project_roots VALUES (?, ?, ?)");
    addRoot.run("a", 0, first);
    addRoot.run("a", 1, second);
    addRoot.run("b", 0, first);
    const history = new DatabaseSync(historyPath);
    history.exec(`CREATE TABLE thread_items (thread_id TEXT, item_id TEXT, rollout_ordinal INTEGER,
      created_at_ms INTEGER, item_type TEXT, item_json TEXT);`);
    const addThread = state.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const addItem = history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?)");
    for (const [id, cwd, project, archived, source] of [
      ["a1", first, "a", 0, "vscode"],
      ["a2", second, "a", 0, "vscode"],
      ["b1", first, "b", 0, "vscode"],
      ["free", second, null, 0, "cli"],
      ["archived", first, "a", 1, "vscode"],
      ["child", first, "a", 0, '{"subagent":{}}'],
      ["empty", first, "a", 0, "vscode"],
    ] as const) {
      addThread.run(
        id,
        cwd,
        join(root, `${id}.jsonl`),
        `Named ${id}`,
        "original prompt",
        100,
        200,
        source,
        archived,
        project,
        "paginated",
      );
      if (id === "empty") continue;
      addItem.run(
        id,
        "u",
        1,
        101_000,
        "userMessage",
        JSON.stringify({ type: "userMessage", content: [{ type: "text", text: "question" }] }),
      );
      addItem.run(
        id,
        "a",
        2,
        102_000,
        "agentMessage",
        JSON.stringify({ type: "agentMessage", text: "answer", phase: "final" }),
      );
      addItem.run(
        id,
        "r",
        3,
        103_000,
        "reasoning",
        JSON.stringify({ type: "reasoning", text: "private" }),
      );
    }
    state.close();
    history.close();
    const before = await Promise.all([readFile(statePath), readFile(historyPath)]);
    await mkdir(join(root, "sessions"));
    await writeFile(
      join(root, "sessions", "orphan.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { id: "orphan", cwd: first } }),
    );
    const candidates = await scanCodexSessions({}, root);
    assert.deepEqual(candidates.map((c) => c.sessionId).sort(), ["a1", "a2", "b1", "free"]);
    const a = candidates.find((c) => c.sessionId === "a1")!;
    assert.equal(a.previewTitle, "Named a1");
    assert.equal(a.updatedAt, 200_000);
    assert.deepEqual(a.sourceProject, {
      id: "a",
      name: "Product",
      workspacePaths: [first, second],
    });
    assert.equal(candidates.find((c) => c.sessionId === "a2")!.sourceProject!.id, "a");
    assert.equal(candidates.find((c) => c.sessionId === "b1")!.sourceProject!.id, "b");
    assert.equal(candidates.find((c) => c.sessionId === "free")!.sourceProject, undefined);
    assert.equal((await scanCodexSessions({ includeArchived: true }, root)).length, 5);
    assert.equal((await scanCodexSessions({ workspacePath: second }, root)).length, 2);
    assert.equal((await scanCodexSessions({ modifiedSince: 200_001 }, root)).length, 0);
    assert.equal((await scanCodexSessions({ limit: 1 }, root)).length, 1);
    const imported = await readCodexImportSource(a, root);
    assert.equal(imported.title, a.previewTitle);
    assert.equal(imported.workspacePath, first);
    assert.equal(imported.updatedAt, 200_000);
    assert.deepEqual(
      imported.messages.map((m) => m.content),
      ["question", "answer"],
    );
    const previousBase = getDataBaseDir();
    const previousCodexHome = process.env.CODEX_HOME;
    setDataBaseDir(join(root, "destination"));
    process.env.CODEX_HOME = root;
    const taskIndexRepo = new TaskIndexRepo(join(root, "destination", "tasks.sqlite"));
    try {
      const result = await importClaudeNativeSessions({
        provider: "codex",
        workspacePath: first,
        sessionIds: ["a1"],
        taskIndexRepo,
        onTaskImported: () => {},
      });
      assert.equal(result.imported.length, 1);
      const snapshotPath = getLegacyTaskSessionSnapshotPath(first, result.imported[0]!.taskId);
      const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
      assert.equal(snapshot.meta.title, "Named a1");
      assert.deepEqual(
        snapshot.messages.map((m: { content: string }) => m.content),
        ["question", "answer"],
      );
    } finally {
      taskIndexRepo.close();
      setDataBaseDir(previousBase);
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
    }
    assert.deepEqual(await Promise.all([readFile(statePath), readFile(historyPath)]), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ChatGPT is rejected for new imports while the migration request stays strict", () => {
  assert.equal(sessionImportScanSchema.safeParse({ provider: "chatgpt" }).success, false);
  assert.equal(
    sessionImportRequestSchema.safeParse({
      provider: "codex",
      sessionIds: ["a"],
      chatgptJson: "[]",
    }).success,
    false,
  );
});

test("legacy SQLite projections do not truncate rollout history and desktop project metadata retains all roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-codex-legacy-"));
  try {
    await writeCodexImportFixture(root, root, ["legacy"]);
    const state = new DatabaseSync(join(root, "state_4.sqlite"));
    state.exec(
      "CREATE TABLE threads (id TEXT, cwd TEXT, rollout_path TEXT, updated_at INTEGER, history_mode TEXT)",
    );
    state
      .prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?)")
      .run("legacy", root, join(root, "sessions", "legacy.jsonl"), 1_759_276_900, "legacy");
    state.close();
    const history = new DatabaseSync(join(root, "thread_history_1.sqlite"));
    history.exec(
      "CREATE TABLE thread_items (thread_id TEXT, item_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, item_type TEXT, item_json TEXT)",
    );
    history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?)").run(
      "legacy",
      "partial",
      1,
      1000,
      "userMessage",
      JSON.stringify({
        type: "userMessage",
        content: [{ type: "text", text: "partial projection" }],
      }),
    );
    history.close();
    await writeFile(
      join(root, ".codex-global-state.json"),
      JSON.stringify({
        "local-projects": {
          product: { id: "product", name: "Multi root", rootPaths: [root, join(root, "second")] },
        },
        "thread-project-assignments": { legacy: { projectKind: "local", projectId: "product" } },
        "thread-project-membership-host-ids": { legacy: "local" },
      }),
    );
    const [candidate] = await scanCodexSessions({}, root);
    assert.equal(candidate!.previewTitle, "legacy");
    assert.equal(candidate!.sourceProject!.workspacePaths.length, 2);
    const imported = await readCodexImportSource(candidate!, root);
    assert.deepEqual(
      imported.messages.map((m) => m.content),
      ["question", "answer"],
    );
    assert.equal((await scanCodexSessions({ modifiedSince: Date.now() }, root)).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("legacy discovery uses renamed index activity instead of copied file mtime and requires archive opt-in", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-codex-index-"));
  try {
    await writeCodexImportFixture(root, root, ["active"]);
    await mkdir(join(root, "archived_sessions"));
    await writeFile(
      join(root, "archived_sessions", "archived.jsonl"),
      [
        { type: "session_meta", payload: { id: "archived", cwd: root, source: "cli" } },
        { type: "event_msg", payload: { type: "user_message", message: "archived question" } },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const [active] = await scanCodexSessions({}, root);
    assert.equal(active!.previewTitle, "active");
    assert.equal(active!.updatedAt, 1_759_276_900_000);
    assert.equal((await scanCodexSessions({ modifiedSince: Date.now() - 1000 }, root)).length, 0);
    assert.equal((await scanCodexSessions({ includeArchived: true }, root)).length, 2);
    await writeFile(join(root, "state_5.sqlite"), "corrupt database");
    await assert.rejects(scanCodexSessions({}, root), /not a database/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows namespaced paths remain the same workspace", () => {
  assert.equal(normalizeCodexPath("\\\\?\\C:\\repo"), "C:\\repo");
  assert.equal(normalizeCodexPath("\\\\?\\UNC\\server\\share"), "\\\\server\\share");
  assert.equal(sameImportWorkspace("\\\\?\\C:\\repo", "C:\\repo"), true);
});
