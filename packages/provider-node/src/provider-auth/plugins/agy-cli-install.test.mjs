import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { agyPlatform, ensureManagedAgy, releaseManagedAgyLocks } from "./agy-cli-install.mjs";

const sha = (body) => createHash("sha512").update(body).digest("hex");
const installerURL = new URL("./agy-cli-install.mjs", import.meta.url).href;

function archive(body, member = "./antigravity") {
  const header = Buffer.alloc(512);
  header.write(member);
  header.write("0000755\0", 100);
  header.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\0", 257);
  const sum = header.reduce((a, b) => a + b, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return gzipSync(
    Buffer.concat([
      header,
      body,
      Buffer.alloc((512 - (body.length % 512)) % 512),
      Buffer.alloc(1024),
    ]),
  );
}

async function fixture(
  t,
  { payload = Buffer.from("fixture agy"), tar = false, slow = false } = {},
) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "lcode-agy-install-"));
  const counts = { manifest: 0, payload: 0 };
  const state = {
    body: tar ? archive(payload) : payload,
    url: `https://release.example.test/agy${tar ? ".tar.gz" : ".exe"}`,
  };
  state.digest = sha(state.body);
  const server = createServer(async (req, res) => {
    if (req.url.endsWith(".json")) {
      counts.manifest++;
      res.end(JSON.stringify({ version: "1.7.0", url: state.url, sha512: state.digest }));
      return;
    }
    counts.payload++;
    if (slow) {
      res.write(state.body.subarray(0, 1));
      await delay(200);
    }
    if (!res.destroyed) res.end(slow ? state.body.subarray(1) : state.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const fetchFixture = (url, options) => fetch(origin + new URL(url).pathname, options);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root,
    counts,
    state,
    origin,
    bin: path.join(root, process.platform === "win32" ? "agy.exe" : "agy"),
    ports: { fetch: fetchFixture, probe: async () => {}, lockPollMs: 10 },
  };
}

async function noPublished(bin) {
  await assert.rejects(fs.access(bin), { code: "ENOENT" });
  assert.deepEqual(
    (await fs.readdir(path.dirname(bin))).filter((name) => !name.endsWith(".install-lock")),
    [],
  );
}

test("downloads a checked native executable, probes it and reuses it without update", async (t) => {
  const body = await fs.readFile(process.execPath);
  const f = await fixture(t, { payload: body, tar: process.platform !== "win32" });
  delete f.ports.probe;
  await ensureManagedAgy({
    bin: f.bin,
    platform: agyPlatform(process.platform, process.arch, false),
    _test: f.ports,
  });
  assert.equal(sha(await fs.readFile(f.bin)), sha(body));
  await ensureManagedAgy({
    bin: f.bin,
    platform: agyPlatform(process.platform, process.arch, false),
    _test: f.ports,
  });
  assert.deepEqual(f.counts, { manifest: 1, payload: 1 });
});

test("extracts only the fixed POSIX archive member", async (t) => {
  const body = Buffer.from("fixture POSIX executable");
  const f = await fixture(t, { payload: body, tar: true });
  await ensureManagedAgy({ bin: f.bin, platform: "linux_amd64", _test: f.ports });
  assert.deepEqual(await fs.readFile(f.bin), body);
});

test("rejects unsupported platforms, insecure URLs and checksum failures", async (t) => {
  const f = await fixture(t);
  await assert.rejects(ensureManagedAgy({ bin: f.bin, platform: null, _test: f.ports }), {
    code: "OAUTH_AGY_PLATFORM_UNSUPPORTED",
  });
  assert.equal(f.counts.manifest, 0);
  f.state.url = "http://release.example.test/agy.exe";
  await assert.rejects(
    ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports }),
    { code: "OAUTH_AGY_DOWNLOAD_FAILED" },
  );
  assert.equal(f.counts.payload, 0);
  f.state.url = "https://release.example.test/agy.exe";
  f.state.digest = "0".repeat(128);
  await assert.rejects(
    ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports }),
    { code: "OAUTH_AGY_CHECKSUM_FAILED" },
  );
  await noPublished(f.bin);
});

