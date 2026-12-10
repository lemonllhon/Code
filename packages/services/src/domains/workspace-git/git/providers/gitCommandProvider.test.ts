import assert from "node:assert/strict";
import childProcess, { type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import test, { mock } from "node:test";
import { createGitCommandProvider, type GitCommandExecutionOptions } from "./gitCommandProvider.js";

test("缺少 Git 返回可识别的依赖错误和安装指引", async () => {
  const provider = createGitCommandProvider({
    environmentProvider: {
      resolveGitBinary: async () => null,
      createCommandEnv: () => assert.fail("缺少 Git 时不能执行命令"),
    },
  });
  await assert.rejects(provider.run({ cwd: process.cwd(), args: ["--version"] }), (error) => {
    assert.equal((error as { code?: unknown }).code, "LCODE_GIT_NOT_AVAILABLE");
    assert.match((error as Error).message, /install Git/i);
    return true;
  });
});

async function chunks(
  stdout: Buffer[],
  stderr: Buffer[],
  maxOutputBytes = 1024,
  options: Partial<GitCommandExecutionOptions> = {},
) {
  let killCalls = 0;
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => {
      killCalls++;
      return true;
    },
  });
  const spawnMock = mock.method(childProcess, "spawn", () => {
    queueMicrotask(() => {
      for (const chunk of stdout) child.stdout.write(chunk);
      for (const chunk of stderr) child.stderr.write(chunk);
      child.emit("close", 0, null);
    });
    return child as unknown as ChildProcess;
  });
  syncBuiltinESMExports();
  try {
    const result = await createGitCommandProvider({
      environmentProvider: {
        resolveGitBinary: async () => "git-fixture",
        createCommandEnv: () => ({}),
      },
    }).run({ cwd: process.cwd(), args: [], maxOutputBytes, ...options });
    return { ...result, killCalls };
  } finally {
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }
}

test("stdout/stderr 独立跨块解码中文与 emoji，不改变有效 UTF-8 字节", async () => {
  const out = Buffer.from("中文🙂\n");
  const err = Buffer.from("警告🚀\n");
  const result = await chunks(
    [...out].map((byte) => Buffer.from([byte])),
    [err.subarray(0, 1), err.subarray(1, 8), err.subarray(8)],
  );
  assert.equal(result.stdout, out.toString("utf8"));
  assert.equal(result.stderr, err.toString("utf8"));
  assert.equal(result.outputTruncated, false);
});

test("结束时刷新不完整尾字节，不能静默删除无效 UTF-8", async () => {
  const result = await chunks([Buffer.from([0x61, 0xe4, 0xb8])], [Buffer.from([0xf0, 0x9f])]);
  assert.equal(result.stdout, "a\uFFFD");
  assert.equal(result.stderr, "\uFFFD");
});

test("输出限制仍按原始字节计算，不能被多字节解码绕过", async () => {
  const result = await chunks([Buffer.from("中"), Buffer.from("文")], [], 4);
  assert.equal(result.stdout, "中");
  assert.equal(result.outputTruncated, true);
});

test("全索引以流式摘要校验，不受日志限额影响且包含所有原始字节", async () => {
  const data = Buffer.from("H 100644 abc 0\t中文.ts\0".repeat(1000));
  const result = await chunks([data.subarray(0, 7), data.subarray(7)], [], 4, {
    stdoutMode: "sha256",
  });
  assert.equal(result.stdout, createHash("sha256").update(data).digest("hex"));
  assert.equal(result.outputTruncated, false);
  assert.equal(result.killCalls, 0);
});

test("提交日志只截断保留内容，继续排空两条流，不因输出量杀死 Git", async () => {
  const result = await chunks(
    [Buffer.from("123456789"), Buffer.from("done")],
    [Buffer.from("warn")],
    4,
    {
      outputLimitBehavior: "truncate",
    },
  );
  assert.equal(result.stdout, "1234");
  assert.equal(result.stderr, "warn");
  assert.equal(result.outputTruncated, true);
  assert.equal(result.killCalls, 0);
});
