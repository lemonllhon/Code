import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { loadPatchedVendor } from "./vendor-test-support.ts";
import {
  agyBridgeCacheRoot,
  ensureCachedWindowsAgyMcp,
  windowsMcpLauncherSource,
} from "./agy-windows-mcp.mjs";
import {
  createWindowsAgySignInReader,
  ensureCachedWindowsAgyCredReader,
  parseWindowsCredOutput,
} from "./agy-windows-cred.mjs";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";

const fixtureToken = (email = "perf@example.test") =>
  JSON.stringify({
    token: {
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      expiry: "2030-01-01T00:00:00Z",
    },
    auth_method: "consumer",
    id_token_email: email,
  });

test("Windows nc launcher suppresses AppStarting cursor feedback and uses CreateProcessW + Job Object", () => {
  assert.match(windowsMcpLauncherSource, /PeekMessageW/);
  assert.match(windowsMcpLauncherSource, /STARTF_FORCEOFFFEEDBACK/);
  assert.match(windowsMcpLauncherSource, /CREATE_NO_WINDOW/);
  assert.match(windowsMcpLauncherSource, /CreateProcessW/);
  assert.match(windowsMcpLauncherSource, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(windowsMcpLauncherSource, /ELECTRON_RUN_AS_NODE/);
});

test("cross-platform cache root selects OS-native user cache paths", () => {
  assert.equal(
    agyBridgeCacheRoot(
      "win32",
      { LOCALAPPDATA: "C:\\Users\\Demo\\AppData\\Local" },
      "C:\\Users\\Demo",
    ),
    join("C:\\Users\\Demo\\AppData\\Local", "lcode-agy-bridge"),
  );
  assert.equal(
    agyBridgeCacheRoot("darwin", {}, "/Users/demo"),
    join("/Users/demo", "Library", "Caches", "lcode-agy-bridge"),
  );
  assert.equal(
    agyBridgeCacheRoot("linux", { XDG_CACHE_HOME: "/xdg/cache" }, "/home/demo"),
    join("/xdg/cache", "lcode-agy-bridge"),
  );
  assert.equal(
    agyBridgeCacheRoot("linux", {}, "/home/demo"),
    join("/home/demo", ".cache", "lcode-agy-bridge"),
  );
});

test(
  "Windows nc.exe cache reuses compiled binary and Job Object reaps child on parent exit",
  { skip: process.platform !== "win32", timeout: 20000 },
  async (t) => {
    const cacheRoot = await mkdtemp(join(tmpdir(), "lcode-agy-win-cache-"));
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));

    const firstDir = await ensureCachedWindowsAgyMcp({ cacheRoot });
    const exe = join(firstDir, "nc.exe");
    const firstStat = await stat(exe);
    assert.ok(firstStat.size > 0);

    const secondDir = await ensureCachedWindowsAgyMcp({ cacheRoot });
    assert.equal(secondDir, firstDir);
    const secondStat = await stat(exe);
    assert.equal(secondStat.mtimeMs, firstStat.mtimeMs);

    const script = join(cacheRoot, "hold-child.mjs");
    await writeFile(
      script,
      "process.stdout.write(String(process.pid) + '\\n'); setInterval(() => {}, 1000);",
    );
    const env = {
      ...process.env,
      LCODE_AGY_MCP_NODE: process.execPath,
      LCODE_AGY_MCP_SERVER: script,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const launcher = spawn(exe, ["127.0.0.1", "1"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    t.after(() => {
      try {
        launcher.kill();
      } catch {}
    });
    const childPid = await new Promise((resolve, reject) => {
      launcher.once("error", reject);
      createInterface({ input: launcher.stdout }).once("line", (line) => resolve(Number(line)));
    });
    assert.ok(Number.isInteger(childPid) && childPid > 0);
    launcher.kill();
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        process.kill(childPid, 0);
      } catch {
        break;
      }
      assert.ok(Date.now() < deadline, "Job Object must terminate child when nc.exe is killed");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  },
);

test("parseWindowsCredOutput decodes OK, MISSING and ERROR responses safely", () => {
  const payload = fixtureToken("win@example.test");
  assert.deepEqual(
    parseWindowsCredOutput("OK " + Buffer.from(payload, "utf8").toString("base64") + "\r\n"),
    { raw: payload },
  );
  assert.deepEqual(parseWindowsCredOutput("MISSING\r\n"), { state: "missing" });
  assert.deepEqual(parseWindowsCredOutput("ERROR 5\r\n"), { state: "unknown" });
  assert.deepEqual(parseWindowsCredOutput(""), { state: "unknown" });
});

test(
  "Windows cached cred-read.exe reads missing targets without PowerShell and reuses binary",
  { skip: process.platform !== "win32", timeout: 20000 },
  async (t) => {
    const cacheRoot = await mkdtemp(join(tmpdir(), "lcode-agy-cred-cache-"));
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));

    const firstExe = await ensureCachedWindowsAgyCredReader({ cacheRoot });
    assert.ok(firstExe);
    const firstStat = await stat(firstExe);
    const secondExe = await ensureCachedWindowsAgyCredReader({ cacheRoot });
    assert.equal(secondExe, firstExe);
    assert.equal((await stat(secondExe)).mtimeMs, firstStat.mtimeMs);

    const reader = createWindowsAgySignInReader({ cacheRoot });
    const result = await reader({ target: `lcode-agy-missing-test:${randomUUID()}` });
    assert.deepEqual(result, { state: "missing" });

    const missingCompilerReader = createWindowsAgySignInReader({
      cacheRoot: join(cacheRoot, "no-csc"),
      systemRoot: "missing-fixture-windows",
    });
    assert.equal(await missingCompilerReader({ target: "gemini:antigravity" }), null);
  },
);