test("bounds downloaded and unpacked bytes, rejects missing archive member", async (t) => {
  const f = await fixture(t, { payload: Buffer.alloc(2048, 1), tar: true });
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: "linux_amd64",
      _test: { ...f.ports, maxDownloadBytes: 10 },
    }),
    { code: "OAUTH_AGY_DOWNLOAD_FAILED" },
  );
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: "linux_amd64",
      _test: { ...f.ports, maxExtractBytes: 1000 },
    }),
    { code: "OAUTH_AGY_INSTALL_FAILED" },
  );
  f.state.body = archive(Buffer.from("wrong"), "../../outside");
  f.state.digest = sha(f.state.body);
  await assert.rejects(ensureManagedAgy({ bin: f.bin, platform: "linux_amd64", _test: f.ports }), {
    code: "OAUTH_AGY_INSTALL_FAILED",
  });
  await noPublished(f.bin);
});

test("canceling a streamed download cleans only the caller's staging and permits retry", async (t) => {
  const f = await fixture(t, { slow: true });
  const controller = new AbortController();
  const attempt = ensureManagedAgy({
    bin: f.bin,
    platform: "windows_amd64",
    signal: controller.signal,
    _test: f.ports,
  });
  while (!f.counts.payload) await delay(5);
  controller.abort();
  await assert.rejects(attempt, { name: "AbortError" });
  await noPublished(f.bin);
  await ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports });
  assert.deepEqual(await fs.readFile(f.bin), Buffer.from("fixture agy"));
});

test("cancellation during probe prevents publication, including a late successful probe", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  let probed;
  const entered = new Promise((resolve) => {
    probed = resolve;
  });
  const attempt = ensureManagedAgy({
    bin: f.bin,
    platform: "windows_amd64",
    signal: controller.signal,
    _test: {
      ...f.ports,
      probe: async () => {
        probed();
        await delay(30);
      },
    },
  });
  await entered;
  controller.abort();
  await assert.rejects(attempt, { name: "AbortError" });
  await noPublished(f.bin);
});

test("native probe cancellation terminates the staged child and timeout rejects it", async (t) => {
  const f = await fixture(t, {
    payload: await fs.readFile(process.execPath),
    tar: process.platform !== "win32",
  });
  delete f.ports.probe;
  const script = path.join(f.root, "wait.cjs");
  await fs.writeFile(script, "setInterval(() => {}, 1000)");
  const controller = new AbortController();
  let pid;
  const ports = {
    ...f.ports,
    probeArgs: [script],
    onProbeSpawn: (child) => {
      pid = child.pid;
      controller.abort();
    },
  };
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: agyPlatform(process.platform, process.arch, false),
      signal: controller.signal,
      _test: ports,
    }),
    { name: "AbortError" },
  );
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: agyPlatform(process.platform, process.arch, false),
      _test: { ...f.ports, probeArgs: [script], probeTimeoutMs: 50 },
    }),
    { code: "OAUTH_AGY_INSTALL_FAILED" },
  );
  await assert.rejects(fs.access(f.bin), { code: "ENOENT" });
});

test("Windows publication failure restores a file moved aside", async (t) => {
  const f = await fixture(t);
  const old = Buffer.from("existing executable");
  let first = true;
  const ports = {
    ...f.ports,
    probe: async () => {
      await fs.writeFile(f.bin, old);
    },
    rename: async (from, to) => {
      if (to === f.bin && !from.includes(".old-") && first) {
        first = false;
        throw Object.assign(new Error("simulated Windows rename failure"), { code: "EACCES" });
      }
      return fs.rename(from, to);
    },
  };
  await assert.rejects(ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: ports }), {
    code: "OAUTH_AGY_INSTALL_FAILED",
  });
  assert.deepEqual(await fs.readFile(f.bin), old);
  assert.deepEqual(
    (await fs.readdir(f.root)).filter(
      (name) => name.startsWith(".agy-") || name.startsWith(".old-"),
    ),
    [],
  );
});

test("cancellation while Windows rename completes removes the late publication", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: "windows_amd64",
      signal: controller.signal,
      _test: {
        ...f.ports,
        rename: async (from, to) => {
          await fs.rename(from, to);
          if (to === f.bin) controller.abort();
        },
      },
    }),
    { name: "AbortError" },
  );
  await noPublished(f.bin);
});

test("invalid native executable never publishes and returns a stable dependency code", async (t) => {
  const f = await fixture(t, { tar: process.platform !== "win32" });
  delete f.ports.probe;
  await assert.rejects(
    ensureManagedAgy({
      bin: f.bin,
      platform: agyPlatform(process.platform, process.arch, false),
      _test: f.ports,
    }),
    { code: "OAUTH_AGY_INSTALL_FAILED", message: "OAUTH_AGY_INSTALL_FAILED" },
  );
  await noPublished(f.bin);
});

