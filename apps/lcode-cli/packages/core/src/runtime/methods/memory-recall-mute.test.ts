import assert from "node:assert/strict";
import test from "node:test";
import { MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE } from "@lcode/shared/lcode-protocol-v4";
import { SessionEventType, type FileSystemPort, type SessionEntryInfo } from "@lcode/contracts";
import { ProjectMemoryRecallIndex } from "../../memory/recall/index.js";
import {
  createRuntimeUserEntry,
  MessageHistoryImpl,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import {
  ensureMutedMemoryRecallLoaded,
  setMutedMemoryRecall,
  toMemoryRecallItems,
} from "./memory-recall-mute.js";
import {
  captureLiveTurnOverlays,
  hydrateTurnRequestStateWithLiveOverlays,
} from "./turn-live-overlay-cache.js";

function createInMemoryFs(files: Record<string, string>): FileSystemPort {
  const normalized = new Map<string, string>();
  for (const [key, value] of Object.entries(files)) {
    normalized.set(key.replaceAll("\\", "/"), value);
  }
  const toKey = (raw: string) => raw.replaceAll("\\", "/");
  return {
    listDirectory: async ({ path }) => {
      const dir = toKey(path).replace(/\/+$/u, "");
      const entries = [];
      for (const filePath of normalized.keys()) {
        if (!filePath.startsWith(`${dir}/`)) continue;
        const rest = filePath.slice(dir.length + 1);
        if (rest.includes("/")) continue;
        entries.push({ name: rest, path: filePath, kind: "file" as const });
      }
      return { entries, truncated: false };
    },
    stat: async ({ path }) => {
      const content = normalized.get(toKey(path));
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return { kind: "file" as const, sizeBytes: Buffer.byteLength(content, "utf8"), mtimeMs: 100 };
    },
    readTextFile: async ({ path, maxBytes }) => {
      const content = normalized.get(toKey(path));
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      const sizeBytes = Buffer.byteLength(content, "utf8");
      const sliced = maxBytes !== undefined ? content.slice(0, maxBytes) : content;
      const bytesRead = Buffer.byteLength(sliced, "utf8");
      return {
        content: sliced,
        bytesRead,
        sizeBytes,
        truncated: bytesRead < sizeBytes,
      };
    },
  } as unknown as FileSystemPort;
}

test("ProjectMemoryRecallIndex.recall excludes muted files from attachment while retaining candidateResults", async () => {
  const rootDir = "/workspace/.memory";
  const fileSystem = createInMemoryFs({
    [`${rootDir}/user_style.md`]: [
      "---",
      "description: Prefer concise Chinese responses",
      "type: user",
      "---",
      "Always write concise Chinese explanations for TypeScript code changes.",
    ].join("\n"),
    [`${rootDir}/project_arch.md`]: [
      "---",
      "description: LCode architecture boundaries",
      "type: project",
      "---",
      "Always respect TypeScript architecture boundaries and run architecture:check.",
    ].join("\n"),
  });

  const index = new ProjectMemoryRecallIndex();
  const partial = await index.recall({
    fileSystem,
    rootDir,
    query: "TypeScript Chinese architecture boundaries",
    mutedFilenames: new Set(["user_style.md"]),
  });

  assert.equal(partial.candidateResults?.length, 2);
  assert.equal(partial.results.length, 1);
  assert.equal(partial.results[0]?.filename, "project_arch.md");
  assert.ok(partial.attachment?.includes("project_arch.md"));
  assert.ok(!partial.attachment?.includes("user_style.md"));
  assert.ok(!partial.attachment?.includes("concise Chinese explanations"));

  const allMuted = await index.recall({
    fileSystem,
    rootDir,
    query: "TypeScript Chinese architecture boundaries",
    mutedFilenames: new Set(["user_style.md", "project_arch.md"]),
  });
  assert.equal(allMuted.attachment, undefined);
  assert.equal(allMuted.results.length, 0);
  assert.equal(allMuted.candidateResults?.length, 2);
});

test("toMemoryRecallItems strips filePath and raw content and derives clean titles", () => {
  const items = toMemoryRecallItems([
    {
      filename: "feedback/no-mocks.md",
      filePath: "/secret/abs/path/feedback/no-mocks.md",
      content: "TOP SECRET BODY CONTENT THAT MUST NEVER BE PROJECTED",
      description: "Use real SQLite databases in integration tests\nMore details on line 2",
      type: "feedback",
      mtimeMs: 1,
      score: 10,
    },
    {
      filename: "git_branch_convention.md",
      filePath: "/secret/abs/path/git_branch_convention.md",
      content: "body",
      mtimeMs: 1,
      score: 8,
    },
  ]);

  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    filename: "feedback/no-mocks.md",
    injected: true,
    title: "Use real SQLite databases in integration tests",
    description: "Use real SQLite databases in integration tests\nMore details on line 2",
    type: "feedback",
  });
  assert.deepEqual(items[1], {
    filename: "git_branch_convention.md",
    injected: true,
    title: "git branch convention",
  });
  const serialized = JSON.stringify(items);
  assert.equal(serialized.includes("/secret/abs/path"), false);
  assert.equal(serialized.includes("TOP SECRET BODY"), false);
});

