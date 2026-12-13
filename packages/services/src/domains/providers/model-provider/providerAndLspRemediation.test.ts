import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { terminateNodeProcessTree } from "@lcode/provider-node";
import type { AppSettings } from "@lcode/shared";
import { createCuaPipSessionService } from "#src/domains/desktop-integration/cua-permission-broker/cuaPipSessionService.js";
import { createLspSettings } from "#src/domains/settings/app-settings/lspSettings.js";
import { LspInstallError, verifiedFile } from "#src/domains/settings/app-settings/lspDownloads.js";
import { ProviderAccountDriverCleanup } from "./providerAccountDriverCleanup.js";
import { createQuotaProbeLimiter } from "./providerAccountQuotaContext.js";

test("verifiedFile aborts stalled HTTP streams via stallTimeoutMs without waiting 15 minutes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-lsp-stall-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const payload = Buffer.from("verified-lsp-archive-bytes", "utf8");
  const hash = createHash("sha256").update(payload).digest("hex");
  let releaseStall = () => {};

  const server = createServer((req, res) => {
    if (req.url === "/stalled") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.write(payload.subarray(0, 4));
      releaseStall = () => res.destroy();
      return;
    }
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(payload);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    releaseStall();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const port = (server.address() as AddressInfo).port;
  await assert.rejects(
    verifiedFile(
      join(dir, "stalled.bin"),
      { url: `http://127.0.0.1:${port}/stalled`, hash },
      undefined,
      { stallTimeoutMs: 40 },
    ),
    (err: unknown) => err instanceof LspInstallError && err.reason === "network",
  );

  await verifiedFile(join(dir, "ok.bin"), { url: `http://127.0.0.1:${port}/ok`, hash }, undefined, {
    stallTimeoutMs: 2_000,
  });
});

test("createLspSettings coalesces concurrent getLspSettings worker inspections per root", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lcode-lsp-coalesce-"));
  const prev = process.env.LCODE_DATA_BASE_DIR;
  process.env.LCODE_DATA_BASE_DIR = home;
  t.after(async () => {
    if (prev === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = prev;
    await rm(home, { recursive: true, force: true });
  });

  const workspacePath = join(home, "repo");
  await mkdir(workspacePath, { recursive: true });
  const root = await realpath(workspacePath);
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let inspectCount = 0;

  const settings: AppSettings = {
    locale: "en-US",
    recentProjects: [workspacePath],
    localProjects: [],
  };
  const owner = createLspSettings(
    async () => settings,
    async () => {
      inspectCount += 1;
      entered.resolve();
      await gate.promise;
      return {
        root,
        trusted: false,
        enabled: false,
        source: "automatic",
        servers: [],
      };
    },
  );
  t.after(() => owner.dispose());

  const first = owner.getLspSettings({ workspacePath });
  const second = owner.getLspSettings({ workspacePath });
  const third = owner.getLspSettings({ workspacePath });
  await entered.promise;
  // Let sibling calls finish their local fs stat/config read while the single worker flight is open.
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  gate.resolve();
  const [a, b, c] = await Promise.all([first, second, third]);
  assert.equal(inspectCount, 1);
  assert.equal(a.root, root);
  assert.equal(b.root, root);
  assert.equal(c.root, root);
});

test("ProviderAccountDriverCleanup treats physically terminated worker retirement as reclaimed while retaining pending credential failures", async () => {
  const cleanup = new ProviderAccountDriverCleanup();
  const forcedTerminatedDriver = {
    methods: async () => [],
    authorize: async () => {
      throw new Error("unused");
    },
    models: async () => [],
    fetch: async () => new Response(),
    dispose: async () => {
      throw new AggregateError(
        [new Error("Provider worker cleanup required forced termination")],
        "Provider driver resource cleanup failed",
      );
    },
  };

  await cleanup.retireInBackground(forcedTerminatedDriver, "idle-timeout");
  await assert.doesNotReject(() => cleanup.close([]));

  const leakedCredentialDriver = {
    ...forcedTerminatedDriver,
    dispose: async () => {
      throw new AggregateError(
        [new Error("Provider credential cleanup remains pending after worker exit")],
        "Provider driver resource cleanup failed",
      );
    },
  };
  await cleanup.retireInBackground(leakedCredentialDriver, "idle-timeout");
  await assert.rejects(() => cleanup.close([]), /Provider account resource cleanup failed/);
});

test("createQuotaProbeLimiter caps concurrent probes to 4 and cancels queued waiters cleanly", async () => {
  const runProbe = createQuotaProbeLimiter(4);
  let inFlight = 0;
  let maxObserved = 0;
  const gates = Array.from({ length: 8 }, () => Promise.withResolvers<void>());
  const sixthController = new AbortController();

  const tasks = gates.map((gate, idx) =>
    runProbe(idx === 5 ? sixthController.signal : new AbortController().signal, async () => {
      inFlight += 1;
      maxObserved = Math.max(maxObserved, inFlight);
      try {
        await gate.promise;
        return idx;
      } finally {
        inFlight -= 1;
      }
    }),
  );

  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(inFlight, 4);
  sixthController.abort();
  await assert.rejects(tasks[5]!, { name: "AbortError" });

  for (const gate of gates) gate.resolve();
  const settled = await Promise.allSettled(tasks);
  assert.equal(maxObserved, 4);
  assert.equal(settled.filter((item) => item.status === "fulfilled").length, 7);
});

test("POSIX terminateNodeProcessTree does not spawn ps when pgrep returns exit code 1 with empty stderr", async () => {
  const live = new Set([880001]);
  const spawnedCommands: string[] = [];
  await terminateNodeProcessTree(880001, {
    platform: "darwin",
    kill: ((pid: number, signal: string | number) => {
      if (!live.has(pid)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      if (signal !== 0) live.delete(pid);
      return true;
    }) as typeof process.kill,
    execFile: async (file) => {
      spawnedCommands.push(file);
      return { status: 1, stdout: "", stderr: "" };
    },
  });
  assert.deepEqual(spawnedCommands, ["pgrep"]);
});

test("cuaPipSessionService skips 30s polling on null helper credentials and omits duplicate scope prefix", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const logs: Array<{ level: string; message: string }> = [];
  const service = createCuaPipSessionService({
    enabled: true,
    resolveCredentials: async () => null,
    logger: {
      debug: (_err, message) => logs.push({ level: "debug", message: String(message ?? "") }),
      info: (_err, message) => logs.push({ level: "info", message: String(message ?? "") }),
      warn: (_err, message) => logs.push({ level: "warn", message: String(message ?? "") }),
      error: (_err, message) => logs.push({ level: "error", message: String(message ?? "") }),
    },
  });
  t.after(() => service.dispose());

  await service.publishLifecycle({
    kind: "turn-started",
    sessionId: "sess-normal",
    turnId: "turn-1",
    sequenceNumber: 1,
  });
  t.mock.timers.tick(35_000);
  await Promise.resolve();

  assert.equal(
    logs.some((entry) => entry.level === "warn"),
    false,
    "no reconnect snapshot expired warning when CUA helper is inactive (null)",
  );
  assert.equal(
    logs.some((entry) => entry.message.includes("[cua-pip-session]")),
    false,
    "messages do not embed duplicate [cua-pip-session] tag",
  );
});