async function childInstall(f) {
  const source = `import {ensureManagedAgy} from ${JSON.stringify(installerURL)}; await ensureManagedAgy({bin:process.argv[1],platform:'windows_amd64',_test:{fetch:(url,options)=>fetch(process.argv[2]+new URL(url).pathname,options),probe:async()=>{},lockPollMs:10}});`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, f.bin, f.origin], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  const result = once(child, "exit").then(([code]) => assert.equal(code, 0, errors));
  return { child, result };
}

test("independent processes serialize installation and reuse one published payload", async (t) => {
  const f = await fixture(t, { slow: true });
  const one = await childInstall(f);
  const two = await childInstall(f);
  t.after(() => {
    one.child.kill();
    two.child.kill();
  });
  await Promise.all([one.result, two.result]);
  assert.deepEqual(f.counts, { manifest: 1, payload: 1 });
});

test("recovers a dead process ticket but never takes a live ticket while waiting", async (t) => {
  const f = await fixture(t);
  const lock = f.bin + ".install-lock";
  await fs.mkdir(lock);
  const dead = spawn(process.execPath, ["-e", ""], { windowsHide: true });
  const deadPID = dead.pid;
  await once(dead, "exit");
  await fs.writeFile(path.join(lock, `${deadPID}-0-dead.json`), JSON.stringify({ ticket: 1 }));
  const live = path.join(lock, `${process.pid}-0-live.json`);
  await fs.writeFile(live, JSON.stringify({ ticket: 1 }));
  const controller = new AbortController();
  const attempt = ensureManagedAgy({
    bin: f.bin,
    platform: "windows_amd64",
    signal: controller.signal,
    _test: f.ports,
  });
  await delay(80);
  assert.equal(f.counts.manifest, 0);
  controller.abort();
  await assert.rejects(attempt, { name: "AbortError" });
  assert.deepEqual(await fs.readdir(lock), [path.basename(live)]);
  await fs.unlink(live);
  await ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports });
  assert.equal(f.counts.payload, 1);
});

test("dead owner recovery cleans only its staging and restores its interrupted Windows backup", async (t) => {
  const f = await fixture(t);
  const lock = f.bin + ".install-lock";
  await fs.mkdir(lock);
  const dead = spawn(process.execPath, ["-e", ""], { windowsHide: true });
  const pid = dead.pid;
  await once(dead, "exit");
  const tag = "11111111-1111-4111-8111-111111111111";
  const other = path.join(f.root, ".agy-download-22222222-2222-4222-8222-222222222222");
  await fs.writeFile(path.join(lock, `${pid}-0-${tag}.json`), JSON.stringify({ ticket: 1 }));
  await fs.writeFile(path.join(f.root, `.agy-download-${tag}`), "partial");
  await fs.writeFile(path.join(f.root, `.agy-stage-${tag}.exe`), "staged");
  await fs.writeFile(path.join(f.root, `.old-${tag}.exe`), "old executable", { mode: 0o700 });
  await fs.writeFile(other, "unrelated owner");
  await ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports });
  assert.equal(await fs.readFile(f.bin, "utf8"), "old executable");
  assert.equal(await fs.readFile(other, "utf8"), "unrelated owner");
  assert.equal(f.counts.manifest, 0);
  assert.deepEqual(
    (await fs.readdir(f.root)).sort(),
    [path.basename(other), path.basename(f.bin), path.basename(lock)].sort(),
  );
});

test("parent cleanup releases a terminated Worker ticket and its own partial payload", async (t) => {
  const f = await fixture(t, { slow: true });
  const source = `import {ensureManagedAgy} from ${JSON.stringify(installerURL)}; await ensureManagedAgy({bin:${JSON.stringify(f.bin)},platform:'windows_amd64',_test:{fetch:(url,options)=>fetch(${JSON.stringify(f.origin)}+new URL(url).pathname,options),probe:async()=>{},lockPollMs:10}});`;
  const worker = new Worker(source, { eval: true });
  worker.on("error", () => {});
  const id = worker.threadId;
  while (!f.counts.payload) await delay(5);
  await delay(20);
  await worker.terminate();
  await releaseManagedAgyLocks({ bin: f.bin, pid: process.pid, threadId: id });
  await noPublished(f.bin);
  assert.deepEqual(await fs.readdir(f.bin + ".install-lock"), []);
  await ensureManagedAgy({ bin: f.bin, platform: "windows_amd64", _test: f.ports });
  assert.equal(f.counts.payload, 2);
});
