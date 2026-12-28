import assert from "node:assert/strict";
import test from "node:test";
import {
  diffMemoryInventories,
  explicitSessionEvidence,
  explicitSessionText,
  formatExplicitMemoryReceipt,
  inventoryMemoryRoot,
} from "./explicit-context.js";
import { createExplicitMaintenanceTool, MAINTENANCE_TOOL } from "./explicit-maintenance-tool.js";
import { isMemoryReviewOperation, messagesAfterLastMemoryReviewTurn } from "./extraction.js";
import { createFileSystemError } from "@lcode/contracts";
import { estimateTokens } from "../context/utils.js";
import { REVIEW_REQUEST_TOKEN_RESERVE } from "./review-common.js";
import { verifyMemoryReviewDraft } from "./review-verification.js";
import { generateMemoryReviewDraft } from "./review-generation.js";
import { validateMemoryReviewSources } from "./review-validation.js";
import {
  reviewHarness,
  reviewMessage,
  oneReviewItem,
  reviewDecisionResponse,
  REVIEW_CURRENT_SESSION,
} from "./testing/review-test-fixtures.js";

function fixture() {
  const h = reviewHarness();
  const command = reviewMessage(REVIEW_CURRENT_SESSION, "/memory command-only-text", "command");
  h.transcripts.set(REVIEW_CURRENT_SESSION, [
    reviewMessage(REVIEW_CURRENT_SESSION, "Use the shared release manifest.", "fact"),
    reviewMessage(REVIEW_CURRENT_SESSION, "Review both manifests before publishing.", "second"),
    command,
    reviewMessage(REVIEW_CURRENT_SESSION, "future-only-text", "future"),
  ]);
  h.context.sessionMemoryCommandId = command.info.id;
  return h;
}

test("explicit inventory distinguishes a missing root from an interrupted recursive scan", async () => {
  const h = fixture();
  const trace = { traceId: h.context.traceId };
  const root = h.context.memoryRoot!;
  const missing = () => {
    throw createFileSystemError({ code: "not_found", message: "Missing path" });
  };
  const fs = {
    ...h.fileSystem,
    stat: async ({ path }: { path: string }) =>
      path === root ? missing() : { path, kind: "directory" as const, symlinkChecked: true },
  };
  assert.equal((await inventoryMemoryRoot(fs, root, trace, h.controller.signal)).status, "missing");
  const interrupted = {
    ...fs,
    stat: async ({ path }: { path: string }) => ({
      path,
      kind: "directory" as const,
      symlinkChecked: true,
    }),
    listDirectory: missing,
  };
  assert.equal(
    (await inventoryMemoryRoot(interrupted, root, trace, h.controller.signal)).status,
    "unavailable",
  );
});

test("explicit turn and legacy review share the retained originals after rewind", async () => {
  const h = fixture();
  const [kept, cut, command] = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert = {
    messageID: kept!.info.id,
    targetMessageID: cut!.info.id,
    branchCutAfterMessageID: cut!.info.id,
    keptMessageIDs: [kept!.info.id],
    branchGeneration: 1,
  };
  const store = { ...h.store, messages: async () => h.transcripts.get(REVIEW_CURRENT_SESSION)! };
  const text = await explicitSessionText(store, REVIEW_CURRENT_SESSION, command!.info.id);
  assert.match(text, /shared release manifest/);
  assert.doesNotMatch(text, /both manifests|future-only-text|command-only-text/);
});

test("command review rereads only prior turns of the issuing session at the same boundary", async () => {
  const h = fixture();
  h.state.reply = (request) => oneReviewItem(request);
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  await validateMemoryReviewSources({ sources: draft.sources, context: h.context });
  assert.deepEqual(h.lists, []);
  assert.deepEqual(h.snapshots, []);
  assert.deepEqual(
    h.windows.map((w) => [w.sessionID, w.throughMessageID]),
    [
      [REVIEW_CURRENT_SESSION, "command"],
      [REVIEW_CURRENT_SESSION, "command"],
    ],
  );
  const request = JSON.stringify(h.requests[0]);
  assert.match(request, /shared release manifest/);
  assert.match(request, /both manifests/);
  assert.doesNotMatch(request, /future-only-text|command-only-text|sess_review_past/);
});

test("a command alone has no facts and never calls the model", async () => {
  const h = fixture();
  h.transcripts.set(REVIEW_CURRENT_SESSION, [h.transcripts.get(REVIEW_CURRENT_SESSION)![2]!]);
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  assert.equal(draft.items.length, 0);
  assert.equal(h.requests.length, 0);
});

test("an unreadable command window is reported as an evidence failure", async () => {
  const h = fixture();
  h.transcripts.delete(REVIEW_CURRENT_SESSION);
  await assert.rejects(generateMemoryReviewDraft({ query: "release", context: h.context }), {
    code: "source_unavailable",
  });
  assert.equal(h.requests.length, 0);
});

