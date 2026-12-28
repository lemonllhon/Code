import assert from "node:assert/strict";
import test from "node:test";
import {
  createConversationContextPreviewLoader,
  parseMemoryPreviewFrontmatter,
  truncatePreviewText,
} from "./useConversationContextPreview.js";
import type {
  MemoryRecallReadoutItem,
  ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";

test("parseMemoryPreviewFrontmatter strips YAML metadata and keeps body and description", () => {
  const parsed = parseMemoryPreviewFrontmatter(
    '---\r\ntype: project\r\ndescription: "三路发布顺序与哈希核对"\r\n---\r\n\r\n# 规则\r\n- 先校验再推送\r\n',
  );
  assert.equal(parsed.description, "三路发布顺序与哈希核对");
  assert.equal(parsed.body, "# 规则\n- 先校验再推送");

  const plain = parseMemoryPreviewFrontmatter("纯文本记忆内容\n第二行");
  assert.equal(plain.description, undefined);
  assert.equal(plain.body, "纯文本记忆内容\n第二行");

  const truncated = truncatePreviewText("abcdef", 4);
  assert.deepEqual(truncated, { text: "abcd\n…", truncated: true });
});

test("createConversationContextPreviewLoader serves facts zero-IO, caches rules, and deduplicates in-flight reads", async () => {
  let readCount = 0;
  let releaseRead: (() => void) | null = null;
  let shouldFail = false;

  const loader = createConversationContextPreviewLoader({
    workspacePath: "/repo/demo",
    isRemoteWorkspace: false,
    fileService: {
      readTextFile: async ({ path }) => {
        readCount += 1;
        if (shouldFail) throw new Error("disk busy");
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
        return {
          path,
          content: "# AGENTS\n- Always update spec first.",
          offset: 0,
          bytesRead: 34,
          totalBytes: 34,
          truncated: false,
          isBinary: false,
        };
      },
    },
  });

  const factsRule: ProjectRuleReadoutItem = {
    key: "facts:pkg",
    displayPath: "packages/ui",
    compactLabel: "packages/ui",
    status: "facts",
    truncated: false,
    facts: {
      root: "/repo/demo/packages/ui",
      packageManager: "pnpm",
      scripts: ["test"],
      files: ["package.json"],
    },
  };
  const factsResult = await loader.loadRulePreview(factsRule);
  assert.equal(factsResult.kind, "facts");
  assert.equal(readCount, 0);

  const loadedRule: ProjectRuleReadoutItem = {
    key: "loaded:agents.md",
    displayPath: "AGENTS.md",
    compactLabel: "AGENTS.md",
    status: "loaded",
    truncated: false,
    rawPath: "/repo/demo/AGENTS.md",
    revision: "r1",
  };

  // 并发悬停同一规则文件时必须合并为单次读盘请求
  const firstPromise = loader.loadRulePreview(loadedRule);
  const secondPromise = loader.loadRulePreview(loadedRule);
  assert.equal(readCount, 1);
  releaseRead!();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);
  assert.deepEqual(first, second);
  assert.equal(first.kind, "text");
  if (first.kind === "text") {
    assert.match(first.content, /Always update spec first/u);
    assert.equal(first.truncated, false);
  }

  // 命中缓存不再触发额外读盘；reset 后重新读取
  await loader.loadRulePreview(loadedRule);
  assert.equal(readCount, 1);
  loader.reset();

  // 瞬态错误不得被永久缓存
  shouldFail = true;
  const failed = await loader.loadRulePreview(loadedRule);
  assert.equal(failed.kind, "error");
  assert.equal(readCount, 2);

  shouldFail = false;
  const retryPromise = loader.loadRulePreview(loadedRule);
  releaseRead!();
  const retried = await retryPromise;
  assert.equal(retried.kind, "text");
  assert.equal(readCount, 3);
});

test("memory previews isolate cached and late responses when the next turn reuses a filename", async () => {
  let reads = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loader = createConversationContextPreviewLoader({
    workspacePath: "/repo/demo",
    isRemoteWorkspace: false,
    memoryService: {
      readWorkspaceMemoryFile: async () => {
        const version = ++reads;
        if (version === 1) await pending;
        return { content: "revision " + version, updatedAt: version };
      },
    },
  });
  const read = (previewTurnId: string) =>
    loader.loadMemoryPreview({
      filename: "topic.md",
      title: "Topic",
      muted: false,
      previewTurnId,
    });
  const previous = read("one");
  const latest = read("two");
  const concurrent = read("two");
  release();
  assert.equal(reads, 2);
  await previous;
  const result = await latest;
  assert.equal(result.kind, "body");
  assert.equal(result.body, "revision 2");
  assert.deepEqual(await concurrent, result);
  assert.deepEqual(await read("two"), result);
  const next = await read("three");
  assert.equal(next.kind, "body");
  assert.equal(next.body, "revision 3");
});

test("createConversationContextPreviewLoader reads local workspace memory and never reads local disk for remote sessions", async () => {
  let memoryReadCalls = 0;
  const memoryItem: MemoryRecallReadoutItem = {
    filename: "release.md",
    title: "发版核对流程",
    description: "发布前先校验门禁与远端哈希",
    type: "project",
    muted: false,
  };

  const localLoader = createConversationContextPreviewLoader({
    workspacePath: "/repo/demo",
    workspaceIdentity: "local-owner",
    isRemoteWorkspace: false,
    memoryService: {
      readWorkspaceMemoryFile: async ({ workspacePath, workspaceIdentity, fileName }) => {
        memoryReadCalls += 1;
        assert.equal(workspacePath, "/repo/demo");
        assert.equal(workspaceIdentity, "local-owner");
        assert.equal(fileName, "release.md");
        return {
          content:
            "---\ntype: project\ndescription: 发版说明\n---\n\n1. 运行 pnpm typecheck\n2. 核对远端引用",
          updatedAt: 1000,
        };
      },
    },
  });

  const localResult = await localLoader.loadMemoryPreview(memoryItem);
  assert.equal(localResult.kind, "body");
  if (localResult.kind === "body") {
    assert.equal(localResult.body, "1. 运行 pnpm typecheck\n2. 核对远端引用");
    assert.equal(localResult.empty, false);
  }
  await localLoader.loadMemoryPreview(memoryItem);
  assert.equal(memoryReadCalls, 1);

  // 远端工作区严禁触碰本地 IMemoryService
  const remoteLoader = createConversationContextPreviewLoader({
    workspacePath: "/srv/remote-repo",
    isRemoteWorkspace: true,
    memoryService: {
      readWorkspaceMemoryFile: async () => {
        memoryReadCalls += 1;
        throw new Error("should never be called for remote workspace");
      },
    },
  });
  const remoteResult = await remoteLoader.loadMemoryPreview(memoryItem);
  assert.deepEqual(remoteResult, { kind: "fallback", reason: "remote" });
  assert.equal(memoryReadCalls, 1);
});
