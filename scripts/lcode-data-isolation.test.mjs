import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  discoverWorkspaceHookConfigPaths,
  readWorkspaceHookProjectSources,
} from "../packages/shared/src/domains/extensions/workspace-hook-config.ts";

const runFile = promisify(execFile);

test("Desktop, CLI and Server entrypoints do not invoke cross-brand directory migration", async () => {
  const startupFiles = [
    "packages/desktop/src/main/lifecycle/desktopEarlyDataBaseDirBootstrap.ts",
    "packages/desktop/src/main/lifecycle/desktopDataBaseDirBootstrap.ts",
    "packages/desktop/src/main/index.ts",
    "apps/lcode-cli/packages/cli/src/main.ts",
    "packages/server/src/entry-http.ts",
    "packages/server/src/entry-stdio.ts",
  ];
  await Promise.all(
    startupFiles.map(async (file) => {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      assert.doesNotMatch(
        source,
        /\b(?:migrateHomeBrandDataRootSync|migrateWorkspaceBrandDirsSync|migrateDesktopIdentityDataSync|migrateDirCopyStyleSync)\b/u,
        file,
      );
    }),
  );
});

test("CLI startup leaves ZCode home and workspace data in place", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lcode-cli-data-isolation-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const workspace = join(home, "workspace");
  const legacyFiles = [
    [join(home, ".zcode", "v2"), join(home, ".lcode", "v2"), "credentials.json"],
    [join(workspace, ".zcode"), join(workspace, ".lcode"), "config.json"],
    [join(workspace, ".zcode-plugin"), join(workspace, ".lcode-plugin"), "plugin.json"],
  ];
  const legacyContents = JSON.stringify({ fixture: "legacy-data" });
  for (const [legacyDir, , name] of legacyFiles) {
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, name), legacyContents);
  }
  const entrypoint = fileURLToPath(
    new URL("../apps/lcode-cli/packages/cli/src/main.ts", import.meta.url),
  );
  const { stdout } = await runFile(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), entrypoint, "--version"],
    {
      cwd: workspace,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        LCODE_HOME: join(home, ".lcode"),
        LCODE_DATA_BASE_DIR: home,
        LCODE_TELEMETRY: "false",
      },
      timeout: 30_000,
    },
  );
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+/u);
  for (const [legacyDir, lcodeDir, name] of legacyFiles) {
    assert.equal(await readFile(join(legacyDir, name), "utf8"), legacyContents);
    await assert.rejects(readFile(join(lcodeDir, name)), { code: "ENOENT" });
  }
});

test("workspace hooks discover LCode files and accept other explicitly configured paths", async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), "lcode-workspace-isolation-"));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const workingDirectory = join(tempRoot, "workspace");
  const legacyDirectory = join(workingDirectory, ".zcode");
  const legacyRootConfig = join(workingDirectory, "zcode.json");
  const legacyProjectConfig = join(legacyDirectory, "config.json");
  const config = JSON.stringify({ hooks: { enabled: true } });
  await mkdir(legacyDirectory, { recursive: true });
  await mkdir(join(workingDirectory, ".git"));
  await writeFile(legacyRootConfig, config);
  await writeFile(legacyProjectConfig, config);

  assert.deepEqual(discoverWorkspaceHookConfigPaths({ workingDirectory }), []);
  assert.deepEqual(await readWorkspaceHookProjectSources({ workingDirectory }), {
    sources: [],
    errors: [],
  });

  const lcodeDirectory = join(workingDirectory, ".lcode");
  const lcodeConfig = join(lcodeDirectory, "config.json");
  await mkdir(lcodeDirectory);
  await writeFile(lcodeConfig, config);
  const discovery = { workingDirectory, explicitProjectConfigPath: legacyRootConfig };
  assert.deepEqual(discoverWorkspaceHookConfigPaths(discovery), [
    { path: lcodeConfig, explicitProjectConfig: false },
    { path: legacyRootConfig, explicitProjectConfig: true },
  ]);
  const { sources, errors } = await readWorkspaceHookProjectSources(discovery);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    sources.map(({ canonicalPath, configFileKind, editable }) => ({
      canonicalPath,
      configFileKind,
      editable,
    })),
    [
      { canonicalPath: lcodeConfig, configFileKind: ".lcode/config.json", editable: true },
      { canonicalPath: legacyRootConfig, configFileKind: "explicit", editable: false },
    ],
  );
});
