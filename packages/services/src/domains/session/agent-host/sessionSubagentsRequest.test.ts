import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";
import { requestSessionSubagents } from "./sessionSubagentsRequest.js";

function invalidParamsError() {
  return Object.assign(new Error("Invalid params"), {
    name: "LCodeProtocolClientError",
    code: -32602,
  });
}

function emptyResult(extra: Record<string, unknown> = {}) {
  return {
    revision: 1,
    childSessionIds: [],
    fileScopeSessionIds: ["sess-1"],
    running: [],
    ended: { total: 0, items: [] },
    ...extra,
  };
}

test("requestSessionSubagents falls back includeFilePaths -> fileScopeOnly -> base on -32602", async () => {
  const seenPayloads: Array<Record<string, unknown>> = [];
  const client = {
    request: async (_method: string, payload: Record<string, unknown>) => {
      seenPayloads.push(payload);
      if ("includeFilePaths" in payload) throw invalidParamsError();
      if ("fileScopeOnly" in payload) throw invalidParamsError();
      return emptyResult();
    },
  } as unknown as LCodeProtocolClient;

  const result = await requestSessionSubagents(client, {
    workspacePath: "/repo",
    sessionId: "sess-1",
    includeFileScope: true,
    fileScopeOnly: true,
    includeFilePaths: true,
  });

  assert.deepEqual(result.fileScopeSessionIds, ["sess-1"]);
  assert.equal(seenPayloads.length, 3);
  assert.equal(seenPayloads[0]?.includeFilePaths, true);
  assert.equal(seenPayloads[0]?.fileScopeOnly, true);
  assert.equal("includeFilePaths" in (seenPayloads[1] ?? {}), false);
  assert.equal(seenPayloads[1]?.fileScopeOnly, true);
  assert.equal("fileScopeOnly" in (seenPayloads[2] ?? {}), false);
});

test("requestSessionSubagents stops at fileScopeOnly when CLI rejects only includeFilePaths", async () => {
  const seenPayloads: Array<Record<string, unknown>> = [];
  const client = {
    request: async (_method: string, payload: Record<string, unknown>) => {
      seenPayloads.push(payload);
      if ("includeFilePaths" in payload) throw invalidParamsError();
      return emptyResult();
    },
  } as unknown as LCodeProtocolClient;

  await requestSessionSubagents(client, {
    workspacePath: "/repo",
    sessionId: "sess-1",
    includeFileScope: true,
    fileScopeOnly: true,
    includeFilePaths: true,
  });

  assert.equal(seenPayloads.length, 2);
  assert.equal(seenPayloads[0]?.includeFilePaths, true);
  assert.equal(seenPayloads[1]?.fileScopeOnly, true);
});

test("requestSessionSubagents rethrows non--32602 errors without degrading", async () => {
  let calls = 0;
  const client = {
    request: async () => {
      calls += 1;
      throw Object.assign(new Error("Internal error"), {
        name: "LCodeProtocolClientError",
        code: -32603,
      });
    },
  } as unknown as LCodeProtocolClient;

  await assert.rejects(
    requestSessionSubagents(client, {
      workspacePath: "/repo",
      sessionId: "sess-1",
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
    /Internal error/,
  );
  assert.equal(calls, 1);
});
