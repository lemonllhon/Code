import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { prepareWindowsJobObject } from "@lcode/shared/node";
import { createManagedServiceProcesses } from "./adapters/managedServices.js";

const key = { environmentId: "d".repeat(32), serviceId: "preview", generation: 1 };
const config = {
  definitions: { preview: { portEnvironment: ["LCODE_WEB_PORT"] } },
  startupTimeoutMs: 2_000,
};
const listener = `const s=require('node:http').createServer((req,res)=>{if(req.url==='/stop')res.on('finish',()=>process.exit(0));res.end('fixture');});s.listen(Number(process.env.LCODE_WEB_PORT),'127.0.0.1',()=>{const url='http://127.0.0.1:'+s.address().port;console.log('Listening '+url);process.send?.({url});});`;
const bridge = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(listener)}],{stdio:['ignore','ignore','ignore','ipc'],detached:process.platform==='win32',windowsHide:true}).once('message',info=>process.send(info,()=>process.exit(0)));`;
const command = `require('node:fs').watch('.',(_,name)=>{if(name==='exit-root')process.exit(0);});require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(bridge)}],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true}).once('message',info=>console.log('Listening '+info.url));`;

test(
  "POSIX stop force-reclaims TERM-resistant descendants while another owner remains alive",
  {
    skip: process.platform === "win32",
    timeout: 20_000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-posix-service-force-"));
    const cwd = join(root, "owned");
    const sibling = join(root, "sibling");
    await Promise.all([mkdir(cwd), mkdir(sibling)]);
    const owner = createManagedServiceProcesses(config);
    const other = createManagedServiceProcesses(config);
    const resistant = command.replace(
      JSON.stringify(bridge),
      JSON.stringify(
        bridge.replace(
          JSON.stringify(listener),
          JSON.stringify(`process.on('SIGTERM',()=>{});${listener}`),
        ),
      ),
    );
    let ownedUrl: string | undefined;
    let otherUrl: string | undefined;
    try {
      const a = await owner.start({ ...key, cwd, argv: [process.execPath, "-e", resistant] });
      const b = await other.start({
        ...key,
        cwd: sibling,
        argv: [process.execPath, "-e", listener],
      });
      ownedUrl = a.urls[0]!;
      otherUrl = b.urls[0]!;
      assert.ok(await owner.stop(key));
      await waitForClosed(ownedUrl, t.signal);
      assert.equal(await (await fetch(otherUrl)).text(), "fixture");
      await rm(cwd, { recursive: true });
    } finally {
      if (ownedUrl) await fetch(`${ownedUrl}/stop`).catch(() => undefined);
      if (otherUrl) await fetch(`${otherUrl}/stop`).catch(() => undefined);
      await Promise.all([owner.disposeAndWait(), other.disposeAndWait()]);
      await rm(root, { recursive: true, force: true });
    }
  },
);

async function waitForClosed(url: string, signal: AbortSignal) {
  while (true) {
    signal.throwIfAborted();
    try {
      await (await fetch(url, { signal: AbortSignal.timeout(500) })).arrayBuffer();
    } catch (error) {
      // 超时或连接中断都不构成退出证明；必须观察到端口明确拒绝新连接。
      if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") return;
    }
    await delay(25, undefined, { signal });
  }
}

test(
  "managed root exit settles a listener after its intermediate parent has exited",
  {
    timeout: 20_000,
  },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "lcode-managed-root-exit-"));
    const owner = createManagedServiceProcesses({ ...config, stopTimeoutMs: 1_500 });
    const exited = Promise.withResolvers<void>();
    owner.onExit!(key, async () => exited.resolve());
    let url: string | undefined;
    try {
      const handle = await owner.start({ ...key, cwd, argv: [process.execPath, "-e", command] });
      url = handle.urls[0]!;
      await writeFile(join(cwd, "exit-root"), "exit");
      await waitForClosed(url, AbortSignal.any([t.signal, AbortSignal.timeout(5_000)]));
      await exited.promise;
      assert.ok(await owner.stop(key));
      await rm(cwd, { recursive: true });
    } finally {
      if (url) await fetch(`${url}/stop`).catch(() => undefined);
      await owner.disposeAndWait();
      await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

test(
  "Host hard exit reclaims the managed service group and its disconnected listener",
  {
    timeout: 20_000,
  },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "lcode-managed-host-exit-"));
    const worker = join(cwd, "host.mjs");
    const moduleUrl = new URL("./adapters/managedServices.ts", import.meta.url).href;
    await writeFile(
      worker,
      `import {createManagedServiceProcesses} from ${JSON.stringify(moduleUrl)};
console.log('fixture Host ready');
const owner=createManagedServiceProcesses(${JSON.stringify(config)});
const handle=await owner.start(${JSON.stringify({ ...key, cwd, argv: [process.execPath, "-e", command] })});
process.send(handle);`,
    );
    const host = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), worker], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    host.stdout!.resume();
    let stderr = "";
    host.stderr!.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2_000);
    });
    let url: string | undefined;
    try {
      const [handle] = (await Promise.race([
        once(host, "message", { signal: t.signal }),
        once(host, "exit").then(([code]) => {
          throw new Error(`Fixture Host exited ${code}: ${stderr}`);
        }),
      ])) as [{ urls: string[]; pid: number }];
      url = handle.urls[0]!;
      const closed = once(host, "exit");
      host.kill("SIGKILL");
      await closed;
      await waitForClosed(url, AbortSignal.any([t.signal, AbortSignal.timeout(5_000)]));
      await rm(cwd, { recursive: true });
    } finally {
      if (url) await fetch(`${url}/stop`).catch(() => undefined);
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
      // 红灯通过夹具自己的退出入口收尾，不向可能复用的裸 PID 发信号。
      await writeFile(join(cwd, "exit-root"), "exit").catch(() => undefined);
      await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

test(
  "Windows Job preparation failure never starts a managed command",
  {
    skip: process.platform !== "win32",
  },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lcode-managed-job-admission-"));
    const owner = createManagedServiceProcesses({
      ...config,
      prepareWindowsJob: async () => {
        throw new Error("fixture native ownership unavailable");
      },
    });
    try {
      await assert.rejects(
        owner.start({ ...key, cwd, argv: [process.execPath, "-e", command] }),
        /startup/,
      );
      assert.ok(await owner.stop(key));
    } finally {
      await owner.disposeAndWait();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test(
  "Windows Job observation failure preserves ownership and never publishes an exit proof",
  {
    skip: process.platform !== "win32",
    timeout: 15_000,
  },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lcode-managed-job-proof-"));
    let unavailable = false;
    let closes = 0;
    let exits = 0;
    const owner = createManagedServiceProcesses({
      ...config,
      prepareWindowsJob: async () => {
        const job = await prepareWindowsJobObject();
        return {
          ...job,
          activeCount() {
            if (unavailable) throw new Error("fixture job observation unavailable");
            return job.activeCount();
          },
          close() {
            closes++;
            job.close();
          },
        };
      },
    });
    owner.onExit!(key, async () => {
      exits++;
    });
    try {
      await owner.start({ ...key, cwd, argv: [process.execPath, "-e", listener] });
      unavailable = true;
      assert.equal(await owner.stop(key), undefined);
      assert.equal(exits, 0);
      assert.equal(closes, 0);
      unavailable = false;
      assert.ok(await owner.stop(key));
      assert.equal(exits, 1);
      assert.equal(closes, 1);
    } finally {
      unavailable = false;
      await owner.disposeAndWait();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
