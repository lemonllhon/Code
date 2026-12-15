import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { childEnvironment } from "./server.js";

const run = promisify(execFile);

test("gopls ignores persisted -mod=mod and does not add missing requirements", async (t) => {
  const server = (await bundledServers(process.env)).find((entry) => entry.id === "gopls");
  if (!server) return t.skip("Missing bundled gopls or Go toolchain");
  const dir = await mkdtemp(join(tmpdir(), "lcode-go-mode-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(dir, "project");
  const home = join(dir, "home");
  const config =
    process.platform === "darwin" ? join(home, "Library", "Application Support") : home;
  // Go 的本地遥测文件可能在 Windows 上仍被后台子进程映射。仅在夹具自己的配置目录禁用。
  await mkdir(join(config, "go", "telemetry"), { recursive: true });
  await writeFile(join(config, "go", "telemetry", "mode"), "off\n");
  const file = join(config, "go", "env");
  const flags = "-mod=mod";
  await writeFile(file, `GOFLAGS=${flags}\n`);
  const profile = { HOME: home, APPDATA: home, XDG_CONFIG_HOME: home };
  const isolated = { ...server, environment: { ...server.environment, ...profile } };
  const env = childEnvironment(isolated);
  const readFlags = async (env: NodeJS.ProcessEnv) =>
    (await run("go", ["env", "GOFLAGS"], { cwd: dir, windowsHide: true, env })).stdout.trim();
  assert.equal(await readFlags(childEnvironment({ ...server, environment: profile })), flags);
  assert.equal(await readFlags(env), "");
  assert.equal(env.GOPROXY, "off");
  assert.equal(env.GOTOOLCHAIN, "local");

  await mkdir(join(root, "foo"), { recursive: true });
  const mod = "module example.test/app\n\ngo 1.22\n\nreplace example.test/foo => ./foo\n";
  await writeFile(join(root, "go.mod"), mod);
  await writeFile(join(root, "foo", "go.mod"), "module example.test/foo\n\ngo 1.22\n");
  await writeFile(join(root, "foo", "foo.go"), "package foo\n\nvar Value int\n");
  await writeFile(
    join(root, "app.go"),
    'package app\n\nimport "example.test/foo"\n\nvar Check int = foo.Value\n',
  );
  const manager = createLspManager([isolated]);
  try {
    const result = await manager.query({
      workspaceRoot: root,
      filePath: "app.go",
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
    assert.ok(
      result.diagnostics?.some((item) => item.code === "BrokenImport"),
      JSON.stringify(result),
    );
    assert.equal(result.status, "partial");
    assert.ok(result.reasons?.includes("workspace_incomplete"));
  } finally {
    await manager.close();
  }
  assert.equal(await readFile(join(root, "go.mod"), "utf8"), mod);
  assert.equal(await readFile(file, "utf8"), `GOFLAGS=${flags}\n`);
});
