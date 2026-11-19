import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import type { ProviderAuthorizationDiagnostic } from "@lcode/shared";
import { createPluginAuthFixtureDriver } from "../plugins.js";
import type { AuthDriverContext } from "../driver.js";
import { PluginWorkerTransport } from "./transport.js";

async function fixture(
  t: TestContext,
  reply: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const root = await mkdtemp(join(tmpdir(), "lcode-agy-install-worker-"));
  const cleanup: (() => Promise<unknown>)[] = [];
  const requests: { path: string; upstream: string | undefined }[] = [];
  const server = createServer((request, response) => {
    request.resume();
    requests.push({
      path: request.url!,
      upstream: request.headers["x-fixture-upstream"] as string | undefined,
    });
    reply(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const driver = createPluginAuthFixtureDriver("antigravity-cli", origin, undefined, root)!;
  t.after(async () => {
    try {
      for (const close of cleanup) await close();
      await driver.dispose?.();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
  const installed = join(root, "data", "lcode-antigravity-cli");
  const installationFiles = () => allFiles(installed);
  return { root, origin, installed, driver, requests, installationFiles, cleanup };
}

async function allFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) files.push(...(await allFiles(join(directory, entry.name))));
    else files.push(join(directory, entry.name));
  }
  return files.sort();
}

async function fileHash(file: string) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function posixCliArchive() {
  const script = Buffer.from("#!/bin/sh\nprintf 'agy fixture\\n'\n");
  const header = Buffer.alloc(512);
  header.write("antigravity");
  header.write("0000755\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(script.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("00000000000\0", 136);
  header.fill(0x20, 148, 156);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  return gzipSync(Buffer.concat([header, script, Buffer.alloc(512 - script.length + 1024)]));
}

function dependency(error: unknown, code: string) {
  assert.ok(error instanceof Error);
  assert.equal(error.message, code);
  const diagnostic = (error as Error & { diagnostic: ProviderAuthorizationDiagnostic }).diagnostic;
  assert.equal(diagnostic.code, "dependency");
  assert.equal(diagnostic.phase, "preparing");
  assert.equal(diagnostic.credentialsSaved, false);
  assert.equal(diagnostic.status, undefined);
  assert.ok(!JSON.stringify(error).includes("fixture-private"));
  return true;
}

test(
  "agy Google sign-in requests a browser challenge even when models can already be listed",
  { timeout: 25_000 },
  async (t) => {
    const f = await fixture(t, (_request, response) => response.writeHead(500).end());
    const script = join(f.root, "login-fixture.mjs");
    await writeFile(
      script,
      `
    const args = process.argv.slice(2);
    if (args.includes("--login")) console.log("https://accounts.google.com/fixture-login");
    else if (args.includes("models")) console.log("gemini-fixture  Gemini fixture");
    else if (args.includes("--help")) console.log("--settings");
  `,
    );
    const command = join(f.root, process.platform === "win32" ? "agy.cmd" : "agy");
    await writeFile(
      command,
      process.platform === "win32"
        ? `@echo off\r\n"${process.execPath}" "%~dp0login-fixture.mjs" %*\r\n`
        : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
    );
    await chmod(command, 0o700);
    const importChallenge = await f.driver.authorize("0", {}, new AbortController().signal);
    assert.equal(importChallenge.method, "auto");
    importChallenge.cancel?.();
    const browserChallenge = await f.driver.authorize("1", {}, new AbortController().signal);
    assert.equal(browserChallenge.method, "code");
    assert.equal(browserChallenge.url, "https://accounts.google.com/fixture-login");
    browserChallenge.cancel?.();
    assert.deepEqual(f.requests, []);
  },
);

test(
  "agy bundled Worker lists methods and rejects missing inference dependencies without downloading",
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t, (_request, response) => {
      response.writeHead(500).end();
    });
    const methods = await f.driver.methods();
    assert.deepEqual(
      methods.map((method) => method.kind),
      ["local", "browser", "browser"],
    );
    const context: AuthDriverContext = {
      read: async () => ({ type: "api", key: "agy", accountId: "fixture@example.test" }),
      write: async () => assert.fail("dependency preparation cannot write credentials"),
    };
    await assert.rejects(f.driver.modelCatalog!(context), /OAUTH_AGY_CLI_REQUIRED/);
    assert.deepEqual(f.requests, []);
    assert.deepEqual(await f.installationFiles(), []);
  },
);

test(
  "agy bundled Worker preserves an already installed user CLI without contacting the installer",
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t, (_request, response) => {
      response.writeHead(500).end();
    });
    const command = join(f.root, process.platform === "win32" ? "agy.cmd" : "agy");
    await writeFile(command, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
    await chmod(command, 0o700);
    // 只验证已有依赖的授权准入；不完成 challenge，避免读取任何真实账号。
    const challenge = await f.driver.authorize("0", {}, new AbortController().signal);
    assert.equal(challenge.method, "auto");
    assert.deepEqual(f.requests, []);
    assert.deepEqual(await f.installationFiles(), []);
    challenge.cancel?.();
  },
);

test(
  "agy bundled Worker downloads before every authorization method and classifies download rejection as preparation",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t, (_request, response) => {
      response.writeHead(503).end("fixture-private-download-response");
    });
    const progress: ProviderAuthorizationDiagnostic[] = [];
    for (const method of ["0", "1", "2"]) {
      await assert.rejects(
        f.driver.authorize(method, {}, new AbortController().signal, (fact) => progress.push(fact)),
        (error: unknown) => dependency(error, "OAUTH_AGY_DOWNLOAD_FAILED"),
      );
    }
    assert.equal(f.requests.length, 3);
    assert.ok(f.requests.every((request) => /^\/manifests\/[a-z0-9_]+\.json$/u.test(request.path)));
    assert.ok(
      f.requests.every(
        (request) => request.upstream?.startsWith("https://antigravity-cli-auto-updater-") === true,
      ),
    );
    assert.ok(!JSON.stringify(progress).includes("fixture-private"));
    assert.deepEqual(await f.installationFiles(), []);
  },
);

