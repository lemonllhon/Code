import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { EditErrorCode } from "@lcode/contracts";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "../executor/impl.js";
import { createToolRegistry } from "../registry.js";
import {
  createReadFileStateKey,
  invalidateReadFileState,
  hasReadStateChanged,
  prepareReadFileStateForCompactedContext,
} from "../read-file-state.js";
import type { ReadFileStateMap } from "../types.js";
import { recoveryFile } from "./edit-read-recovery.test-support.js";
import { editToolEntry } from "./edit.js";
import { writeToolEntry } from "./write.js";
import { readToolEntry } from "./read.js";

function fixture(initial?: string, denyEdits = false) {
  const f = recoveryFile(initial);
  const readFileState: ReadFileStateMap = new Map();
  const memberReads: ReadFileStateMap = new Map();
  const logs: unknown[] = [];
  const registry = createToolRegistry();
  registry.register(readToolEntry);
  registry.register(
    denyEdits
      ? {
          ...editToolEntry,
          permission: { ...editToolEntry.permission!, alwaysAsk: true },
        }
      : editToolEntry,
  );
  const executor = createToolExecutor({
    registry,
    permissionService: new PermissionService(),
    sessionId: "fixture" as never,
    getWorkingDirectory: () => f.root,
    getWorkspaceRoot: () => f.root,
    getMode: () => "yolo",
    readFileState,
    resolveProjectToolScope: (_name, input) =>
      input.projectMemberId === "other"
        ? {
            readFileState: memberReads,
            workspaceIdentity: "other-member-identity",
          }
        : undefined,
    fileSystemPort: f.port,
    emitEvent: async () => {},
    logger: {
      debug() {},
      warn() {},
      info: (...args: unknown[]) => logs.push(args),
      error: (...args: unknown[]) => logs.push(args),
    } as never,
  });
  let ordinal = 0;
  const read = (extra: Record<string, unknown> = {}) =>
    executor.execute({
      id: `read-${ordinal++}`,
      name: "Read",
      input: { file_path: f.file, ...extra },
    });
  const edit = (extra: Record<string, unknown> = {}) =>
    executor.execute({
      id: `edit-${ordinal++}`,
      name: "Edit",
      input: { file_path: f.file, old_string: "alpha", new_string: "ALPHA", ...extra },
    });
  return { ...f, readFileState, memberReads, logs, read, edit, executor };
}

test("a routed member with the same file path cannot invalidate the primary member's observations", async () => {
  const f = fixture();
  assert.equal((await f.read()).success, true);
  assert.equal((await f.read({ projectMemberId: "other" })).success, true);
  const failure = await f.edit({ projectMemberId: "other", old_string: "missing" });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.equal(failure.readFileStateInvalidation?.workspaceKey, "other-member-identity");
  assert.equal(f.memberReads.size, 1);
  assert.equal([...f.memberReads.values()][0]?.needsContentReplay, true);
  assert.equal(f.readFileState.size, 1);
  assert.equal([...f.readFileState.values()][0]?.needsContentReplay, undefined);
  assert.equal((await f.edit()).success, true);
});

test("permission denial leaves read evidence and cache intact", async () => {
  const f = fixture(undefined, true);
  await f.read();
  const failure = await f.edit();
  assert.equal(failure.success, false);
  assert.equal(failure.readFileStateInvalidation, undefined);
  assert.equal(f.readFileState.size, 1);
  assert.equal((await f.read()).output && f.reads(), 1);
  assert.equal(f.writes.length, 0);
});

