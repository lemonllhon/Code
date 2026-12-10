import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { createRuntimeEnvironmentStore } from "./adapters/store.js";
import { createDeclarationReader } from "./adapters/declarationsReader.js";
import { declarationDigest, hostPlatform } from "./app/manifest.js";
import { managedCommandEnvironment } from "./app/commandEnvironment.js";
import { createRuntimeEnvironmentHost } from "./node.js";

test("native pnpm precedes the Node installation's Corepack shim", async () => {
  const node = join(tmpdir(), "node", process.platform === "win32" ? "node.exe" : "node");
  const pnpm = join(tmpdir(), "native-pnpm", process.platform === "win32" ? "pnpm.exe" : "pnpm");
  const env = await managedCommandEnvironment({ node, pnpm }, "test");
  const path = env[process.platform === "win32" ? "Path" : "PATH"];
  assert.deepEqual(path?.split(delimiter).slice(0, 2), [dirname(pnpm), dirname(node)]);
});

test("two existing managed worktrees run bare script pnpm with their own Node and global npm prefix", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode shell "));
  const host = createRuntimeEnvironmentHost(root);
  const store = createRuntimeEnvironmentStore(root);
  try {
    for (const label of ["a", "b"]) {
      const id = label.repeat(32);
      const workspacePath = join(root, label);
      await mkdir(workspacePath);
      const pnpm = join(workspacePath, "pnpm.cjs");
      await writeFile(
        pnpm,
        "console.log(JSON.stringify([process.argv[1],process.argv[2],process.env.npm_config_prefix]));process.exitCode=17;",
      );
      const createdAt = new Date().toISOString();
      await store.saveManifest(id, 1, {
        schemaVersion: 1,
        backendVersion: "fixed",
        os: hostPlatform(),
        arch: "x64",
        declarationDigest: declarationDigest(await createDeclarationReader().read(workspacePath)),
        manifestDigest: "test",
        installStrategy: "frozen",
        createdAt,
        tools: Object.entries({ node: process.execPath, pnpm }).map(([key, toolPath]) => ({
          key,
          toolPath,
          version: "1.0.0",
          source: "project-declaration",
        })),
        resources: {
          cache: workspacePath,
          data: workspacePath,
          temp: workspacePath,
          logs: workspacePath,
          packageStore: root,
        },
      });
      await store.saveEnvironment({
        environmentId: id,
        scope: { workspacePath },
        purpose: "worktree",
        status: "ready",
        currentRevision: 1,
        createdAt,
        updatedAt: createdAt,
      });
      const context = await host.service.resolveContext({
        environmentId: id,
        workspacePath,
        consumer: "terminal",
      });
      const env = {
        ...context.envOverlay.set,
        SystemRoot: process.env.SystemRoot,
        PATHEXT: process.env.PATHEXT,
      };
      const command = 'pnpm "hello world"';
      const run =
        process.platform === "win32"
          ? spawnSync(process.env.ComSpec!, ["/d", "/c", command], {
              cwd: root,
              env,
              encoding: "utf8",
              windowsVerbatimArguments: true,
            })
          : spawnSync("/bin/sh", ["-c", command], { cwd: root, env, encoding: "utf8" });
      assert.equal(run.status, 17, run.stderr);
      assert.deepEqual(JSON.parse(run.stdout), [
        pnpm,
        "hello world",
        join(workspacePath, "global"),
      ]);
    }
  } finally {
    await host.disposeAndWait();
    await rm(root, { recursive: true, force: true });
  }
});
