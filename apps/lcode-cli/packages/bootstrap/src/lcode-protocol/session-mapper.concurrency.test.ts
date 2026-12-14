import assert from "node:assert/strict";
import test from "node:test";
import { createMessageId, createSessionId, type MessageWithParts } from "@lcode/contracts";
import {
  buildSessionSnapshot,
  type BuildSessionSnapshotPhaseDurationsMs,
} from "./session-mapper.js";
import type { LCodeApp } from "../app/types.js";

test("buildSessionSnapshot runs getProjection, mapMessages, and slashCommands concurrently and reports sub-phase timings", async () => {
  const sessionId = createSessionId();
  const messageId = createMessageId();
  let getProjectionEndedAt = 0;
  let artifactReadStartedAt = 0;

  const app = {
    sessionId,
    traceId: "trace-test",
    workspaceRoot: process.cwd(),
    runtime: {
      async getProjection() {
        await new Promise((resolve) => setTimeout(resolve, 60));
        getProjectionEndedAt = Date.now();
        return {
          id: sessionId,
          status: "idle",
          mode: "code",
          activeToolCalls: [],
          backgroundTasks: [],
          pendingPermissions: [],
          contextUsed: 0,
          contextWindow: 128_000,
          createdAt: new Date(1_000),
          totalTokenCount: 0,
          turnCount: 0,
          updatedAt: new Date(1_000),
        };
      },
      getActiveTurnInfo: () => undefined,
      getSessionModelSelection: () => ({ providerId: "test", modelId: "test-model" }),
    },
    readToolResultArtifact: async () => {
      artifactReadStartedAt = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        bytes: Buffer.from("fake-png"),
        contentType: "image/png",
      };
    },
    getMode: () => "code",
    getModel: () => "test/test-model",
    listModels: () => [],
    listThoughtLevels: () => [],
    getThoughtLevel: () => undefined,
    getDefaultThoughtLevel: () => undefined,
  } as unknown as LCodeApp;

  const messages: MessageWithParts[] = [
    {
      info: {
        id: messageId,
        role: "user",
        sessionID: sessionId,
        time: { created: 1_000 },
      },
      parts: [
        {
          id: "part-img-1",
          messageID: messageId,
          sessionID: sessionId,
          type: "file",
          mime: "image/png",
          url: "lcode-artifact://img-1",
        },
      ],
    } as unknown as MessageWithParts,
  ];

  let capturedDurations: BuildSessionSnapshotPhaseDurationsMs | undefined;
  const snapshot = await buildSessionSnapshot({
    app,
    eventSeq: 1,
    messages,
    onPhaseDurations: (durations) => {
      capturedDurations = durations;
    },
    slashCommandOptions: {
      skipUserConfig: true,
    },
    stateRevision: 1,
    workspace: {
      workspaceKey: process.cwd(),
      workspacePath: process.cwd(),
    },
  });

  assert.ok(snapshot.protocol.name);
  assert.ok(capturedDurations, "expected onPhaseDurations callback to fire");
  assert.ok(capturedDurations.getProjection >= 45);
  assert.ok(capturedDurations.mapMessages >= 45);
  assert.ok(typeof capturedDurations.slashCommands === "number");
  assert.ok(typeof capturedDurations.mapSettings === "number");
  // Concurrency proof: mapMessages started hydrating artifacts before getProjection finished
  assert.ok(
    artifactReadStartedAt > 0 && artifactReadStartedAt < getProjectionEndedAt,
    `expected concurrent overlap (artifactStart=${artifactReadStartedAt}, getProjectionEnd=${getProjectionEndedAt})`,
  );
});
