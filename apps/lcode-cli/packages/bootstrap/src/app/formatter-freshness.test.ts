import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { NodeFileSystemAdapter } from "@lcode/adapters/fs";
import { builtInTools } from "@lcode/core";
import { EditErrorCode, type SessionId, type TraceId } from "@lcode/contracts";

const execute = promisify(execFile);
const formatter = fileURLToPath(
  new URL("../../../../../../node_modules/oxfmt/bin/oxfmt", import.meta.url),
);
const read = builtInTools.find((t) => t.metadata.name === "Read")!;
const edit = builtInTools.find((t) => t.metadata.name === "Edit")!;

test("native Read/Edit/oxfmt rejects the old version and recovers with a local range in a complex cwd", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "lcode-stage-"));
  t.after(async () => {
    assert.ok(basename(temp).startsWith("lcode-stage-"));
    await rm(temp, { recursive: true, force: true });
  });
  const dir = join(temp, "目录 [repo] '");
  await mkdir(dir);
  const file = join(dir, "source.mjs");
  await writeFile(
    file,
    'import assert from "node:assert/strict";\nconst target = 0;\nassert.equal(await dialog.getByRole("button", { name: "fixture add options and long label", exact: true }).isDisabled(), true);\n',
  );
  const ctx = {
    toolCallId: "fixture",
    sessionId: "fixture" as SessionId,
    traceId: "fixture" as TraceId,
    workingDirectory: dir,
    workspaceRoot: dir,
    runtimeScope: "main",
    abortSignal: new AbortController().signal,
    readFileState: new Map(),
    fileSystemPort: new NodeFileSystemAdapter(),
  } as Parameters<typeof read.handler>[1];
  await read.handler({ file_path: file }, ctx);
  await edit.handler(
    { file_path: file, old_string: "const target = 0;", new_string: "const target = 1;" },
    ctx,
  );
  const before = await readFile(file, "utf8");
  await execute(process.execPath, [formatter, file], { cwd: dir });
  const after = await readFile(file, "utf8");
  assert.notEqual(after, before, "real formatter must change the read version");
  const stale = (await edit.handler(
    { file_path: file, old_string: "const target = 1;", new_string: "const target = 2;" },
    ctx,
  )) as { result: boolean; errorCode: number };
  assert.equal(stale.result, false);
  assert.equal(stale.errorCode, EditErrorCode.STALE_FILE);
  assert.equal(await readFile(file, "utf8"), after, "rejected edit must write nothing");
  await read.handler({ file_path: file, offset: 1, limit: 3 }, ctx);
  const success = await edit.handler(
    { file_path: file, old_string: "const target = 1;", new_string: "const target = 2;" },
    ctx,
  );
  assert.notEqual((success as { result?: boolean }).result, false);
  assert.match(await readFile(file, "utf8"), /const target = 2;/);
  // 内容没变而 mtime 更新不应在完整已读快照上误报；真实内容变化仍由上例拒绝。
  await read.handler({ file_path: file, read_mode: "full" }, ctx);
  const later = new Date(Date.now() + 1000);
  await utimes(file, later, later);
  const unchanged = await edit.handler(
    { file_path: file, old_string: "const target = 2;", new_string: "const target = 3;" },
    ctx,
  );
  assert.notEqual((unchanged as { result?: boolean }).result, false);
});
