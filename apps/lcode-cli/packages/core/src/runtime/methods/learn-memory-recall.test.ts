import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import type { ProjectMemoryPort } from "@lcode/contracts";
import type { VerifiedChange } from "../../memory/explicit-maintenance-tool.js";
import { createRecallHarness, hashContent } from "../../memory/recall/recall.test-support.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { verifyLearnMemoryRecall } from "./learn-memory-recall.js";

const root = resolve("fixture-active");
const body = "发布部署步骤。Private topic content.";
const topic = "发布部署";
const write: VerifiedChange = {
  action: "write",
  fileName: "deploy.md",
  hash: "sha256:" + hashContent(body),
};

function fixture(language = "zh-CN") {
  const fixture = createRecallHarness(
    new Map([
      [join(root, "deploy.md"), { content: body }],
      [join(root, "other.md"), { content: "其他发布部署方式。" }],
      [join(root, "MEMORY.md"), { content: "发布部署索引。" }],
    ]),
  );
  const controller = new AbortController();
  const state = {
    turnAbortSignal: controller.signal,
    turnTraceContext: { traceId: "fixture" },
  } as RegularTurnLoopState;
  const runtime = {
    memoryRoot: root,
    fileSystemPort: fixture.fileSystem,
    config: { memory: { enabled: true, use: true }, language },
    mutedMemoryFilenames: new Set<string>(),
    mutedMemoryRecallLoaded: true,
  } as unknown as AgentRuntimeInternal;
  const readContentPage: NonNullable<ProjectMemoryPort["readContentPage"]> = async (
    { rootDir, fileName },
    options,
  ) => {
    assert.equal(rootDir, root);
    assert.equal(options?.trace, state.turnTraceContext);
    assert.equal(options?.signal, controller.signal);
    const content = fixture.files.get(join(rootDir, fileName))!.content;
    const sizeBytes = Buffer.byteLength(content);
    return {
      content,
      offset: 0,
      sizeBytes,
      bytesRead: sizeBytes,
      hash: "sha256:" + hashContent(content),
    };
  };
  Object.assign(fixture.fileSystem, { projectMemory: { readContentPage } });
  return { ...fixture, state, runtime, controller };
}

test("a fresh recall checks only the final saved topic without injecting content or replacing the index", async () => {
  const { runtime, state, lists } = fixture();
  const report = await verifyLearnMemoryRecall(runtime, state, topic, [
    write,
    write,
    { action: "write", fileName: "MEMORY.md" },
  ]);
  assert.match(report, /主题召回复核.*1\/1.*deploy\.md/u);
  assert.doesNotMatch(report, /Private|MEMORY|other|sha256|发布部署/u);
  assert.deepEqual(lists, [root]);
  assert.equal(runtime.projectMemoryRecallIndex, undefined);
  assert.equal(state.memoryRecallItems, undefined);
  assert.equal(state.memoryEffectInjection, undefined);
});

test("muted topics and unrelated hits cannot count as verified recall", async () => {
  const { runtime, state } = fixture("en-US");
  runtime.mutedMemoryFilenames!.add(write.fileName);
  const report = await verifyLearnMemoryRecall(runtime, state, topic, [write]);
  assert.match(report, /Topic recall check.*0\/1/u);
  assert.doesNotMatch(report, /deploy|other|Private/u);
});

test("index-only updates and absent topics avoid an invented verification query", async () => {
  const { runtime, state, lists } = fixture();
  assert.equal(await verifyLearnMemoryRecall(runtime, state, topic, []), "");
  assert.equal(
    await verifyLearnMemoryRecall(runtime, state, topic, [
      { action: "write", fileName: "MEMORY.md" },
      { action: "retire_invalid", fileName: "old.md" },
    ]),
    "",
  );
  assert.match(await verifyLearnMemoryRecall(runtime, state, "   ", [write]), /未指定主题/u);
  assert.match(await verifyLearnMemoryRecall(runtime, state, "继续", [write]), /未能核验/u);
  assert.deepEqual(lists, []);
});

