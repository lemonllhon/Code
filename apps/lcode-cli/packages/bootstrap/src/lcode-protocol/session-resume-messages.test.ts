import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import {
  CompactTimelineStatus,
  CompactTrigger,
  createMessageId,
  createPartId,
  createProjectId,
  createSessionId,
  createTraceId,
  selectActiveSessionTranscript,
  type AssistantMessageInfo,
  type MessageId,
  type ModelId,
  type ModelProviderId,
  type SessionStorePort,
  type UserMessageInfo,
  type WorkspaceId,
} from "@lcode/contracts";
import { loadPersistedMessagesForResume } from "./session-resume-messages.js";

test("loadPersistedMessagesForResume loads only post-compaction tail, preservedSegment, and running compact timelines", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lcode-narrow-resume-"));
  const store = createSqliteSessionStore({ dbPath: join(dir, "sessions.db") });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sessionId = createSessionId();
  await store.createSession({
    id: sessionId,
    projectID: createProjectId(),
    slug: "narrow-resume",
    directory: dir,
    workspaceID: "ws-narrow" as WorkspaceId,
    title: "Narrow Resume Test",
    version: "1",
  });

  const ids: MessageId[] = [];
  const totalCount = 180;
  for (let index = 0; index < totalCount; index += 1) {
    const id = createMessageId();
    ids.push(id);
    const isUser = index % 2 === 0;
    const info: UserMessageInfo | AssistantMessageInfo = isUser
      ? {
          id,
          sessionID: sessionId,
          role: "user",
          agent: "build",
          time: { created: 1_000 + index },
          ...(index === 0
            ? {
                contextSnapshot: {
                  envInfo: {
                    cwd: dir,
                    platform: "win32",
                    shell: "powershell",
                    osVersion: "10.0",
                    nodeVersion: "v24.0.0",
                  },
                },
              }
            : {}),
        }
      : {
          id,
          sessionID: sessionId,
          role: "assistant",
          agent: "build",
          parentID: ids[index - 1]!,
          mode: index === totalCount - 1 ? "yolo" : "build",
          modelId: "fixture-model" as ModelId,
          providerId: "fixture-provider" as ModelProviderId,
          path: { cwd: dir, root: dir },
          cost: 0,
          tokens: {
            total: 100,
            input: 80,
            output: 20,
            reasoning: 0,
            cache: { read: 40, write: 10 },
          },
          time: { created: 1_000 + index, completed: 1_000 + index },
        };
    await store.saveMessage(info);
    await store.savePart({
      id: createPartId(),
      messageID: id,
      sessionID: sessionId,
      type: "text",
      text: `message-body-${index}`,
    });
  }

  // 在旧区间放一条未收敛的 started compact timeline（验证窄窗口也会纳入完整加载集合）。
  await store.savePart({
    id: createPartId(),
    messageID: ids[20]!,
    sessionID: sessionId,
    type: "compaction",
    auto: true,
    operationId: "op-interrupted-1",
    timelineStatus: CompactTimelineStatus.Started,
    trigger: CompactTrigger.Auto,
    time: { start: 1_020 },
  });

  // 在第 170 条消息写入已提交的 compact boundary，并引用 [150..153] 作为 preservedSegment。
  const boundaryIdx = 170;
  const preservedHead = ids[150]!;
  const preservedTail = ids[153]!;
  await store.savePart({
    id: createPartId(),
    messageID: ids[boundaryIdx]!,
    sessionID: sessionId,
    type: "compaction",
    auto: true,
    operationId: "op-complete-1",
    compactBoundary: {
      boundaryId: "boundary-1",
      trigger: CompactTrigger.Auto,
      preCompactTokenCount: 100_000,
      summarizedMessageCount: 170,
      summaryMessageIds: [ids[boundaryIdx]!],
      preservedSegment: {
        headMessageId: preservedHead,
        anchorMessageId: ids[boundaryIdx]!,
        tailMessageId: preservedTail,
      },
      traceId: createTraceId(),
    },
  });

  // 配置一个历史 conversation revert（branchCutAfterMessageID 在压缩点之前），确保活跃分支裁剪与全量一致。
  const revert = {
    messageID: ids[10]!,
    targetMessageID: ids[12]!,
    branchCutAfterMessageID: ids[14]!,
    keptMessageIDs: ids.slice(0, 10),
    branchGeneration: 1,
  };
  await store.setRevert({ sessionID: sessionId, revert });
  const updatedSession = (await store.getSession(sessionId))!;

  let fullMessagesCalls = 0;
  const instrumentedStore: SessionStorePort = new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === "messages") {
        return async (input: { sessionID: typeof sessionId }) => {
          fullMessagesCalls += 1;
          return target.messages(input);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const narrow = await loadPersistedMessagesForResume(instrumentedStore, updatedSession);
  assert.equal(fullMessagesCalls, 0, "compacted long session must not call full store.messages()");
  assert.equal(narrow.isFullTranscript, false);
  assert.equal(narrow.messages.length, totalCount);
  // 实际仅解码 10 条尾段 [170..179] + 4 条 preservedSegment [150..153] + 1 条 running compact [20] = 15 条。
  assert.equal(narrow.narrowLoadedCount, 15);

  const full = await store.messages({ sessionID: sessionId });
  const revertOptions = {
    branchCutAfterMessageId: revert.branchCutAfterMessageID,
    rewindKeptMessageIds: revert.keptMessageIDs,
    rewindTargetMessageId: revert.targetMessageID,
  };
  assert.deepEqual(
    selectActiveSessionTranscript(narrow.messages, {
      ...revertOptions,
      includeCompactPreservedSegment: true,
    }),
    selectActiveSessionTranscript(full, {
      ...revertOptions,
      includeCompactPreservedSegment: true,
    }),
  );
  assert.deepEqual(
    selectActiveSessionTranscript(narrow.messages, {
      ...revertOptions,
      includeCompactPreservedSegment: false,
    }),
    selectActiveSessionTranscript(full, {
      ...revertOptions,
      includeCompactPreservedSegment: false,
    }),
  );
  // 验证 message #0 的 envInfo 与尾条 assistant 的 mode 完整保留。
  const firstInfo = narrow.messages[0]?.info;
  assert.equal(
    firstInfo?.role === "user" ? firstInfo.contextSnapshot?.envInfo?.cwd : undefined,
    dir,
  );
  const lastInfo = narrow.messages.at(-1)?.info;
  assert.equal(lastInfo?.role === "assistant" ? lastInfo.mode : undefined, "yolo");
  // 旧消息 #20 的 running compact part 保留完整。
  assert.equal(
    narrow.messages[20]?.parts.some(
      (part) => part.type === "compaction" && part.timelineStatus === CompactTimelineStatus.Started,
    ),
    true,
  );
});

test("loadPersistedMessagesForResume falls back to full store.messages for uncompacted or short sessions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lcode-narrow-resume-fallback-"));
  const store = createSqliteSessionStore({ dbPath: join(dir, "sessions.db") });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sessionId = createSessionId();
  const session = await store.createSession({
    id: sessionId,
    projectID: createProjectId(),
    slug: "short-session",
    directory: dir,
    workspaceID: "ws-short" as WorkspaceId,
    title: "Short Session",
    version: "1",
  });
  await store.saveMessage({
    id: createMessageId(),
    sessionID: sessionId,
    role: "user",
    agent: "build",
    time: { created: 1_000 },
  });

  const result = await loadPersistedMessagesForResume(store, session);
  assert.equal(result.isFullTranscript, true);
  assert.equal(result.messages.length, 1);
});