test("session command fits each phase's output to its encoded request and the context reserve", async () => {
  const h = fixture();
  const window = 6000;
  Object.assign(h.model.properties, { contextWindow: window });
  h.state.reply = oneReviewItem;
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  h.state.reply = () => reviewDecisionResponse(draft);
  await verifyMemoryReviewDraft({ draft, context: h.context });
  assert.equal(h.requests.length, 2);
  for (const request of h.requests) {
    const remaining =
      window - REVIEW_REQUEST_TOKEN_RESERVE - estimateTokens(JSON.stringify(request));
    assert.ok(request.options!.maxOutputTokens! > 0);
    assert.ok(Math.abs(request.options!.maxOutputTokens! - remaining) <= 1);
    assert.ok(request.options!.maxOutputTokens! <= remaining);
  }
});

test("manual review after rewind and compaction reads retained originals at every stage", async () => {
  const h = fixture();
  const [fact, discarded, command] = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  const compact = reviewMessage(REVIEW_CURRENT_SESSION, "DERIVED_SUMMARY", "compact");
  compact.parts.push({ ...compact.parts[0]!, type: "compaction", auto: true });
  const continuation = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "UNANCHORED_CONTINUATION",
    "continuation",
  );
  const reply = {
    ...continuation,
    info: { ...continuation.info, role: "assistant" },
  } as typeof continuation;
  const cut = reviewMessage(REVIEW_CURRENT_SESSION, "DISCARDED_CUT", "cut");
  h.transcripts.set(REVIEW_CURRENT_SESSION, [fact!, compact, reply, discarded!, cut, command!]);
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert = {
    messageID: reply.info.id,
    targetMessageID: discarded!.info.id,
    keptMessageIDs: [fact!.info.id, compact.info.id, reply.info.id],
    branchCutAfterMessageID: cut.info.id,
    branchGeneration: 1,
  };
  h.state.reply = oneReviewItem;
  const draft = await generateMemoryReviewDraft({ query: "release", context: h.context });
  assert.equal(draft.items.length, 1);
  h.state.reply = () => reviewDecisionResponse(draft);
  await verifyMemoryReviewDraft({ draft, context: h.context });
  await validateMemoryReviewSources({ sources: draft.sources, context: h.context });
  for (const request of h.requests) {
    assert.match(JSON.stringify(request), /shared release manifest/);
    assert.doesNotMatch(
      JSON.stringify(request),
      /Review both manifests|DISCARDED_CUT|DERIVED_SUMMARY|UNANCHORED_CONTINUATION|command-only-text/,
    );
  }
  h.sessions.get(REVIEW_CURRENT_SESSION)!.revert!.branchGeneration = 2;
  await assert.rejects(
    validateMemoryReviewSources({ sources: draft.sources, context: h.context }),
    { code: "stale_source" },
  );
});