test(
  "agy bundled Worker downloads, verifies and publishes a runnable fixture before authorization, then reuses it",
  { timeout: 30_000 },
  async (t) => {
    // Windows 使用当前 Node 的真实可执行字节验证 --version，POSIX 使用只输出版本的 tar 夹具。
    const payload = process.platform === "win32" ? undefined : posixCliArchive();
    const checksum = payload
      ? createHash("sha512").update(payload).digest("hex")
      : await fileHash(process.execPath);
    const payloadPath = payload ? "/antigravity.tar.gz" : "/agy.exe";
    const f = await fixture(t, (request, response) => {
      if (request.url!.startsWith("/manifests/")) {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "fixture-1",
            url: `https://fixture.invalid${payloadPath}`,
            sha512: checksum,
          }),
        );
      } else if (payload) response.end(payload);
      else {
        const stream = createReadStream(process.execPath);
        stream.on("error", (error) => response.destroy(error));
        stream.pipe(response);
      }
    });
    const signal = new AbortController().signal;
    const challenge = await f.driver.authorize("0", {}, signal);
    assert.equal(challenge.method, "auto");
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1]!.path, payloadPath);
    const bin = join(f.installed, process.platform === "win32" ? "agy.exe" : "agy");
    assert.deepEqual(await f.installationFiles(), [bin]);
    assert.ok((await stat(bin)).size > 0);
    if (!payload) assert.equal(await fileHash(bin), checksum);
    // 不完成 challenge，也不写入真实登录；后续读取必须只报告缺少夹具账号。
    const context: AuthDriverContext = {
      read: async () => ({
        type: "api",
        key: "agy:aabbccdd",
        accountId: "fixture@example.test",
        metadata: { agyHome: "aabbccdd" },
      }),
      write: async () => assert.fail("CLI installation cannot write account credentials"),
    };
    assert.equal((await f.driver.methods()).length, 3);
    await assert.rejects(f.driver.models(context), /account changed|signed out/);
    const again = await f.driver.authorize("0", {}, signal);
    assert.equal(again.method, "auto");
    assert.equal(f.requests.length, 2);
    again.cancel?.();
    await f.driver.dispose?.();
  },
);

