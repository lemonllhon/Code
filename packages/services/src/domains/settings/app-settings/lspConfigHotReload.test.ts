import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Emitter } from "@lcode/rpc";
import type { AppSettings } from "@lcode/shared";
import { getUserCliConfigPath } from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import { createLspSettings } from "./lspSettings.js";

function withEnvIsolation(home: string) {
  const keys = ["LCODE_DATA_BASE_DIR", "LCODE_HOME", "HOME", "USERPROFILE"] as const;
  const saved = new Map<string, string | undefined>(keys.map((k) => [k, process.env[k]]));
  process.env.LCODE_DATA_BASE_DIR = home;
  process.env.LCODE_HOME = join(home, ".lcode");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function waitForCondition(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Condition not met within ${timeoutMs}ms`));
      }
    }, 20);
  });
}

test("getUserCliConfigPath isolates under LCODE_DATA_BASE_DIR even when LCODE_HOME differs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-config-isolation-"));
  const fakeOther = join(dir, "other-lcode-home");
  const restore = withEnvIsolation(dir);
  try {
    process.env.LCODE_HOME = fakeOther;
    const resolved = getUserCliConfigPath();
    assert.ok(
      resolved.startsWith(dir),
      `config path must stay inside LCODE_DATA_BASE_DIR (${dir}), got ${resolved}`,
    );
    assert.ok(!resolved.startsWith(fakeOther), "LCODE_HOME must not redirect CLI config path");
  } finally {
    restore();
    await rm(dir, { recursive: true, force: true });
  }
});

test("external config.json edits hot-reload status, invalidate probes, and deduplicate self-writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-lsp-hot-reload-"));
  const home = await realpath(dir);
  const workspace = join(home, "workspace");
  await mkdir(workspace, { recursive: true });
  const restore = withEnvIsolation(home);
  const configPath = getUserCliConfigPath();
  assert.ok(configPath.startsWith(home), `refusing to touch non-isolated config: ${configPath}`);
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify({ lsp: { enabled: true, trustedRoots: [workspace] } }),
    "utf8",
  );

  const settings: AppSettings = {
    locale: "en-US",
    recentProjects: [workspace],
    localProjects: [],
  };
  const connChanged = new Emitter<void>();
  let notifyConfigCalls = 0;
  let inspectCalls = 0;
  let releaseFirstInspect: (() => void) | undefined;

  const service = createLspSettings(
    async () => settings,
    async (root) => {
      const call = ++inspectCalls;
      if (call === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstInspect = resolve;
        });
      }
      return {
        root,
        trusted: true,
        enabled: true,
        source: "automatic",
        servers: [{ id: "typescript", status: "available", switchedOff: false }],
      };
    },
    undefined,
    undefined,
    {
      roots: () => [],
      onDidChange: connChanged.event,
      notifyConfigChanged: () => {
        notifyConfigCalls++;
      },
    },
  );

  let dynamicChanges = 0;
  const sub = service.onDynamicLspWorkspaceStatusesChanged()(() => {
    dynamicChanges++;
  });

  try {
    const initial = await service.getLspWorkspaceStatuses({ workspacePaths: [workspace] });
    assert.equal(initial[0]?.trusted, true);
    const rev1 = initial[0]?.configRevision;
    assert.ok(rev1, "getLspWorkspaceStatuses must expose configRevision");

    // 1. Self-write via updateLspSettings: fires once synchronously, watcher must NOT echo a 2nd event.
    await service.updateLspSettings({
      workspacePath: workspace,
      root: workspace,
      kind: "reload",
    });
    assert.equal(dynamicChanges, 1);
    assert.equal(notifyConfigCalls, 1);
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(dynamicChanges, 1, "self-write must not produce duplicate watcher echo");
    assert.equal(notifyConfigCalls, 1, "self-write must not duplicate CLI reload notifications");

    const afterSelfWrite = await service.getLspWorkspaceStatuses({ workspacePaths: [workspace] });
    const rev2 = afterSelfWrite[0]?.configRevision;
    assert.ok(rev2 && rev2 !== rev1, "reload token must advance configRevision");

    // 2. Start an in-flight probe, then simulate an external write revoking trust from disk.
    const inFlightRead = service.getLspSettings({ workspacePath: workspace });
    await waitForCondition(() => releaseFirstInspect !== undefined);

    await writeFile(
      configPath,
      JSON.stringify({ lsp: { enabled: true, trustedRoots: [] } }),
      "utf8",
    );
    const duringDebounce = await service.getLspWorkspaceStatuses({ workspacePaths: [workspace] });
    assert.equal(duringDebounce[0]?.trusted, false);
    await waitForCondition(() => dynamicChanges >= 2 && notifyConfigCalls >= 2);

    releaseFirstInspect!();
    const staleSnapshot = await inFlightRead;
    assert.equal(
      staleSnapshot.servers,
      null,
      "in-flight probe started before external config edit must be invalidated",
    );
    assert.equal(staleSnapshot.trusted, false);

    const afterExternal = await service.getLspWorkspaceStatuses({ workspacePaths: [workspace] });
    assert.equal(afterExternal[0]?.trusted, false);
    assert.notEqual(afterExternal[0]?.configRevision, rev2);

    // 3. Corrupt JSON externally then recover valid JSON: watcher must recover cleanly.
    const countBeforeCorrupt = dynamicChanges;
    await writeFile(configPath, "{broken-json", "utf8");
    await waitForCondition(() => dynamicChanges > countBeforeCorrupt);

    const countBeforeRestore = dynamicChanges;
    await writeFile(
      configPath,
      JSON.stringify({ lsp: { enabled: true, trustedRoots: [workspace] } }),
      "utf8",
    );
    await waitForCondition(() => dynamicChanges > countBeforeRestore);
    const restored = await service.getLspWorkspaceStatuses({ workspacePaths: [workspace] });
    assert.equal(restored[0]?.trusted, true);
  } finally {
    sub.dispose();
    connChanged.dispose();
    await service.dispose();
    restore();
    await rm(dir, { recursive: true, force: true });
  }
});

test("external single-root revocation cancels only the revoked root dependency job", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-lsp-ext-revoke-"));
  const home = await realpath(dir);
  const rootA = join(home, "proj-a");
  const rootB = join(home, "proj-b");
  await mkdir(rootA, { recursive: true });
  await mkdir(rootB, { recursive: true });
  await writeFile(join(rootA, "Cargo.toml"), '[package]\nname = "a"\nversion = "0.1.0"\n', "utf8");
  await writeFile(join(rootA, "Cargo.lock"), "version = 3\n", "utf8");
  await writeFile(join(rootB, "Cargo.toml"), '[package]\nname = "b"\nversion = "0.1.0"\n', "utf8");
  await writeFile(join(rootB, "Cargo.lock"), "version = 3\n", "utf8");

  const restore = withEnvIsolation(home);
  const configPath = getUserCliConfigPath();
  assert.ok(configPath.startsWith(home));
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify({
      lsp: { enabled: true, trustedRoots: [rootA, rootB] },
      lspAutoFetchDependencies: true,
    }),
    "utf8",
  );

  const settings: AppSettings = {
    locale: "en-US",
    recentProjects: [rootA, rootB],
    localProjects: [],
  };
  const connChanged = new Emitter<void>();
  let abortedA = false;
  let startedA = false;
  let startedB = false;
  let releaseB: (() => void) | undefined;
  let reloadedNotifications = 0;

  const service = createLspSettings(
    async () => settings,
    async () => null,
    undefined,
    async (root) => {
      return async (_manifest, offline, signal) => {
        if (root === rootA) {
          startedA = true;
          return new Promise((resolve) => {
            signal?.addEventListener(
              "abort",
              () => {
                abortedA = true;
                resolve("aborted");
              },
              { once: true },
            );
          });
        }
        startedB = true;
        if (offline) {
          await new Promise<void>((resolve) => {
            releaseB = resolve;
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return signal?.aborted ? "aborted" : "failed";
        }
        return "ok";
      };
    },
    {
      roots: () => [],
      onDidChange: connChanged.event,
      notifyConfigChanged: () => {
        reloadedNotifications++;
      },
    },
  );

  try {
    // Prime watcher and start dependency jobs on both roots (serial runner starts rootA first).
    await service.getLspWorkspaceStatuses({ workspacePaths: [rootA, rootB] });
    await service.notifyLspWorkspaceActivated({ workspacePath: rootA });
    await service.notifyLspWorkspaceActivated({ workspacePath: rootB });
    await waitForCondition(() => startedA);

    // Externally revoke rootA while keeping rootB trusted & autoFetch enabled.
    await writeFile(
      configPath,
      JSON.stringify({
        lsp: { enabled: true, trustedRoots: [rootB] },
        lspAutoFetchDependencies: true,
      }),
      "utf8",
    );

    const snapshot = await service.getLspSettings({ workspacePath: rootA });
    assert.equal(snapshot.trusted, false);
    // rootA must be aborted, allowing rootB to proceed and complete dependency fetch.
    await waitForCondition(() => abortedA && startedB && releaseB !== undefined);
    const statusMid = await service.getLspWorkspaceStatuses({ workspacePaths: [rootA, rootB] });
    assert.equal(statusMid[0]?.trusted, false);
    assert.equal(statusMid[0]?.dependencyStatus, undefined);
    assert.equal(statusMid[1]?.trusted, true);
    assert.equal(statusMid[1]?.dependencyStatus, "checking");

    const notificationsBeforeBComplete = reloadedNotifications;
    releaseB!();
    await waitForCondition(() => reloadedNotifications > notificationsBeforeBComplete);
    const statusDone = await service.getLspWorkspaceStatuses({ workspacePaths: [rootB] });
    assert.equal(statusDone[0]?.dependencyStatus, "ready");
    // Ensure reload token write from dependency completion does not bounce as an external echo.
    const countAfterReload = reloadedNotifications;
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(reloadedNotifications, countAfterReload);
  } finally {
    connChanged.dispose();
    await service.dispose();
    restore();
    await rm(dir, { recursive: true, force: true });
  }
});