test("memory inventory diff, readable receipt, session budget, and extraction isolation work end-to-end", async () => {
  const active = {
    status: "present" as const,
    entries: [
      { fileName: "MEMORY.md", kind: "file", sizeBytes: 120, revision: "rev-index" },
      { fileName: "release.md", kind: "file", sizeBytes: 300, revision: "rev-release" },
      { fileName: "release", kind: "file", sizeBytes: 0, revision: "rev-empty" },
    ],
  };
  const alternate = {
    status: "present" as const,
    entries: [
      { fileName: "release.md", kind: "file", sizeBytes: 280, revision: "rev-old-release" },
      { fileName: "legacy-only.md", kind: "file", sizeBytes: 90, revision: "rev-legacy" },
    ],
  };
  const diff = diffMemoryInventories(active, alternate);
  assert.deepEqual(diff, {
    onlyInAlternate: [{ fileName: "legacy-only.md", sizeBytes: 90 }],
    inBoth: [{ fileName: "release.md", activeSizeBytes: 300, alternateSizeBytes: 280 }],
    onlyInActive: [
      { fileName: "MEMORY.md", sizeBytes: 120 },
      { fileName: "release", sizeBytes: 0 },
    ],
  });
  const receipt = formatExplicitMemoryReceipt({
    en: false,
    heading: "项目记忆盘点",
    facts: {
      memoryEnabled: true,
      memoryUse: true,
      storageLocation: "workspace",
      activeMemoryRoot: "/repo/.lcode/memory",
      alternateMemoryRoot: "/home/.lcode/cli/memories/repo",
      workspacePath: "/repo",
      workingDirectory: "/repo",
      projectContext: null,
    },
    active,
    alternate,
    alternateDiff: diff,
  });
  assert.match(receipt, /项目记忆盘点/);
  assert.match(receipt, /仅比对文件名和大小，不读取正文/);
  assert.match(receipt, /legacy-only\.md/);
  assert.match(receipt, /仅旧位置有 1 项/);
  assert.doesNotMatch(receipt, /rev-index|rev-release|"activeInventory"/);

  const h = fixture();
  const [first, second, command] = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  const store = { ...h.store, messages: async () => [first!, second!, command!] };
  const bounded = await explicitSessionEvidence(store, REVIEW_CURRENT_SESSION, command!.info.id, {
    maxChars: 60,
  });
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.omittedMessageCount, 1);
  assert.ok(bounded.sourceMessageIds.has(first!.info.id));
  assert.ok(!bounded.sourceMessageIds.has(command!.info.id));
  assert.match(bounded.text, /Review both manifests/);
  assert.doesNotMatch(bounded.text, /Use the shared release manifest/);

  const joint = reviewMessage(REVIEW_CURRENT_SESSION, "/learn --memory CI", "joint");
  const suggestion = { ...second!, info: { ...second!.info, role: "assistant" as const } };
  const jointHistory = [first!, joint, suggestion, command!];
  const previous = await explicitSessionEvidence(
    { ...h.store, messages: async () => jointHistory },
    REVIEW_CURRENT_SESSION,
    command!.info.id,
  );
  assert.doesNotMatch(previous.text, /--memory|Review both manifests/);
  assert.match(previous.lastUserQuery!, /Use the shared release manifest/);
  assert.deepEqual(messagesAfterLastMemoryReviewTurn([first!, joint]), []);

  assert.equal(isMemoryReviewOperation(MAINTENANCE_TOOL, { action: "read" }), true);
  const nextUser = reviewMessage(REVIEW_CURRENT_SESSION, "Continue normal work", "next-user");
  const maintenanceAssistant = {
    ...reviewMessage(REVIEW_CURRENT_SESSION, "Updated memory", "maint-assistant"),
    info: {
      ...reviewMessage(REVIEW_CURRENT_SESSION, "Updated memory", "maint-assistant").info,
      role: "assistant" as const,
    },
    parts: [
      {
        id: "part-maint",
        sessionID: REVIEW_CURRENT_SESSION,
        messageID: "maint-assistant",
        type: "tool" as const,
        callID: "call-maint",
        tool: MAINTENANCE_TOOL,
        state: { status: "completed" as const, input: { action: "write" }, output: "{}" },
      },
    ],
  };
  const afterMaintenance = messagesAfterLastMemoryReviewTurn([
    first!,
    command!,
    maintenanceAssistant as never,
    nextUser,
  ]);
  assert.deepEqual(
    afterMaintenance.map((m) => m.info.id),
    [nextUser.info.id],
  );
});

test("MemoryMaintenance allows concurrent read/session, session-level allowlist, and keeps verified write hash", async () => {
  const hashes = new Map<string, string>();
  const tool = createExplicitMaintenanceTool({
    root: "/tmp/memory-root",
    inventory: {
      status: "present",
      entries: [
        { fileName: "old.md", kind: "file", sizeBytes: 12, revision: "r-old" },
        { fileName: "target.md", kind: "file", sizeBytes: 10, revision: "r-target" },
      ],
    },
    session: "user: hello",
    turnId: "turn-1",
    readPage: async ({ fileName }) => {
      const content = fileName === "old.md" ? "old content" : (hashes.get(fileName) ?? "initial");
      const hash =
        hashes.get(`hash:${fileName}`) ??
        `sha256:${fileName === "old.md" ? "a".repeat(64) : "b".repeat(64)}`;
      return { content, hash, offset: 0, bytesRead: content.length, sizeBytes: content.length };
    },
    maintain: async (input) => {
      if (input.action === "write") {
        const { createHash } = await import("node:crypto");
        hashes.set(input.fileName, input.content);
        hashes.set(
          `hash:${input.fileName}`,
          `sha256:${createHash("sha256").update(input.content).digest("hex")}`,
        );
      }
    },
  });
  const ctx = {
    turnId: "turn-1",
    abortSignal: new AbortController().signal,
    traceContext: { traceId: "trace-1" },
  } as never;
  assert.equal(
    tool.resolvePermissionCapability!({ action: "read", fileName: "old.md" }, ctx)?.concurrentSafe,
    true,
  );
  assert.equal(tool.resolvePermissionCapability!({ action: "session" }, ctx)?.concurrentSafe, true);
  assert.deepEqual(tool.permission.alwaysAllowPatternSources, ["toolName"]);
  await tool.handler({ action: "read", fileName: "old.md" }, ctx);
  await tool.handler({ action: "read", fileName: "target.md" }, ctx);
  await tool.handler(
    { action: "write", fileName: "target.md", content: "initial\n\nold content" },
    ctx,
  );
  await tool.handler(
    { action: "write", fileName: "MEMORY.md", content: "[target](target.md)" },
    ctx,
  );
  // write 内部已校验哈希并更新 reads，无需对 target.md 再多跑一轮冗余 read 即可直接 retire_merged。
  const retired = await tool.handler(
    { action: "retire_merged", fileName: "old.md", target: "target.md" },
    ctx,
  );
  assert.equal((retired as { status: string }).status, "verified_removed");
});