test(
  "agy bundled Worker rejects a bad checksum and cleans unpublished payloads",
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t, (request, response) => {
      if (request.url!.startsWith("/manifests/")) {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "fixture",
            url: "https://fixture.invalid/agy.exe",
            sha512: "0".repeat(128),
          }),
        );
      } else response.end("fixture-invalid-cli");
    });
    await assert.rejects(
      f.driver.authorize("1", {}, new AbortController().signal),
      (error: unknown) => dependency(error, "OAUTH_AGY_CHECKSUM_FAILED"),
    );
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1]!.path, "/agy.exe");
    assert.equal(f.requests[1]!.upstream, "https://fixture.invalid");
    assert.deepEqual(await f.installationFiles(), []);
  },
);

test(
  "agy bundled Worker cancellation closes a pending download without publishing or leaving staging files",
  { timeout: 15_000 },
  async (t) => {
    let started!: () => void;
    const payloadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const f = await fixture(t, (request, response) => {
      if (request.url!.startsWith("/manifests/")) {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "fixture",
            url: "https://fixture.invalid/agy.exe",
            sha512: "0".repeat(128),
          }),
        );
      } else {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.write("fixture-pending-payload");
        started();
      }
    });
    const controller = new AbortController();
    const authorization = f.driver.authorize("2", {}, controller.signal);
    // 请求到达后再取消，证明退出覆盖下载本身，而不是只覆盖准入前检查。
    await Promise.race([
      payloadStarted,
      authorization.then(() => assert.fail("authorization completed before its CLI download")),
    ]);
    controller.abort();
    await assert.rejects(authorization, { name: "AbortError" });
    await f.driver.dispose?.();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(await f.installationFiles(), []);
  },
);

test(
  "agy parent transport reclaims the terminated installer Worker's ticket after observing exit",
  { timeout: 15_000 },
  async (t) => {
    let started!: () => void;
    const payloadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const f = await fixture(t, (request, response) => {
      if (request.url!.startsWith("/manifests/")) {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "fixture-1",
            url: "https://fixture.invalid/agy.exe",
            sha512: "0".repeat(128),
          }),
        );
      } else {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.write("fixture-pending-payload");
        started();
      }
    });
    const bin = join(f.installed, process.platform === "win32" ? "agy.exe" : "agy");
    const installer = new URL("./agy-cli-install.mjs", import.meta.url).href;
    const worker = new Worker(
      `(async () => {
      const { ensureManagedAgy, agyPlatform } = await import(${JSON.stringify(installer)});
      await ensureManagedAgy({ bin: ${JSON.stringify(bin)}, platform: agyPlatform(),
        _test: { fetch: (url, options) => fetch(${JSON.stringify(f.origin)} + new URL(url).pathname, options) }
      });
    })().catch(error => { throw error; });`,
      { eval: true, stdout: true, stderr: true },
    );
    const threadId = worker.threadId;
    const transport = new PluginWorkerTransport(
      "antigravity-cli",
      f.origin,
      undefined,
      f.root,
      undefined,
      { worker },
    );
    f.cleanup.push(() => transport.dispose().catch(() => {}));
    await payloadStarted;
    assert.ok(
      (await f.installationFiles()).some((file) =>
        file.split(/[\\/]/u).at(-1)?.startsWith(`${process.pid}-${threadId}-`),
      ),
    );
    // 模拟无法执行 finally 的线程终止；只允许已经确认 exit 的原 transport 归还此线程的锁。
    await worker.terminate();
    await assert.rejects(transport.dispose(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.ok(
        error.errors.some(
          (cause: unknown) =>
            cause instanceof Error && /cleanup failed \(exit 1\)/u.test(cause.message),
        ),
      );
      return true;
    });
    assert.deepEqual(await f.installationFiles(), []);
  },
);