test("signin.mjs coalesces concurrent reads, uses Windows fast reader, and primes storedSignIn cache", async () => {
  const signin = await loadPatchedVendor("agy-cli/signin.mjs");
  const prior = globalThis.__lcodeReadWindowsAgySignIn;
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.__lcodeReadWindowsAgySignIn = async () => {
    calls += 1;
    await gate;
    return { raw: fixtureToken("fast-win@example.test") };
  };
  try {
    signin.forgetStoredSignIn({ dead: true });
    const first = signin.storedEmail({ platform: "win32", home: null, env: {} });
    const second = signin.storedEmail({ platform: "win32", home: null, env: {} });
    release();
    assert.deepEqual(await Promise.all([first, second]), [
      "fast-win@example.test",
      "fast-win@example.test",
    ]);
    assert.equal(calls, 1);

    // storedEmail 已反哺 reads 缓存，紧随其后的 storedSignIn 不应再次查询系统凭据库。
    const cached = await signin.storedSignIn();
    assert.equal(cached.state, "present");
    assert.equal(calls, 1);
  } finally {
    signin.forgetStoredSignIn({ dead: true });
    globalThis.__lcodeReadWindowsAgySignIn = prior;
  }
});

test("Linux file-backed environment variables short-circuit static container/WSL host probes", async () => {
  let probeCalls = 0;
  const result = await readLinuxAgySignIn(
    {
      env: { HOME: "/fixture-home", SSH_CONNECTION: "1 2 3 4", DBUS_SESSION_BUS_ADDRESS: "bus" },
      exec: async () => assert.fail("SSH session must not call secret-tool"),
    },
    {
      exists: async () => {
        probeCalls += 1;
        return false;
      },
      readFile: async (file) => {
        if (file === "/proc/sys/kernel/osrelease") {
          probeCalls += 1;
          return "6.1-fixture";
        }
        return fixtureToken("ssh@example.test");
      },
      homedir: () => "/fixture-home",
    },
  );
  assert.equal(probeCalls, 0);
  assert.equal(JSON.parse(result.raw).id_token_email, "ssh@example.test");
});