test("explicit topics recheck existing unmuted results without requiring a new write", async () => {
  const { runtime, state } = fixture();
  const options = { explicitTopic: true, expectedRoot: root };
  runtime.mutedMemoryFilenames!.add("other.md");
  const report = await verifyLearnMemoryRecall(runtime, state, topic, [], options);
  assert.match(report, /已有记忆命中 1.*deploy\.md/u);
  assert.doesNotMatch(report, /other|MEMORY|Private|变更主题|发布部署/u);
  const changed = await verifyLearnMemoryRecall(runtime, state, topic, [write], options);
  assert.match(changed, /变更主题命中 1\/1/u);
  assert.doesNotMatch(changed, /已有记忆/u);
});

test("an explicit review reports no hits separately from an unverified root", async () => {
  const { runtime, state, lists } = fixture("en-US");
  const options = { explicitTopic: true, expectedRoot: resolve("previous-root") };
  for (const changes of [[], [write]]) {
    const result = await verifyLearnMemoryRecall(runtime, state, topic, changes, options);
    assert.match(result, /Unable to verify/u);
    assert.doesNotMatch(result, /previous-root|fixture-active|\.md/u);
  }
  assert.deepEqual(lists, []);
  const zero = await verifyLearnMemoryRecall(
    runtime,
    state,
    "unrelated",
    [{ action: "write", fileName: "MEMORY.md" }],
    { explicitTopic: true },
  );
  assert.match(zero, /Existing memories recalled 0/u);
});

test("ranking uses the admitted workspace and reports fallback without leaking content", async () => {
  const { runtime, state, fileSystem, files } = fixture("en-US");
  const identity = "fixture-member";
  const note = "---\ntype: reference\n---\n" + body;
  files.set(join(root, write.fileName), { content: note });
  Object.assign(runtime.config.memory!, {
    rankingExperimentEnabled: true,
    workspaceIdentity: identity,
  });
  let key: string | undefined;
  Object.assign(fileSystem.projectMemory!, {
    effects: {
      rankingSignals: async ({ workspaceKey }: { workspaceKey: string }) => {
        key = workspaceKey;
        throw new Error("Private error");
      },
    },
  });
  const report = await verifyLearnMemoryRecall(runtime, state, topic, [
    { ...write, hash: "sha256:" + hashContent(note) },
  ]);
  assert.equal(key, "sha256:" + hashContent(identity));
  assert.match(report, /1\/1.*Incomplete verification/u);
  assert.doesNotMatch(report, /Private/u);
});

test("partial scans and cancellation are not reported as complete recall", async () => {
  const { runtime, state, controller, listings } = fixture();
  listings.set(root, { truncated: true });
  assert.match(await verifyLearnMemoryRecall(runtime, state, topic, [write]), /不完整/u);
  controller.abort();
  await assert.rejects(verifyLearnMemoryRecall(runtime, state, topic, [write]), {
    name: "AbortError",
  });
});

test("a changed or unknown revision never verifies against a same-name file", async () => {
  const { runtime, state } = fixture();
  for (const hash of [undefined, "stale"]) {
    const report = await verifyLearnMemoryRecall(runtime, state, topic, [{ ...write, hash }]);
    assert.match(report, /0\/1.*不完整/u);
    assert.doesNotMatch(report, /deploy\.md/u);
  }
  const report = await verifyLearnMemoryRecall(runtime, state, topic, [
    { ...write, hash: "old" },
    { action: "retire_merged", fileName: "source.md", target: write.fileName, hash: write.hash },
  ]);
  assert.match(report, /1\/1.*deploy\.md/u);
});

test("switching the active root during verification invalidates the check", async () => {
  const { runtime, state, fileSystem } = fixture();
  const list = fileSystem.listDirectory.bind(fileSystem);
  fileSystem.listDirectory = (...args) => {
    runtime.memoryRoot = resolve("new-workspace");
    return list(...args);
  };
  assert.match(await verifyLearnMemoryRecall(runtime, state, topic, [write]), /未能核验/u);
});
