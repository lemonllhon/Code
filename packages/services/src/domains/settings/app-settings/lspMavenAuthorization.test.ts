import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withFileLock } from "@lcode/shared/node";
import { getUserCliConfigPath } from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";
import { checkDependencyProjects } from "./lspDependencyRunner.js";
import { mavenProjectVersion, prepareMaven } from "./lspMaven.js";
import { createLspSettings } from "./lspSettings.js";

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "lcode-maven-authorization-")));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(home, "workspace");
  await mkdir(root);
  const pom = join(root, "pom.xml");
  await writeFile(
    pom,
    "<project><modelVersion>4.0.0</modelVersion><groupId>org.example</groupId><artifactId>demo</artifactId><version>1.0</version></project>",
  );
  return { home, root, pom };
}

test("legacy auto-fetch allows only Cargo until the user disables and confirms again", async (t) => {
  const { home, root } = await fixture(t);
  await writeFile(join(root, "Cargo.toml"), "[package]");
  await writeFile(join(root, "Cargo.lock"), "version = 3");
  const previousDataBaseDir = process.env.LCODE_DATA_BASE_DIR;
  const previousLcodeHome = process.env.LCODE_HOME;
  // 根因：getUserCliConfigPath() 优先读取 LCODE_DATA_BASE_DIR（不读 LCODE_HOME），
  // 仅设 LCODE_HOME 会直接覆写宿主机真实 ~/.lcode/cli/config.json 并清空用户的 trustedRoots。
  process.env.LCODE_DATA_BASE_DIR = home;
  process.env.LCODE_HOME = join(home, ".lcode");
  const calls: string[] = [];
  const service = createLspSettings(
    async () => ({ recentProjects: [root], localProjects: [] }) as never,
    async () => null,
    undefined,
    async () => async () => {
      calls.push("cargo");
      return "ok";
    },
    undefined,
    async () => async () => {
      calls.push("maven");
      return "ok";
    },
  );
  try {
    const path = getUserCliConfigPath();
    assert.ok(path.startsWith(home), `test config path must stay inside temp home: ${path}`);
    const target = { workspacePath: root };
    const change = { ...target, root, kind: "autoFetchDependencies" } as const;
    const ready = () =>
      t.waitFor(async () => {
        const snapshot = await service.getLspSettings(target);
        assert.equal(snapshot.autoFetchDependencies, true);
        assert.equal(snapshot.dependencyStatus, "ready");
      });
    await updateConfigDocument(path, () => ({
      lspAutoFetchDependencies: true,
      lsp: { enabled: true, trustedRoots: [root] },
    }));
    await service.notifyLspWorkspaceActivated(target);
    await ready();
    assert.deepEqual(calls, ["cargo"]);
    assert.equal((await readConfigDocument(path)).lspMavenAutoFetchConfirmed, undefined);

    await service.updateLspSettings({ ...change, value: false });
    await service.updateLspSettings({ ...change, value: true, confirmed: true });
    await ready();
    assert.deepEqual(calls, ["cargo", "cargo", "maven"]);
    assert.equal((await readConfigDocument(path)).lspMavenAutoFetchConfirmed, true);
    await service.updateLspSettings({ ...change, value: false });
    assert.equal((await readConfigDocument(path)).lspMavenAutoFetchConfirmed, undefined);
  } finally {
    await service.dispose();
    if (previousDataBaseDir === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previousDataBaseDir;
    if (previousLcodeHome === undefined) delete process.env.LCODE_HOME;
    else process.env.LCODE_HOME = previousLcodeHome;
  }
});

for (const [scenario, pauseAt] of [
  ["revoke during offline preparation", 0],
  ["revoke during preparation", 0],
  ["cancel during preparation", 0],
  ["revoke during go-offline", 1],
  ["change POM during first plugin", 2],
  ["allow all", 3],
] as const) {
  test(`Maven spawn authorization: ${scenario}`, { timeout: 30_000 }, async (t) => {
    const { root, home, pom } = await fixture(t);
    const path = join(home, "config.json");
    const packsRoot = join(home, "packs");
    const jdk = join(home, "jdk");
    const maven = join(home, "maven");
    const repo = join(home, ".m2", "repository");
    for (const dir of [join(jdk, "bin"), join(maven, "bin"), join(maven, "boot"), repo]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(jdk, "release"), 'JAVA_VERSION="21.0.5"');
    await writeFile(join(jdk, "bin", process.platform === "win32" ? "java.exe" : "java"), "", {
      mode: 0o755,
    });
    await writeFile(join(maven, "bin", "m2.conf"), "main");
    await writeFile(join(maven, "boot", "plexus-classworlds-2.8.0.jar"), "jar");
    const env = { JAVA_HOME: jdk, M2_HOME: maven, HOME: home, USERPROFILE: home };
    const offline = scenario === "revoke during offline preparation";
    if (offline) {
      for (const plugin of ["dependency", "compiler", "resources"]) {
        const name = `maven-${plugin}-plugin`;
        const dir = join(repo, "org/apache/maven/plugins", name, "3.8.1");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, `${name}-3.8.1.jar`), "jar");
      }
    }
    const project = await mavenProjectVersion(root, "pom.xml");
    assert.ok(project);
    await updateConfigDocument(path, () => ({ allowed: true }));
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    t.signal.addEventListener("abort", () => resume.resolve(), { once: true });
    const controller = new AbortController();
    const commands: string[][] = [];
    const lockProbes: Promise<unknown>[] = [];
    const spawn = t.mock.method(childProcess, "spawn", (_cmd: string, args: string[]) => {
      const child = new EventEmitter();
      // 同一异步调用链不能重入配置锁。若先解锁再启动，这里的探针会成功。
      lockProbes.push(withFileLock(path, async () => true).catch((error: unknown) => error));
      commands.push(args);
      if (commands.length === pauseAt) paused.resolve();
      const exit = commands.length === pauseAt ? resume.promise : Promise.resolve();
      void exit.then(() => child.emit("exit", 0));
      return child;
    });
    syncBuiltinESMExports();
    t.after(() => {
      spawn.mock.restore();
      syncBuiltinESMExports();
    });

    const result = checkDependencyProjects(
      {
        path,
        root,
        packsRoot,
        workspaceKeys: [root],
        allowed: async (doc) => ({ rust: false, java: doc.allowed === true }),
      },
      { controller },
      [project],
      async () => undefined,
      async () => {
        const run = await prepareMaven(root, packsRoot, env);
        assert.ok(run);
        return async (...args) => {
          if (args[1] === offline && pauseAt === 0) {
            paused.resolve();
            await resume.promise;
          }
          return run(...args);
        };
      },
    );
    try {
      await Promise.race([paused.promise, result.then(() => assert.fail("did not reach barrier"))]);
      // 子进程退出前必须允许配置写入；旧检查不能把这次授权带到下一条命令。
      if (scenario === "cancel during preparation") controller.abort();
      else if (pauseAt === 2) await writeFile(pom, "<project/>");
      else await updateConfigDocument(path, () => ({ allowed: pauseAt === 3 }));
    } finally {
      resume.resolve();
      await result;
    }
    for (const probe of await Promise.all(lockProbes)) {
      assert.ok(probe instanceof Error, "spawn must run under the config lock");
    }
    assert.equal(commands.length, pauseAt);
    assert.equal(await result, pauseAt === 3);
    assert.equal(Boolean((await readConfigDocument(path)).lspReloadToken), pauseAt === 3);
    if (pauseAt > 0) {
      const first = commands[0]!;
      assert.ok(first.includes("-f"));
      assert.notEqual(first[first.indexOf("-f") + 1], pom);
      for (const args of commands) assert.ok(args.includes(`-Dmaven.repo.local=${repo}`));
    }
  });
}