test("Linux desktop storedEmail coalesces concurrent reads and primes storedSignIn without staleness across sequential drift", async () => {
  const signin = await loadPatchedVendor("agy-cli/signin.mjs");
  const priorLinux = globalThis.__lcodeReadLinuxAgySignIn;
  let linuxCalls = 0;
  let currentEmail = "first-linux@example.test";
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.__lcodeReadLinuxAgySignIn = async () => {
    linuxCalls += 1;
    if (linuxCalls === 1) await gate;
    return { raw: fixtureToken(currentEmail) };
  };
  try {
    signin.forgetStoredSignIn({ dead: true });
    const p1 = signin.storedEmail({ platform: "linux", home: null, env: {} });
    const p2 = signin.storedEmail({ platform: "linux", home: null, env: {} });
    release();
    assert.deepEqual(await Promise.all([p1, p2]), [
      "first-linux@example.test",
      "first-linux@example.test",
    ]);
    assert.equal(linuxCalls, 1);

    const primed = await signin.storedSignIn();
    assert.equal(primed.state, "present");
    assert.equal(linuxCalls, 1);

    currentEmail = "switched-linux@example.test";
    assert.equal(
      await signin.storedEmail({ platform: "linux", home: null, env: {} }),
      "switched-linux@example.test",
    );
    assert.equal(linuxCalls, 2);
  } finally {
    signin.forgetStoredSignIn({ dead: true });
    globalThis.__lcodeReadLinuxAgySignIn = priorLinux;
  }
});

test("warmSpare is off by default across platforms and opts in via AGY_BRIDGE_SPARE", async () => {
  const { sparesOn } = await loadPatchedVendor("agy-cli/index.mjs", ["sparesOn"]);
  const previous = process.env.AGY_BRIDGE_SPARE;
  try {
    delete process.env.AGY_BRIDGE_SPARE;
    assert.equal(sparesOn(), false);
    process.env.AGY_BRIDGE_SPARE = "0";
    assert.equal(sparesOn(), false);
    process.env.AGY_BRIDGE_SPARE = "1";
    assert.equal(sparesOn(), true);
    process.env.AGY_BRIDGE_SPARE = "true";
    assert.equal(sparesOn(), true);
  } finally {
    if (previous === undefined) delete process.env.AGY_BRIDGE_SPARE;
    else process.env.AGY_BRIDGE_SPARE = previous;
  }
});

test("usage.mjs caches agy --version by binary stat and direct mode skips temp dirs on cache hit", async (t) => {
  const { fetchUsage } = await loadPatchedVendor("agy-cli/usage.mjs");
  const root = await mkdtemp(join(tmpdir(), "lcode-agy-usage-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const versionLog = join(root, "version-calls.log");
  const script = join(root, "fake-agy-version.mjs");
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(versionLog)}, "call\\n");
process.stdout.write("1.5.20\\n");
`,
  );
  const bin = join(root, process.platform === "win32" ? "agy.cmd" : "agy");
  const makeBin = (comment = "") =>
    process.platform === "win32"
      ? `@echo off\r\nREM ${comment}\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\n# ${comment}\nexec '${process.execPath}' '${script}' "$@"\n`;
  await writeFile(bin, makeBin("v1"));
  await chmod(bin, 0o700);

  const directTempRoot = join(root, "usage-tmp");
  await mkdir(directTempRoot, { recursive: true });
  const quotaPayload = {
    groups: [
      {
        displayName: "Gemini",
        buckets: [
          {
            bucketId: "5h",
            displayName: "5 hours",
            remainingFraction: 0.75,
            resetTime: "2030-01-01T00:00:00Z",
          },
        ],
      },
    ],
  };

  let quotaCalls = 0;
  const quota = async ({ version }) => {
    quotaCalls += 1;
    assert.equal(version, "1.5.20");
    return quotaPayload;
  };

  const first = await fetchUsage(bin, { direct: true, tempRoot: directTempRoot, quota });
  assert.equal(first.windows.length > 0, true);
  assert.equal(quotaCalls, 1);
  assert.equal((await readFile(versionLog, "utf8")).trim().split("\n").length, 1);

  // 二次 direct 调用命中版本缓存：不启动 --version，也不依赖存在的 tempRoot。
  const missingTempRoot = join(root, "must-not-be-created");
  const second = await fetchUsage(bin, { direct: true, tempRoot: missingTempRoot, quota });
  assert.equal(second.windows.length > 0, true);
  assert.equal(quotaCalls, 2);
  assert.equal((await readFile(versionLog, "utf8")).trim().split("\n").length, 1);

  // 二进制更新（size/mtime 变更）后自动失效版本缓存并重新探针。
  await writeFile(bin, makeBin("v2-updated-binary"));
  await chmod(bin, 0o700);
  const third = await fetchUsage(bin, { direct: true, tempRoot: directTempRoot, quota });
  assert.equal(third.windows.length > 0, true);
  assert.equal(quotaCalls, 3);
  assert.equal((await readFile(versionLog, "utf8")).trim().split("\n").length, 2);
});