test("unread Edit gives actionable paired failure without granting read access or writing", async () => {
  const f = fixture();
  const result = await f.edit();
  assert.equal(result.error?.code, String(EditErrorCode.FILE_NOT_READ));
  assert.match(String(result.modelContent), /missing_read/);
  assert.match(String(result.modelContent), /Search results.*shell output/s);
  assert.match(String(result.modelContent), /Read.*same file_path.*offset 1.*limit 200/s);
  assert.equal(result.readFileStateInvalidation?.reason, "missing_read");
  assert.equal(f.readFileState.size, 0);
  assert.equal(f.writes.length, 0);
  await f.read();
  assert.equal((await f.edit()).success, true);
  assert.equal(f.writes.length, 1);
  // 成功提交继续作为读取证据，不强制额外 Read。
  assert.equal((await f.edit({ old_string: "ALPHA", new_string: "Alpha" })).success, true);
  assert.equal(f.reads(), 1);
});

test("mismatch marks same-file ranges for replay, allows direct same-version retry, and makes identical Read return text", async () => {
  const f = fixture();
  await f.read();
  await f.read({ offset: 2, limit: 1 });
  const other = join(f.root, "other.ts");
  const observation = [...f.readFileState.values()][0]!;
  f.readFileState.set(createReadFileStateKey(other, 1, undefined), { ...observation, path: other });
  const result = await f.edit({ old_string: "private-obsolete-patch" });
  assert.equal(result.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  // UI/log 通道保持简短事实，不包含模型恢复指令。
  assert.equal(result.error?.message, "String to replace not found in file.");
  assert.match(String(result.modelContent), /Search.*Next call Read/s);
  assert.doesNotMatch(String(result.modelContent), /explicit offset/);
  assert.equal(result.readFileStateInvalidation?.invalidatedEntries, 2);
  // 同文件观察保留版本授权但置位 needsContentReplay；其他文件不受影响。
  for (const entry of f.readFileState.values()) {
    assert.equal(entry.needsContentReplay, entry.path === f.file ? true : undefined);
  }
  assert.equal(f.writes.length, 0);
  const fresh = await f.read();
  assert.equal((fresh.output as { type: string }).type, "text");
  assert.match(String(fresh.modelContent), /alpha/);
  assert.equal((await f.edit()).success, true);
  assert.equal(f.writes.length, 1);
  assert.doesNotMatch(JSON.stringify(f.logs), /private-obsolete-patch/);
  const diagnostic = f.logs.find((entry) =>
    JSON.stringify(entry).includes('"readRecoveryReason":"old_string_not_found"'),
  );
  assert.ok(diagnostic);
  assert.doesNotMatch(JSON.stringify(diagnostic), /source\.ts/);
});

test("mismatch recovery provides bounded inline snippet in modelContent while keeping error.message and logs clean", async () => {
  const prefix = Array.from({ length: 240 }, (_, index) => `// fixture line ${index + 1}`);
  const anchor = "const stableFixtureAnchor = true;";
  const original = [...prefix, anchor, "const fixtureValue = 2;", ""].join("\n");
  const f = fixture(original);
  await f.read();
  const failure = await f.edit({
    old_string: `${anchor}\nconst fixtureValue = 1;`,
    new_string: `${anchor}\nconst fixtureValue = 3;`,
  });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  // UI/日志错误消息简洁且不回显源码
  assert.equal(failure.error?.message, "String to replace not found in file.");
  assert.doesNotMatch(JSON.stringify(f.logs), /stableFixtureAnchor|fixtureValue/);
  // Model 恢复通道提供精确定位与 L±8 真实局部窗口，支持 1 轮直接重试
  assert.match(String(failure.modelContent), /line 241.*offset 221 and limit 200/s);
  assert.match(String(failure.modelContent), /241\tconst stableFixtureAnchor = true;/);
  assert.match(String(failure.modelContent), /242\tconst fixtureValue = 2;/);
  assert.equal(f.text(), original);
  assert.equal(f.writes.length, 0);

  // 同版本文件已读授权保持有效，无需多余 Read 即可一次修正成功
  assert.equal(
    (await f.edit({ old_string: "const fixtureValue = 2;", new_string: "const fixtureValue = 3;" }))
      .success,
    true,
  );
  assert.equal(f.writes.length, 1);
});

test("repeated exact lines do not become a verified recovery location", async () => {
  const anchor = "const repeatedFixtureAnchor = true;";
  const f = fixture(`${anchor}\nrow 1\n${anchor}\nrow 2\n`);
  await f.read();
  const failure = await f.edit({ old_string: `${anchor}\nmissing fixture row` });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.match(String(failure.modelContent), /Search.*Next call Read/s);
  assert.doesNotMatch(String(failure.modelContent), /explicit offset/);
  assert.equal(f.writes.length, 0);
});

test("distant anchors point to different ranges and require search before Read", async () => {
  const first = "const firstFixtureAnchor = true;";
  const last = "const lastFixtureAnchor = true;";
  const middle = Array.from({ length: 240 }, (_, index) => `// fixture line ${index + 1}`);
  const f = fixture([first, ...middle, last, ""].join("\n"));
  await f.read();
  const failure = await f.edit({ old_string: `${first}\n${last}` });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.match(String(failure.modelContent), /Search.*Next call Read/s);
  assert.doesNotMatch(String(failure.modelContent), /explicit offset/);
  assert.equal(f.writes.length, 0);
});

test("a failed dependent replacement must be corrected and retried with its whole atomic batch", async () => {
  const f = fixture();
  await f.read();
  const failure = await f.edit({
    additional_edits: [{ old_string: "alpha\nbeta", new_string: "ALPHA\nBETA" }],
  });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.match(String(failure.modelContent), /Edit 2 of 2.*staged.*line 1/s);
  assert.match(String(failure.modelContent), /retry the whole failed batch/s);
  assert.equal(f.writes.length, 0);
  assert.equal(f.text(), "alpha\nbeta\n");
  assert.equal((await f.read({ offset: 1, limit: 200 })).success, true);
  assert.equal(
    (await f.edit({ additional_edits: [{ old_string: "ALPHA\nbeta", new_string: "ALPHA\nBETA" }] }))
      .success,
    true,
  );
  assert.equal(f.text(), "ALPHA\nBETA\n");
  assert.equal(f.writes.length, 1);
});

test("same-stat external changes invalidate cached reads before stale recovery", async () => {
  const f = fixture();
  await f.read();
  f.externalSameStat();
  const result = await f.edit();
  assert.equal(result.error?.code, String(EditErrorCode.STALE_FILE));
  assert.equal(result.readFileStateInvalidation?.reason, "stale_read");
  const fresh = await f.read();
  assert.equal((fresh.output as { type: string }).type, "text");
  assert.match(String(fresh.modelContent), /omega/);
  assert.equal((await f.edit({ old_string: "omega" })).success, true);
  assert.equal(f.writes.length, 1);
});

test("compaction preserves the latest truncated observation instead of reviving an older full Read", async () => {
  const f = fixture();
  await f.read();
  const full = [...f.readFileState.values()][0]!;
  f.readFileState.set(createReadFileStateKey(f.file, 2, 4), {
    ...full,
    offset: 2,
    limit: 4,
    isPartialView: true,
    readAt: new Date(full.readAt.getTime() + 1),
  });

  prepareReadFileStateForCompactedContext(f.readFileState);
  assert.equal(f.readFileState.size, 1);
  const result = await f.edit();
  assert.equal(result.readFileStateInvalidation?.reason, "partial_read");
  assert.equal(f.writes.length, 0);
});

test("token partial and ambiguous matches have distinct recovery reasons and zero writes", async () => {
  for (const partial of [true, false]) {
    const f = fixture(partial ? "x".repeat(150_000) : "alpha\nalpha\n");
    await f.read();
    const result = await f.edit();
    assert.equal(
      result.readFileStateInvalidation?.reason,
      partial ? "partial_read" : "ambiguous_old_string",
    );
    assert.equal(f.writes.length, 0);
    if (partial) {
      assert.equal(f.readFileState.size, 0);
    } else {
      assert.equal(f.readFileState.size, 1);
      assert.equal([...f.readFileState.values()][0]?.needsContentReplay, true);
      assert.match(String(result.error?.message), /lines 1, 2/);
    }
  }
});

test("single-line close match locates punctuation and version mismatches and provides inline snippet", async () => {
  const doc = [
    "# Release Spec",
    "### v5.1.6 纯版本发行（2026-11-29）",
    "- 请求失败重试，仍失败标记 `?`。",
    "| `--resume` | 以命中 CSV 的邮箱为键，跳过已成功账号 |",
    "",
  ].join("\n");
  const f = fixture(doc);
  await f.read();

  // 1. 末尾中文分号 vs 句号
  const punctFail = await f.edit({
    old_string: "- 请求失败重试，仍失败标记 `?`；",
    new_string: "- 请求失败按相似度 0 处理。",
  });
  assert.equal(punctFail.error?.message, "String to replace not found in file.");
  assert.match(String(punctFail.modelContent), /close single-line match exists at line 3/);
  assert.match(String(punctFail.modelContent), /3\t- 请求失败重试，仍失败标记 `\?`。/);

  // 2. 版本号偏差（v5.3.2 vs v5.1.6）
  const versionFail = await f.edit({
    old_string: "### v5.3.2 纯版本发行（2026-11-30）",
    new_string: "### v5.4.0 纯版本发行（2026-11-30）",
  });
  assert.match(String(versionFail.modelContent), /close single-line match exists at line 2/);
  assert.match(String(versionFail.modelContent), /2\t### v5\.1\.6 纯版本发行（2026-11-29）/);

  // 3. 反引号标识符定位（`--resume`）
  const tokenFail = await f.edit({
    old_string: "| `--resume` | 以邮箱为键跳过已跑过的 |",
    new_string: "| `--resume` | 跳过已成功账号 |",
  });
  assert.match(String(tokenFail.modelContent), /close single-line match exists at line 4/);
  assert.match(String(tokenFail.modelContent), /4\t\| `--resume` \|/);

  // 直接用快照中的真实文本重试，无需额外 Read 即可一次成功
  assert.equal(
    (
      await f.edit({
        old_string: "- 请求失败重试，仍失败标记 `?`。",
        new_string: "- 请求失败按相似度 0 处理。",
      })
    ).success,
    true,
  );
  assert.equal(f.writes.length, 1);
});

test("batch additional_edits dry-runs all items and reports every failure atomically", async () => {
  const f = fixture("line one\nline two\nline three\nline four\n");
  await f.read();
  const failure = await f.edit({
    old_string: "line one",
    new_string: "LINE ONE",
    additional_edits: [
      { old_string: "missing second", new_string: "TWO" },
      { old_string: "line three", new_string: "LINE THREE" },
      { old_string: "missing fourth", new_string: "FOUR" },
    ],
  });
  assert.equal(failure.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.equal(failure.error?.message, "Edit 2 of 4: String to replace not found in file.");
  assert.match(String(failure.modelContent), /Additional batch failures \(1\)/);
  assert.match(String(failure.modelContent), /Edit 4 of 4: String to replace not found in file\./);
  assert.equal(f.writes.length, 0);
  assert.equal(f.text(), "line one\nline two\nline three\nline four\n");
});

test("later batch mismatch publishes no staged prefix and cancellation leaves read evidence intact", async () => {
  const f = fixture();
  await f.read();
  const result = await f.edit({ additional_edits: [{ old_string: "missing", new_string: "new" }] });
  assert.equal(result.error?.code, String(EditErrorCode.OLD_STRING_NOT_FOUND));
  assert.match(String(result.modelContent), /entire.*batch.*unchanged/s);
  assert.equal(f.text(), "alpha\nbeta\n");
  assert.equal(f.writes.length, 0);
  await f.read();
  const cancelled = await f.executor.execute(
    {
      id: "cancelled",
      name: "Edit",
      input: { file_path: f.file, old_string: "alpha", new_string: "ALPHA" },
    },
    { signal: AbortSignal.abort() },
  );
  assert.equal(cancelled.success, false);
  assert.equal(cancelled.readFileStateInvalidation, undefined);
  assert.equal(f.readFileState.size, 1);
});

test("path invalidation uses existing Windows aliases and keeps POSIX case distinctions", () => {
  for (const [platform, original, alias] of [
    ["win32", "C:\\work\\file.ts", "/c/work/file.ts"],
    ["linux", "/work/file.ts", "/work/./file.ts"],
  ] as const) {
    const map: ReadFileStateMap = new Map([
      ["one", { path: original, content: "", isPartialView: false, readAt: new Date() }],
      [
        "two",
        { path: original.toUpperCase(), content: "", isPartialView: false, readAt: new Date() },
      ],
    ]);
    assert.equal(invalidateReadFileState(map, alias, platform), 1);
    assert.equal(map.size, 1);
  }
});

test("a range Edit receipt does not substitute for the first full Read", async () => {
  const f = fixture("alpha\nundisplayed rule");
  await f.read({ limit: 1 });
  assert.equal((await f.edit()).success, true);
  assert.match(String((await f.read()).modelContent), /undisplayed rule/u);
  assert.match(String((await f.read()).modelContent), /unchanged/u);
});

test("size-only range evidence cannot authorize a whole-file replacement", () => {
  const range = {
    path: "f",
    content: "alpha",
    offset: 1,
    limit: 1,
    readAt: new Date(),
    isPartialView: false,
    sizeBytes: 11,
  };
  const current = { content: "omega\nbeta\n", sizeBytes: 11 } as Parameters<
    typeof hasReadStateChanged
  >[1];
  assert.equal(hasReadStateChanged(range, current), true);
});

test("a whole-file Write on a weak port requires full evidence and can recover", async () => {
  const f = recoveryFile();
  let content = "alpha\nbeta\n",
    writes = 0;
  const registry = createToolRegistry();
  registry.register(readToolEntry);
  registry.register(writeToolEntry);
  const executor = createToolExecutor({
    registry,
    permissionService: new PermissionService(),
    sessionId: "fixture" as never,
    getMode: () => "yolo",
    getWorkingDirectory: () => f.root,
    getWorkspaceRoot: () => f.root,
    readFileState: new Map(),
    emitEvent: async () => {},
    fileSystemPort: {
      ...f.port,
      stat: async () => ({ path: f.file, kind: "file", sizeBytes: content.length }),
      readTextFileRange: async (req) => ({
        path: f.file,
        content: req.limitLines ? content.split("\n")[0]! : content,
        encoding: "utf8",
        truncated: false,
        startLine: 1,
        lineCount: req.limitLines ? 1 : 3,
        totalLines: 3,
        bytesRead: content.length,
        sizeBytes: content.length,
      }),
      readTextFile: async () => ({
        path: f.file,
        content,
        encoding: "utf8",
        lineEndings: "LF",
        bytesRead: content.length,
        sizeBytes: content.length,
        truncated: false,
      }),
      writeTextFile: async (req) => {
        writes++;
        content = req.content;
        return { path: f.file, bytesWritten: content.length };
      },
    },
  });
  const run = (id: string, name: string, body: Record<string, unknown>) =>
    executor.execute({ id, name, input: { file_path: f.file, ...body } });
  assert.equal((await run("initial", "Read", { limit: 1 })).success, true);
  content = "omega\nbeta\n";
  assert.equal((await run("stale", "Write", { content: "alpha\nchanged\n" })).success, false);
  assert.equal(writes, 0);
  assert.match(String((await run("fresh", "Read", { offset: 1 })).modelContent), /omega/u);
  assert.equal((await run("confirmed", "Write", { content: "omega\nchanged\n" })).success, true);
  assert.equal(writes, 1);
});
