// stdio 握手往返端到端测试：真实进程的协议帧与独立数据目录。
//
// 内置供应商配置由打包注入，本测试验证到 ack 被服务端接受为止。
//
// 运行：node --test scripts/lcode-stdio-handshake.test.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(repoRoot, "packages/server/src/entry-stdio.ts");

function runHandshake({ dataBaseDirEnv }) {
  return new Promise((resolveTest, rejectTest) => {
    const child = spawn(process.execPath, ["--import", "tsx", entry], {
      cwd: repoRoot,
      env: {
        ...process.env,
        LCODE_DATA_BASE_DIR: dataBaseDirEnv,
        LCODE_TELEMETRY: "false",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let stdout = "";
    let settled = false;
    let ackSent = false;
    let helloFrame = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {}
      fn(value);
    };
    const timer = setTimeout(() => {
      finish(
        rejectTest,
        new Error(
          `handshake timeout; stdout=${stdout.slice(0, 400)} stderr=${stderr.slice(-1500)}`,
        ),
      );
    }, 30_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      finish(rejectTest, err);
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (ackSent) return;
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;
      ackSent = true;
      clearTimeout(timer);
      const helloLine = stdout.slice(0, newline).trim();
      try {
        helloFrame = JSON.parse(helloLine);
      } catch {
        finish(rejectTest, new Error(`stdout 首行不是合法 JSON：${helloLine.slice(0, 200)}`));
        return;
      }
      // hello 之后 stdout 只允许 RPC 帧；出现任何非 JSON 都算协议污染
      for (const line of stdout.slice(newline + 1).split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          JSON.parse(trimmed);
        } catch {
          finish(rejectTest, new Error(`握手后 stdout 出现非 RPC 帧：${trimmed.slice(0, 200)}`));
          return;
        }
      }
      // Phase 2: 回 hello-ack（客户端角色）
      child.stdin.write(
        `${JSON.stringify({ type: "lcode-hello-ack", version: "smoke-test", clientId: "lcode-handshake-check" })}\n`,
      );
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (!ackSent || settled) return;
      if (stderr.includes("client connected")) {
        clearTimeout(timer);
        finish(resolveTest, { stderr, helloFrame });
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!settled) {
        finish(resolveTest, { stderr, helloFrame, exitCode: code });
      }
    });
  });
}

test("stdio 握手往返：server 发合法 lcode-hello，ack 被 schema 校验接受", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "lcode-handshake-"));
  try {
    const legacyDir = join(dataRoot, ".zcode", "v2");
    const legacySettings = JSON.stringify({ theme: "legacy-fixture" });
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, "setting.json"), legacySettings);
    const { stderr, helloFrame } = await runHandshake({ dataBaseDirEnv: dataRoot });
    assert.ok(helloFrame, `未收到 hello；stderr=${stderr.slice(-1200)}`);
    assert.equal(helloFrame.type, "lcode-hello");
    assert.equal(typeof helloFrame.version, "string");
    assert.ok(helloFrame.version.length > 0);
    assert.equal(helloFrame.platform, process.platform);
    assert.equal(helloFrame.arch, process.arch);
    assert.equal(typeof helloFrame.pid, "number");
    assert.match(
      stderr,
      /client connected: lcode-handshake-check/,
      `ack 未被接受；stderr=${stderr.slice(-1200)}`,
    );
    assert.doesNotMatch(stderr, /Invalid hello-ack|Failed to parse hello-ack/);
    assert.ok(stderr.includes("lcode-server:stdio"), "log 前缀缺失");
    assert.equal(await readFile(join(legacyDir, "setting.json"), "utf8"), legacySettings);
    await assert.rejects(readFile(join(dataRoot, ".lcode", "v2", "setting.json")), {
      code: "ENOENT",
    });
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