test("setMutedMemoryRecall validates path, persists session entry, evicts memory_recall overlay, and restores cleanly", async () => {
  const { runtime, storedEvents } = createMockRuntime();
  const savedEntries: SessionEntryInfo[] = [];
  runtime.sessionPersisted = true;
  runtime.sessionStore = {
    saveSessionEntry: async (entry: SessionEntryInfo) => {
      savedEntries.push(entry);
    },
    sessionEntries: async () => [...savedEntries],
  } as unknown as AgentRuntimeInternal["sessionStore"];

  // 构造跨轮保活 overlay：包含 memory_recall 和 project_directory_rules
  const history = new MessageHistoryImpl();
  const userEntry = createRuntimeUserEntry("check memory");
  history.init([userEntry]);
  runtime.messageHistory = history;
  runtime.branchGeneration = 0;
  captureLiveTurnOverlays(runtime, {
    historyRoundCount: 1,
    turnRequestState: {
      branchGeneration: 0,
      entries: [
        userEntry,
        systemReminderAttachmentEntry("memory_recall", "OLD RECALL BODY"),
        systemReminderAttachmentEntry("project_directory_rules", "AGENTS RULES"),
      ],
      outputTokenContinuationCount: 0,
    },
  });

  await assert.rejects(
    () => setMutedMemoryRecall.call(runtime, { filename: "../secret.md", muted: true }),
    /Invalid memory recall filename/u,
  );
  await assert.rejects(
    () => setMutedMemoryRecall.call(runtime, { filename: "/etc/passwd", muted: true }),
    /Invalid memory recall filename/u,
  );

  const first = await setMutedMemoryRecall.call(runtime, {
    filename: "user_style.md",
    muted: true,
  });
  assert.equal(first.changed, true);
  assert.deepEqual(first.mutedFilenames, ["user_style.md"]);
  assert.equal(savedEntries.length, 1);
  assert.equal(savedEntries[0]?.type, MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE);
  assert.equal(
    savedEntries[0]?.id,
    `${runtime.sessionId}:${MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE}`,
  );
  assert.deepEqual(savedEntries[0]?.data, { version: 1, filenames: ["user_style.md"] });

  const muteEvents = storedEvents.filter(
    (event) => event.type === SessionEventType.MemoryRecallMuteChanged,
  );
  assert.equal(muteEvents.length, 1);
  assert.deepEqual(muteEvents[0]?.payload, { mutedFilenames: ["user_style.md"] });

  // 验证仅驱逐 memory_recall overlay，保留无关的 project_directory_rules KV-Cache 锚点
  const hydrated = hydrateTurnRequestStateWithLiveOverlays(runtime);
  const sources = hydrated.entries
    .filter((entry) => entry.kind === "attachment")
    .map((entry) => entry.metadata.source);
  assert.deepEqual(sources, ["project_directory_rules"]);

  // 幂等重复屏蔽不重复写盘也不重复发事件
  const dup = await setMutedMemoryRecall.call(runtime, {
    filename: "user_style.md",
    muted: true,
  });
  assert.equal(dup.changed, false);
  assert.equal(savedEntries.length, 1);

  // 模拟冷重启后重新加载
  runtime.mutedMemoryFilenames = undefined;
  runtime.mutedMemoryRecallLoaded = false;
  await ensureMutedMemoryRecallLoaded(runtime);
  assert.deepEqual([...(runtime.mutedMemoryFilenames ?? [])], ["user_style.md"]);

  // 恢复（取消屏蔽）
  const restored = await setMutedMemoryRecall.call(runtime, {
    filename: "user_style.md",
    muted: false,
  });
  assert.equal(restored.changed, true);
  assert.deepEqual(restored.mutedFilenames, []);
});
