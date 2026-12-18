import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createLspManager } from "./index.js";
import { bundledServers } from "./discovery.js";
import { nativeServers } from "./native.js";
import { optionalServers } from "./optional.js";
import { hasExternalGoReplace } from "./project-root.js";
import { isGoDependencyContentPath, isGoEmbedResourcePath } from "./workspace-watch-paths.js";
import {
  isAtimeOnlyWatchChange,
  isLcodeAtomicTempPath,
  SelfNotifyEchoFilter,
  WATCH_ATIME_SKEW_MS,
  WinWatchChangeVerifier,
  type WatchedChangeMeta,
} from "./workspace-watch-verify.js";
import {
  buildWatchIgnoredDirs,
  isIgnoredWatchPath,
  isManifestPath,
  isNodeModulesTypePath,
  SlotFileChangeTracker,
  supportsRecursiveWatch,
} from "./workspace-watcher.js";

const watchedFixture = String.raw`
const fs = require('node:fs');
let pending = Buffer.alloc(0), open;
function record(value) { fs.appendFileSync('events', value + '\n'); }
function send(message) {
  const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write('Content-Length: ' + frame.length + '\r\n\r\n');
  process.stdout.write(frame);
}
function handle({ id, method, params }) {
  if (method === 'initialize') {
    record('initialize:' + Boolean(params.capabilities?.workspace?.didChangeWatchedFiles));
    send({
      id,
      result: {
        capabilities: {
          hoverProvider: true,
          textDocumentSync: 2,
        },
      },
    });
  } else if (method === 'workspace/didChangeWatchedFiles') {
    record('watched:' + JSON.stringify(params.changes));
  } else if (method === 'textDocument/didOpen') {
    open = params.textDocument;
  } else if (method === 'textDocument/didClose') {
    open = undefined;
  } else if (method === 'textDocument/hover') {
    send({ id, result: { contents: open.text } });
  } else if (method === 'shutdown') {
    send({ id, result: null });
  } else if (method === 'exit') {
    process.exit(0);
  }
}
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const sep = pending.indexOf('\r\n\r\n');
    if (sep < 0) return;
    const size = Number(pending.subarray(0, sep).toString().split(':')[1]);
    const end = sep + 4 + size;
    if (pending.length < end) return;
    handle(JSON.parse(pending.subarray(sep + 4, end)));
    pending = pending.subarray(end);
  }
});
`;

test("workspace watcher helpers classify platforms, manifests, and ignored directories", () => {
  assert.equal(supportsRecursiveWatch("win32"), true);
  assert.equal(supportsRecursiveWatch("darwin"), false);
  assert.equal(supportsRecursiveWatch("linux"), false);

  for (const manifest of [
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "pyproject.toml",
    "go.mod",
    "Cargo.toml",
    "pom.xml",
    "build.gradle.kts",
    "App.csproj",
    "Solution.slnx",
    "pubspec.yaml",
    "composer.lock",
  ]) {
    assert.equal(isManifestPath(manifest), true, manifest);
  }
  for (const nonManifest of ["src/app.ts", "main.py", "Reader.java", "README.md"]) {
    assert.equal(isManifestPath(nonManifest), false, nonManifest);
  }

  for (const ignored of [".git/HEAD", "node_modules/pkg/index.ts", ".lcode/cache/state.json"]) {
    assert.equal(isIgnoredWatchPath(ignored), true, ignored);
  }
  // 真实源码目录（如 Go 的 bin/、C# 的 build/）不能被通用忽略表误过滤，仅按语言显式声明构建目录。
  for (const sourcePath of ["src/app.ts", "bin/value.go", "build/Helper.cs", "dist/mod.go"]) {
    assert.equal(isIgnoredWatchPath(sourcePath), false, sourcePath);
  }
  const csharpIgnored = buildWatchIgnoredDirs(["obj", "bin"]);
  assert.equal(isIgnoredWatchPath("obj/Debug/App.cs", csharpIgnored), true);
  assert.equal(isIgnoredWatchPath("bin/Debug/App.cs", csharpIgnored), true);
  assert.equal(isIgnoredWatchPath("build/Helper.cs", csharpIgnored), false);
  const rustIgnored = buildWatchIgnoredDirs(["target"]);
  assert.equal(isIgnoredWatchPath("target/debug/main.rs", rustIgnored), true);
  const pyIgnored = buildWatchIgnoredDirs(["__pycache__", ".venv", "venv"]);
  assert.equal(isIgnoredWatchPath("__pycache__/mod.py", pyIgnored), true);

  assert.equal(isNodeModulesTypePath("node_modules/example/index.d.ts"), true);
  assert.equal(isNodeModulesTypePath("node_modules/example/index.ts"), true);
  assert.equal(isNodeModulesTypePath("node_modules/example/package.json"), true);
  assert.equal(isNodeModulesTypePath("node_modules/example", "rename"), true);
  assert.equal(isNodeModulesTypePath("node_modules/@scope/example", "rename"), true);
  assert.equal(isNodeModulesTypePath("node_modules/.pnpm/example@2.0.0", "rename"), true);
  assert.equal(isNodeModulesTypePath("node_modules/.cache/tsbuildinfo.json", "rename"), false);
  assert.equal(isNodeModulesTypePath("node_modules/.vite/deps/pkg.js", "change"), false);
});

test("Go content changes bypass only snapshot exclusions for possible dependencies", () => {
  for (const dir of ["node_modules", ".next", ".turbo", ".idea"]) {
    for (const name of [
      "lib.go",
      "go.mod",
      "go.sum",
      "go.work",
      "go.work.sum",
      "vendor/modules.txt",
    ]) {
      const file = `app/${dir}/foo/${name}`;
      assert.equal(isGoDependencyContentPath(file), true, file);
    }
    for (const name of ["_embed.go", ".hidden.go", "asset.txt", "package.json"]) {
      const file = `app/${dir}/foo/${name}`;
      assert.equal(isGoDependencyContentPath(file), false, file);
      assert.equal(isGoEmbedResourcePath(file, "rename"), true, file);
    }
  }
  assert.equal(isGoDependencyContentPath("vendor\\modules.txt"), true);
  for (const file of ["src/app.go", "src/modules.txt", "vendor/foo.go", "testdata/file.go"]) {
    assert.equal(isGoDependencyContentPath(file), false, file);
  }
  for (const dir of [".git", ".lcode"]) {
    for (const name of ["node_modules/lib.go", "vendor/modules.txt", "go.mod"]) {
      const file = `app/${dir}/${name}`;
      assert.equal(isGoDependencyContentPath(file), false, file);
      assert.equal(isGoEmbedResourcePath(file, "rename"), false, file);
    }
  }
});

test("notifyFilesChanged hot-syncs ordinary edits/deletes without restart and invalidates on manifest edits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-hotsync-"));
  const entry = join(root, "fixture.cjs");
  const appFile = join(root, "app.py");
  const depFile = join(root, "dep.py");
  const readme = join(root, "README.md");
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(appFile, "v1"),
    writeFile(depFile, "dep1"),
    writeFile(readme, "docs"),
  ]);
  const manager = createLspManager([
    {
      id: "py",
      command: process.execPath,
      args: [entry],
      extensions: { ".py": "python" },
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const queryApp = () =>
    manager.query({
      workspaceRoot: root,
      filePath: appFile,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  assert.equal((await queryApp()).hover?.text, "v1");

  // Unrelated file change must neither restart nor emit watched notification
  await writeFile(readme, "updated docs");
  manager.notifyFilesChanged?.([readme]);
  assert.equal((await queryApp()).hover?.text, "v1");

  // Ordinary source edit + deletion hot-sync via workspace/didChangeWatchedFiles without restart
  await writeFile(appFile, "v2");
  await unlink(depFile);
  manager.notifyFilesChanged?.([appFile, depFile]);
  assert.equal((await queryApp()).hover?.text, "v2");

  const midEvents = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(midEvents.filter((e) => e.startsWith("initialize:")).length, 1);
  assert.equal(midEvents[0], "initialize:true");
  const watchedLines = midEvents
    .filter((e) => e.startsWith("watched:"))
    .map((e) => JSON.parse(e.slice("watched:".length)) as Array<{ uri: string; type: number }>);
  assert.ok(watchedLines.length >= 1);
  const allChanges = watchedLines.flat();
  assert.ok(
    allChanges.some((c) => c.uri === pathToFileURL(appFile).href && c.type === 2),
    "modified source must emit FileChangeType.Changed (2)",
  );
  assert.ok(
    allChanges.some((c) => c.uri === pathToFileURL(depFile).href && c.type === 3),
    "deleted source must emit FileChangeType.Deleted (3)",
  );

  // Manifest edit must invalidate and force a fresh initialize on the next query
  const manifest = join(root, "pyproject.toml");
  await writeFile(manifest, "[project]\nname='demo'\n");
  manager.notifyFilesChanged?.([manifest]);
  assert.equal((await queryApp()).hover?.text, "v2");

  await manager.close();
  const finalEvents = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(finalEvents.filter((e) => e.startsWith("initialize:")).length, 2);
});

test("watchMode invalidate reuses across read-only queries and restarts after a source change", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-watch-inv-"));
  const entry = join(root, "fixture.cjs");
  const file = join(root, "main.dart");
  await Promise.all([writeFile(entry, watchedFixture), writeFile(file, "int a = 1;")]);
  const manager = createLspManager([
    {
      id: "dart",
      command: process.execPath,
      args: [entry],
      extensions: { ".dart": "dart" },
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "invalidate" : undefined,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const query = () =>
    manager.query({
      workspaceRoot: root,
      filePath: file,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  assert.equal((await query()).hover?.text, "int a = 1;");
  assert.equal((await query()).hover?.text, "int a = 1;");
  let lines = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(lines.filter((e) => e.startsWith("initialize:")).length, 1);

  await writeFile(file, "int a = 2;");
  if (supportsRecursiveWatch()) {
    // Allow OS watcher delivery for external mutation simulation
    await delay(50);
  } else {
    manager.notifyFilesChanged?.([file]);
  }
  assert.equal((await query()).hover?.text, "int a = 2;");
  await manager.close();
  lines = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(lines.filter((e) => e.startsWith("initialize:")).length, 2);
});

test("invalidateOnStructureChange hot-syncs existing files and restarts cleanly on created or deleted files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-struct-"));
  const entry = join(root, "fixture.cjs");
  const readerFile = join(root, "Reader.cs");
  const extraFile = join(root, "Extra.cs");
  const newFile = join(root, "NewUse.cs");
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(readerFile, "v1"),
    writeFile(extraFile, "extra"),
  ]);
  const reusedFlags: boolean[] = [];
  const manager = createLspManager([
    {
      id: "csharp-ls",
      command: process.execPath,
      args: [entry],
      extensions: { ".cs": "csharp" },
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined,
      invalidateOnStructureChange: true,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const queryReader = () =>
    manager.query(
      {
        workspaceRoot: root,
        filePath: readerFile,
        operation: "hover",
        position: { line: 0, character: 0 },
      },
      { onMeta: (meta) => reusedFlags.push(meta.reused) },
    );

  // 1. Cold start
  assert.equal((await queryReader()).hover?.text, "v1");
  // 2. Existing file edit hot-syncs without restart
  await writeFile(readerFile, "v2");
  manager.notifyFilesChanged?.([readerFile]);
  assert.equal((await queryReader()).hover?.text, "v2");
  assert.deepEqual(reusedFlags, [false, true]);

  // 3. Creating a brand-new .cs file invalidates immediately and restarts on next query
  await writeFile(newFile, "new");
  manager.notifyFilesChanged?.([newFile]);
  assert.equal((await queryReader()).hover?.text, "v2");
  assert.equal(reusedFlags[2], false);

  // 4. Deleting a tracked .cs file restarts cleanly inside flush without throwing source_changed
  await unlink(extraFile);
  manager.notifyFilesChanged?.([extraFile]);
  assert.equal((await queryReader()).hover?.text, "v2");
  assert.equal(reusedFlags[3], false);

  await manager.close();
  const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(events.filter((e) => e.startsWith("initialize:")).length, 3);
});

test("allowUnversionedPushDiagnostics skips redundant self-URI didChangeWatchedFiles before didOpen", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-jdt-dedup-"));
  const entry = join(root, "fixture.cjs");
  const mainFile = join(root, "Main.java");
  const depFile = join(root, "Dep.java");
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(mainFile, "v1"),
    writeFile(depFile, "dep1"),
  ]);
  const manager = createLspManager([
    {
      id: "jdtls",
      command: process.execPath,
      args: [entry],
      extensions: { ".java": "java" },
      reuse: true,
      allowUnversionedPushDiagnostics: true,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const queryMain = () =>
    manager.query({
      workspaceRoot: root,
      filePath: mainFile,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  assert.equal((await queryMain()).hover?.text, "v1");
  await writeFile(mainFile, "v2");
  await writeFile(depFile, "dep2");
  manager.notifyFilesChanged?.([mainFile, depFile]);
  assert.equal((await queryMain()).hover?.text, "v2");
  await manager.close();

  const watched = (await readFile(join(root, "events"), "utf8"))
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("watched:"))
    .flatMap((line) => JSON.parse(line.slice("watched:".length)) as Array<{ uri: string }>);
  assert.equal(
    watched.some((c) => c.uri === pathToFileURL(mainFile).href),
    false,
    "self-URI Changed notification must be skipped before didOpen for unversioned push servers",
  );
  assert.equal(
    watched.some((c) => c.uri === pathToFileURL(depFile).href),
    true,
    "dependency URI Changed notification must still be delivered",
  );
});

test("directory rename invalidates reused slot while notifyFilesChanged preserves source paths under build-named dirs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-dirmove-"));
  const external = await mkdtemp(join(tmpdir(), "lcode-lsp-dirext-"));
  const entry = join(root, "fixture.cjs");
  const mainFile = join(root, "main.go");
  const libDir = join(root, "lib");
  const movedDir = join(root, "moved");
  const binDir = join(root, "bin");
  const binFile = join(binDir, "value.go");
  const importedDir = join(external, "extpkg");
  await Promise.all([mkdir(libDir), mkdir(binDir), mkdir(importedDir)]);
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(mainFile, "v1"),
    writeFile(join(libDir, "value.go"), "package lib"),
    writeFile(binFile, "package bin"),
    writeFile(join(importedDir, "extra.go"), "package extpkg"),
  ]);
  const manager = createLspManager([
    {
      id: "fixture-go",
      command: process.execPath,
      args: [entry],
      extensions: { ".go": "go" },
      watchIgnoredDirs: ["bin"],
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(external, { recursive: true, force: true }),
    ]);
  });

  const queryMain = () =>
    manager.query({
      workspaceRoot: root,
      filePath: mainFile,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  // 1. Cold start; writing extensionless 'events' inside fixture must NOT invalidate
  assert.equal((await queryMain()).hover?.text, "v1");
  assert.equal((await queryMain()).hover?.text, "v1");

  // 2. Explicit notifyFilesChanged must NOT drop source paths even if dir name is in watchIgnoredDirs
  await writeFile(binFile, "package bin // v2");
  manager.notifyFilesChanged?.([binFile]);
  assert.equal((await queryMain()).hover?.text, "v1");
  const midLines = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(midLines.filter((l) => l.startsWith("initialize:")).length, 1);
  const midWatched = midLines
    .filter((l) => l.startsWith("watched:"))
    .flatMap((l) => JSON.parse(l.slice("watched:".length)) as Array<{ uri: string; type: number }>);
  assert.ok(
    midWatched.some((c) => c.uri === pathToFileURL(binFile).href && c.type === 2),
    "explicit notifyFilesChanged must hot-sync bin/value.go despite watchIgnoredDirs",
  );

  // 3. Whole-directory rename must invalidate and re-initialize on next query
  await rename(libDir, movedDir);
  if (supportsRecursiveWatch()) {
    await delay(100);
  } else {
    manager.notifyFilesChanged?.([libDir]);
  }
  assert.equal((await queryMain()).hover?.text, "v1");
  let events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(
    events.filter((l) => l.startsWith("initialize:")).length,
    2,
    "renaming a tracked source directory must invalidate reused server",
  );

  // 4. Moving a non-empty directory into the workspace triggers restart cleanly on flush
  if (supportsRecursiveWatch()) {
    await rename(importedDir, join(root, "extpkg"));
    await delay(100);
    assert.equal((await queryMain()).hover?.text, "v1");
    events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    assert.equal(
      events.filter((l) => l.startsWith("initialize:")).length,
      3,
      "moving a non-empty directory into workspace must restart reused server",
    );
  }
});

test("real gopls invalidates after whole-directory rename and hot-syncs bin/ package edits", async (t) => {
  if (!supportsRecursiveWatch()) return t.skip("recursive fs.watch reuse is Windows-only");
  const assets = resolve(import.meta.dirname, "../../../cli/dist/packages/language-servers");
  const gopls = (await nativeServers(assets, process.env)).find((s) => s.id === "gopls");
  if (!gopls) return t.skip("bundled gopls or go toolchain unavailable");
  const root = await mkdtemp(join(tmpdir(), "lcode-real-go-dir-"));
  const libDir = join(root, "lib");
  const binDir = join(root, "bin");
  await Promise.all([mkdir(libDir), mkdir(binDir)]);
  await Promise.all([
    writeFile(join(root, "go.mod"), "module example.com/demo\n\ngo 1.22\n"),
    writeFile(
      join(root, "main.go"),
      [
        "package main",
        "",
        'import "example.com/demo/lib"',
        'import "example.com/demo/bin"',
        "",
        "func run() int {",
        "\treturn lib.Num + bin.Val",
        "}",
      ].join("\n"),
    ),
    writeFile(join(libDir, "value.go"), "package lib\n\nconst Num = 42\n"),
    writeFile(join(binDir, "value.go"), "package bin\n\nconst Val = 10\n"),
  ]);
  const manager = createLspManager([gopls]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const diag = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "main.go",
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
  const hoverSymbol = (symbolName: string) =>
    manager.query({
      workspaceRoot: root,
      filePath: "main.go",
      operation: "hover",
      position: { line: 6, character: 0 },
      symbolName,
    });
  const defVal = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "main.go",
      operation: "goToDefinition",
      position: { line: 6, character: 0 },
      symbolName: "Val",
    });

  // Baseline: both lib and bin packages compile cleanly
  assert.equal((await diag()).status, "empty");
  assert.match((await hoverSymbol("Val")).hover?.text ?? "", /10/);
  assert.equal((await defVal()).locations?.[0]?.range?.start.line, 3);

  // Edit bin/value.go: change type to string and move definition down by 2 lines (no manual invalidate!)
  await writeFile(join(binDir, "value.go"), 'package bin\n\n\n\nconst Val = "wrong"\n');
  await delay(120);
  const binDiag = await diag();
  assert.equal(binDiag.status, "ok", JSON.stringify(binDiag));
  assert.ok((binDiag.diagnostics?.length ?? 0) > 0, "editing bin/value.go must update diagnostics");
  assert.match((await hoverSymbol("Val")).hover?.text ?? "", /wrong/);
  assert.equal((await defVal()).locations?.[0]?.range?.start.line, 5);

  // Restore bin/value.go and rename whole lib/ directory -> moved/
  await writeFile(join(binDir, "value.go"), "package bin\n\nconst Val = 10\n");
  await delay(120);
  assert.equal((await diag()).status, "empty");
  await rename(libDir, join(root, "moved"));
  await delay(150);
  const movedDiag = await diag();
  // 目录迁出触发 BrokenImport，导入图已不完整，必须同时保留具体诊断和部分结果标记。
  assert.equal(movedDiag.status, "partial", JSON.stringify(movedDiag));
  assert.ok(movedDiag.reasons?.includes("workspace_incomplete"));
  assert.ok(
    movedDiag.diagnostics?.some((d) => d.code === "BrokenImport"),
    "renaming lib/ -> moved/ must immediately surface broken import diagnostic",
  );
  const movedHover = await hoverSymbol("Num");
  assert.equal(movedHover.status, "empty", JSON.stringify(movedHover));
});

test("real csharp-ls detects build/ source additions and invalidates after whole-directory removal", async (t) => {
  if (!supportsRecursiveWatch()) return t.skip("recursive fs.watch reuse is Windows-only");
  const packsRoot = join(
    process.env.USERPROFILE ?? process.env.HOME ?? "",
    ".lcode",
    "language-servers",
  );
  const csharp = (await optionalServers(packsRoot, process.env)).find((s) => s.id === "csharp-ls");
  if (!csharp) return t.skip("optional csharp-ls or .NET SDK unavailable");
  const root = await mkdtemp(join(tmpdir(), "lcode-real-cs-dir-"));
  const libDir = join(root, "Lib");
  const buildDir = join(root, "build");
  await Promise.all([mkdir(libDir), mkdir(buildDir)]);
  await Promise.all([
    writeFile(
      join(root, "Program.cs"),
      "public static class Program { public static int Run() => LibHelper.Value + BuildHelper.Extra; }\n",
    ),
    writeFile(
      join(libDir, "LibHelper.cs"),
      "public static class LibHelper { public static int Value => 42; }\n",
    ),
  ]);
  const manager = createLspManager([csharp]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const diag = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "Program.cs",
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });

  // Windows 上 Roslyn 读取期间重写 Program.cs 会触发 EBUSY，且会掩盖新增文件是否独立触发了刷新。
  const beforeBuild = await diag();
  assert.ok(
    beforeBuild.diagnostics?.some((d) => d.message.includes("BuildHelper")),
    JSON.stringify(beforeBuild),
  );
  assert.ok(!beforeBuild.diagnostics?.some((d) => d.message.includes("LibHelper")));

  // Adding build/Helper.cs must NOT be ignored by watcher
  await writeFile(
    join(buildDir, "Helper.cs"),
    "public static class BuildHelper { public static int Extra => 7; }\n",
  );
  await delay(150);
  const withBuild = await diag();
  assert.equal(withBuild.status, "empty", JSON.stringify(withBuild));

  // Moving Lib/ out of project must invalidate and report CS0103 instead of stale empty diagnostics
  const outside = await mkdtemp(join(tmpdir(), "lcode-real-cs-out-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await rename(libDir, join(outside, "Lib"));
  await delay(150);
  const afterMove = await diag();
  assert.equal(afterMove.status, "ok", JSON.stringify(afterMove));
  assert.ok(
    afterMove.diagnostics?.some((d) => d.code === "CS0103" && d.message.includes("LibHelper")),
    JSON.stringify(afterMove),
  );
  assert.ok(!afterMove.diagnostics?.some((d) => d.message.includes("BuildHelper")));
});

test("hasExternalGoReplace detects local replace targets escaping workspaceRoot while allowing in-workspace siblings", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "lcode-go-replace-"));
  let manager: ReturnType<typeof createLspManager> | undefined;
  t.after(async () => {
    await manager?.close();
    await rm(outer, { recursive: true, force: true });
  });
  const ws = join(outer, "project");
  const app = join(ws, "app");
  const lib = join(ws, "lib");
  const outside = join(outer, "outside");
  await Promise.all([
    mkdir(app, { recursive: true }),
    mkdir(lib, { recursive: true }),
    mkdir(outside),
  ]);

  // 1. In-workspace sibling local replace + remote version replace => safe to watch & reuse
  await writeFile(
    join(app, "go.mod"),
    [
      "module demo.test/app",
      "",
      "go 1.22",
      "",
      "replace demo.test/lib => ../lib",
      "replace example.com/a v1.0.0 => example.com/b v1.2.3",
      "",
    ].join("\n"),
  );
  assert.equal(await hasExternalGoReplace(app, ws), false);

  // 2. External local replace escaping trusted workspaceRoot => must force conservative non-reuse
  await writeFile(
    join(app, "go.mod"),
    [
      "module demo.test/app",
      "",
      "go 1.22",
      "",
      "replace (",
      "\tdemo.test/lib => ../lib",
      "\tdemo.test/ext => ../../outside",
      ")",
      "",
    ].join("\n"),
  );
  assert.equal(await hasExternalGoReplace(app, ws), true);

  // 2b. go.work at workspace root referencing ./app whose go.mod uses tab-separated external replace
  await writeFile(join(ws, "go.work"), "go 1.22\n\nuse (\n\t./app\n\t./lib\n)\n");
  await writeFile(
    join(app, "go.mod"),
    "module demo.test/app\n\ngo 1.22\n\nreplace\tdemo.test/ext => ../../outside\n",
  );
  assert.equal(
    await hasExternalGoReplace(ws, ws),
    true,
    "go.work child module with tab-separated external replace must be detected",
  );

  // 2c. go.work with only in-workspace child replace stays reusable (false)
  await writeFile(
    join(app, "go.mod"),
    "module demo.test/app\n\ngo 1.22\n\nreplace\tdemo.test/lib => ../lib\n",
  );
  assert.equal(await hasExternalGoReplace(ws, ws), false);
  await unlink(join(ws, "go.work"));

  // 2d. > 64 KiB go.mod with external replace after 64 KiB offset & > 256 KiB oversized manifest
  const padding = "// " + "x".repeat(72) + "\n";
  const over64k =
    "module demo.test/app\n\ngo 1.22\n" +
    padding.repeat(1000) +
    "replace demo.test/ext => ../../outside\n";
  await writeFile(join(app, "go.mod"), over64k);
  assert.equal(await hasExternalGoReplace(app, ws), true);

  const over256k = "module demo.test/app\n\ngo 1.22\n" + padding.repeat(4000);
  await writeFile(join(app, "go.mod"), over256k);
  assert.equal(
    await hasExternalGoReplace(app, ws),
    true,
    "manifests exceeding MAX_GO_MANIFEST_BYTES must conservatively disable reuse",
  );

  // 3. Slot degrades conservatively (reuse: false after run) when go.mod replaces outside workspaceRoot
  const entry = join(ws, "fixture.cjs");
  const mainGo = join(app, "main.go");
  await Promise.all([writeFile(entry, watchedFixture), writeFile(mainGo, "package main\n")]);
  const reusedFlags: boolean[] = [];
  manager = createLspManager([
    {
      id: "gopls",
      command: process.execPath,
      args: [entry],
      extensions: { ".go": "go" },
      projectRootMode: "go",
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined,
    },
  ]);
  for (let i = 0; i < 2; i++) {
    await manager.query(
      {
        workspaceRoot: ws,
        filePath: mainGo,
        operation: "hover",
        position: { line: 0, character: 0 },
      },
      { onMeta: (meta) => reusedFlags.push(meta.reused) },
    );
  }
  assert.deepEqual(reusedFlags, [false, false]);
});

test("real gopls hot-updates sibling module referenced via go.mod local replace without go.work or notifyFilesChanged", async (t) => {
  if (!supportsRecursiveWatch()) return t.skip("recursive fs.watch reuse is Windows-only");
  const assets = resolve(import.meta.dirname, "../../../cli/dist/packages/language-servers");
  const gopls = (await nativeServers(assets, process.env)).find((s) => s.id === "gopls");
  if (!gopls) return t.skip("bundled gopls or go toolchain unavailable");
  const root = await mkdtemp(join(tmpdir(), "lcode-real-go-monorepo-"));
  const appDir = join(root, "app");
  const libDir = join(root, "lib");
  await Promise.all([mkdir(appDir), mkdir(libDir)]);
  await Promise.all([
    writeFile(
      join(appDir, "go.mod"),
      [
        "module demo.test/app",
        "",
        "go 1.22",
        "",
        "require demo.test/lib v0.0.0",
        "",
        "replace demo.test/lib => ../lib",
        "",
      ].join("\n"),
    ),
    writeFile(
      join(appDir, "main.go"),
      [
        "package main",
        "",
        'import "demo.test/lib"',
        "",
        "func run() int {",
        "\treturn lib.Num",
        "}",
      ].join("\n"),
    ),
    writeFile(join(libDir, "go.mod"), "module demo.test/lib\n\ngo 1.22\n"),
    writeFile(join(libDir, "value.go"), "package lib\n\nconst Num = 42\n"),
  ]);
  const manager = createLspManager([gopls]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const diag = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "app/main.go",
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
  const hoverNum = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "app/main.go",
      operation: "hover",
      position: { line: 5, character: 0 },
      symbolName: "Num",
    });
  const defNum = () =>
    manager.query({
      workspaceRoot: root,
      filePath: "app/main.go",
      operation: "goToDefinition",
      position: { line: 5, character: 0 },
      symbolName: "Num",
    });

  assert.equal((await diag()).status, "empty");
  assert.match((await hoverNum()).hover?.text ?? "", /42/);
  assert.equal((await defNum()).locations?.[0]?.range?.start.line, 3);

  // External edit to sibling ../lib/value.go without go.work or notifyFilesChanged
  await writeFile(join(libDir, "value.go"), 'package lib\n\n\n\nconst Num = "wrong"\n');
  await delay(150);

  const afterDiag = await diag();
  assert.equal(afterDiag.status, "ok", JSON.stringify(afterDiag));
  assert.ok(
    (afterDiag.diagnostics?.length ?? 0) > 0,
    "editing sibling replace module ../lib/value.go must update diagnostics on reused gopls",
  );
  assert.match((await hoverNum()).hover?.text ?? "", /wrong/);
  assert.equal((await defNum()).locations?.[0]?.range?.start.line, 5);
});

test("late external dependency watch event during active reused query retries cleanly once while target edit and explicit invalidate still reject", async (t) => {
  if (!supportsRecursiveWatch()) return t.skip("recursive fs.watch reuse is Windows-only");
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-late-watch-"));
  const entry = join(root, "fixture.cjs");
  const appFile = join(root, "app.php");
  const depFile = join(root, "dep.php");
  // Fixture delays hover slightly so a late fs.watch event arrives while the reused slot is active,
  // and replies with the cached dep.php snapshot read at startup (proving retry uses a fresh process).
  const lateFixture = String.raw`
const fs = require('node:fs');
const depAtBoot = fs.readFileSync('dep.php', 'utf8');
let pending = Buffer.alloc(0);
function send(message) {
  const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write('Content-Length: ' + frame.length + '\r\n\r\n');
  process.stdout.write(frame);
}
function handle({ id, method }) {
  if (method === 'initialize') {
    send({ id, result: { capabilities: { hoverProvider: true, textDocumentSync: 2 } } });
  } else if (method === 'textDocument/hover') {
    setTimeout(() => send({ id, result: { contents: depAtBoot } }), 80);
  } else if (method === 'shutdown') {
    send({ id, result: null });
  } else if (method === 'exit') {
    process.exit(0);
  }
}
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const sep = pending.indexOf('\r\n\r\n');
    if (sep < 0) return;
    const size = Number(pending.subarray(0, sep).toString().split(':')[1]);
    const end = sep + 4 + size;
    if (pending.length < end) return;
    handle(JSON.parse(pending.subarray(sep + 4, end)));
    pending = pending.subarray(end);
  }
});
`;
  await Promise.all([
    writeFile(entry, lateFixture),
    writeFile(appFile, "<?php // app v1"),
    writeFile(depFile, "dep-v1"),
  ]);
  const manager = createLspManager([
    {
      id: "phpantom",
      command: process.execPath,
      args: [entry],
      extensions: { ".php": "php" },
      reuse: true,
      watchMode: "didChangeWatchedFiles",
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const queryApp = () =>
    manager.query({
      workspaceRoot: root,
      filePath: appFile,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  // 1. Warm reused connection
  assert.equal((await queryApp()).hover?.text, "dep-v1");

  // 2. External dependency write arrives during active single query => safe single retry returns fresh dep-v2
  const singleInFlight = queryApp();
  await delay(15);
  await writeFile(depFile, "dep-v2");
  assert.equal((await singleInFlight).hover?.text, "dep-v2");

  // 3. External dependency write arrives during active batch query => safe single retry returns fresh dep-v3
  const batchInFlight = manager.queryBatch!({
    workspaceRoot: root,
    filePath: appFile,
    items: [{ operation: "hover", position: { line: 0, character: 0 } }],
  });
  await delay(15);
  await writeFile(depFile, "dep-v3");
  const batchOutcomes = await batchInFlight;
  assert.equal(batchOutcomes[0]!.ok, true);
  if (batchOutcomes[0]!.ok) assert.equal(batchOutcomes[0]!.result.hover?.text, "dep-v3");

  // 4. Negative control: editing the target file itself during active query MUST still reject with source_changed
  const targetEditFlight = queryApp();
  await delay(15);
  await writeFile(appFile, "<?php // app v2");
  await assert.rejects(targetEditFlight, { code: "source_changed" });

  // 5. Sibling subagent Edit notifyFilesChanged([depFile]) during active query retries once and returns fresh dep-v4,
  // while Edit notifyFilesChanged([appFile]) on the queried target itself still rejects with source_changed
  assert.equal((await queryApp()).hover?.text, "dep-v3");
  const siblingNotifyFlight = queryApp();
  await delay(15);
  await writeFile(depFile, "dep-v4");
  manager.notifyFilesChanged?.([depFile], root);
  assert.equal((await siblingNotifyFlight).hover?.text, "dep-v4");

  const selfNotifyFlight = queryApp();
  await delay(15);
  await writeFile(appFile, "<?php // app v3");
  manager.notifyFilesChanged?.([appFile], root);
  await assert.rejects(selfNotifyFlight, { code: "source_changed" });

  // 6. Negative control: explicit invalidate() during active query MUST still reject with source_changed
  assert.equal((await queryApp()).hover?.text, "dep-v4");
  const explicitInvFlight = queryApp();
  await delay(15);
  manager.invalidate(root);
  await assert.rejects(explicitInvFlight, { code: "source_changed" });
});

test("real TypeScript and React invalidate reused tsserver after node_modules .d.ts edits and package directory replacement", async (t) => {
  const bundled = await bundledServers(process.env);
  const tsAndReact = bundled.filter((s) => s.id === "typescript" || s.id === "react");
  if (tsAndReact.length < 2) return t.skip("bundled typescript/react servers unavailable");
  const outer = await mkdtemp(join(tmpdir(), "lcode-real-ts-nm-"));
  const root = join(outer, "project");
  const pkgDir = join(root, "node_modules", "example");
  await mkdir(pkgDir, { recursive: true });
  await Promise.all([
    writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "example", types: "index.d.ts" }),
    ),
    writeFile(join(pkgDir, "index.d.ts"), "export declare function useValue(): number;\n"),
    writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
        },
        include: ["*.ts", "*.tsx"],
      }),
    ),
    writeFile(
      join(root, "app.ts"),
      [
        'import { useValue } from "example";',
        "const answer = useValue();",
        "export const check: number = answer;",
      ].join("\n"),
    ),
    writeFile(
      join(root, "View.tsx"),
      [
        'import { useValue } from "example";',
        "export function View() {",
        "  const val = useValue();",
        "  const checked: number = val;",
        "  return checked;",
        "}",
      ].join("\n"),
    ),
  ]);
  const manager = createLspManager(tsAndReact);
  t.after(async () => {
    await manager.close();
    await rm(outer, { recursive: true, force: true });
  });

  const diag = (filePath: string) =>
    manager.query({
      workspaceRoot: root,
      filePath,
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
  const hover = (filePath: string, line: number, symbolName: string) =>
    manager.query({
      workspaceRoot: root,
      filePath,
      operation: "hover",
      position: { line, character: 0 },
      symbolName,
    });

  // Baseline: both .ts and .tsx report number and clean diagnostics
  assert.equal((await diag("app.ts")).status, "empty");
  assert.equal((await diag("View.tsx")).status, "empty");
  assert.match((await hover("app.ts", 1, "answer")).hover?.text ?? "", /number/);
  assert.match((await hover("View.tsx", 2, "val")).hover?.text ?? "", /number/);

  // 1. Update node_modules/example/index.d.ts from number -> string
  const dtsPath = join(pkgDir, "index.d.ts");
  await writeFile(dtsPath, "export declare function useValue(): string;\n");
  if (supportsRecursiveWatch()) {
    await delay(150);
  } else {
    manager.notifyFilesChanged?.([dtsPath], root);
  }
  const tsDiag = await diag("app.ts");
  assert.equal(tsDiag.status, "ok", JSON.stringify(tsDiag));
  assert.ok(
    tsDiag.diagnostics?.some((d) => String(d.code) === "2322"),
    JSON.stringify(tsDiag),
  );
  assert.match((await hover("app.ts", 1, "answer")).hover?.text ?? "", /string/);

  const tsxDiag = await diag("View.tsx");
  assert.equal(tsxDiag.status, "ok", JSON.stringify(tsxDiag));
  assert.ok(
    tsxDiag.diagnostics?.some((d) => String(d.code) === "2322"),
    JSON.stringify(tsxDiag),
  );
  assert.match((await hover("View.tsx", 2, "val")).hover?.text ?? "", /string/);

  // 2. Whole-directory package replacement back to boolean via notifyFilesChanged / fs.watch
  const nextPkg = join(outer, "example-v2");
  await mkdir(nextPkg, { recursive: true });
  await Promise.all([
    writeFile(
      join(nextPkg, "package.json"),
      JSON.stringify({ name: "example", types: "index.d.ts" }),
    ),
    writeFile(join(nextPkg, "index.d.ts"), "export declare function useValue(): boolean;\n"),
  ]);
  await rename(pkgDir, join(outer, "example-old"));
  await rename(nextPkg, pkgDir);
  if (supportsRecursiveWatch()) {
    await delay(150);
  } else {
    manager.notifyFilesChanged?.([pkgDir], root);
  }
  assert.match((await hover("app.ts", 1, "answer")).hover?.text ?? "", /boolean/);
  assert.match((await hover("View.tsx", 2, "val")).hover?.text ?? "", /boolean/);
});

test("real gopls disables unsafe reuse when go.work child module declares tab-separated external replace", async (t) => {
  if (!supportsRecursiveWatch()) return t.skip("recursive fs.watch reuse is Windows-only");
  const assets = resolve(import.meta.dirname, "../../../cli/dist/packages/language-servers");
  const gopls = (await nativeServers(assets, process.env)).find((s) => s.id === "gopls");
  if (!gopls) return t.skip("bundled gopls or go toolchain unavailable");
  const outer = await mkdtemp(join(tmpdir(), "lcode-real-go-extwork-"));
  const ws = join(outer, "project");
  const appDir = join(ws, "app");
  const extLib = join(outer, "lib");
  await Promise.all([mkdir(appDir, { recursive: true }), mkdir(extLib, { recursive: true })]);
  await Promise.all([
    writeFile(join(ws, "go.work"), "go 1.22\n\nuse ./app\n"),
    writeFile(
      join(appDir, "go.mod"),
      [
        "module demo.test/app",
        "",
        "go 1.22",
        "",
        "require demo.test/lib v0.0.0",
        "",
        "replace\tdemo.test/lib => ../../lib",
        "",
      ].join("\n"),
    ),
    writeFile(
      join(appDir, "main.go"),
      [
        "package main",
        "",
        'import "demo.test/lib"',
        "",
        "func run() int {",
        "\treturn lib.Num",
        "}",
      ].join("\n"),
    ),
    writeFile(join(extLib, "go.mod"), "module demo.test/lib\n\ngo 1.22\n"),
    writeFile(join(extLib, "value.go"), "package lib\n\nconst Num = 42\n"),
  ]);
  const manager = createLspManager([gopls]);
  t.after(async () => {
    await manager.close();
    await rm(outer, { recursive: true, force: true });
  });

  const diag = () =>
    manager.query({
      workspaceRoot: ws,
      filePath: "app/main.go",
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
  const hoverNum = () =>
    manager.query({
      workspaceRoot: ws,
      filePath: "app/main.go",
      operation: "hover",
      position: { line: 5, character: 0 },
      symbolName: "Num",
    });

  assert.equal((await diag()).status, "empty");
  assert.match((await hoverNum()).hover?.text ?? "", /42/);

  // Mutate external ../../lib/value.go outside workspaceRoot without invalidating
  await writeFile(join(extLib, "value.go"), 'package lib\n\nconst Num = "wrong"\n');
  const afterDiag = await diag();
  assert.equal(afterDiag.status, "ok", JSON.stringify(afterDiag));
  assert.ok((afterDiag.diagnostics?.length ?? 0) > 0, JSON.stringify(afterDiag));
  assert.match((await hoverNum()).hover?.text ?? "", /wrong/);
});

test("WinWatchChangeVerifier filters NTFS atime-only changes and coalesces concurrent real writes", async () => {
  assert.equal(isLcodeAtomicTempPath("src/app.ts.tmp.23516.26f1e88c97bd"), true);
  assert.equal(isLcodeAtomicTempPath("README.md.tmp.1.abcdef012345"), true);
  assert.equal(isLcodeAtomicTempPath("src/app.ts"), false);
  assert.equal(isLcodeAtomicTempPath("src/app.ts.tmp.abc.26f1e88c97bd"), false);
  assert.equal(isLcodeAtomicTempPath("src/app.ts.tmp.23516.short"), false);

  const startedAt = 100_000;
  const oldMeta: WatchedChangeMeta = {
    mtimeMs: startedAt - WATCH_ATIME_SKEW_MS - 10_000,
    ctimeMs: startedAt - WATCH_ATIME_SKEW_MS - 10_000,
    size: 42,
    isDir: false,
  };
  const backdatedWriteMeta: WatchedChangeMeta = {
    mtimeMs: 1_000,
    ctimeMs: startedAt + 50,
    size: 42,
    isDir: false,
  };
  assert.equal(isAtimeOnlyWatchChange(oldMeta, undefined, startedAt), true);
  assert.equal(isAtimeOnlyWatchChange(backdatedWriteMeta, undefined, startedAt), false);
  assert.equal(isAtimeOnlyWatchChange(backdatedWriteMeta, backdatedWriteMeta, startedAt), true);
  assert.equal(
    isAtimeOnlyWatchChange({ ...backdatedWriteMeta, size: 43 }, backdatedWriteMeta, startedAt),
    false,
  );

  // 1. 纯 atime 噪声被丢弃；真实写入推进最新序号并由 settle 等待落定。
  const gate = Promise.withResolvers<WatchedChangeMeta>();
  let calls = 0;
  const confirmed: number[] = [];
  const verifier = new WinWatchChangeVerifier(async (absPath) => {
    calls++;
    if (absPath.endsWith("old.d.ts")) return oldMeta;
    if (absPath.endsWith("gone.ts")) throw new Error("ENOENT");
    if (calls === 2) return gate.promise;
    return { mtimeMs: startedAt + 100, ctimeMs: startedAt + 100, size: 100, isDir: false };
  });
  verifier.reset(startedAt);
  verifier.verify(
    "old.d.ts",
    "old.d.ts",
    () => true,
    (seq) => confirmed.push(seq),
  );
  await verifier.settle();
  assert.equal(confirmed.length, 0);

  // 合并在途突发事件：seq 2 入途期间到达 seq 3，落定时报告最新序号 3 且只确认一次同元数据写入。
  verifier.verify(
    "pkg.json",
    "pkg.json",
    () => true,
    (seq) => confirmed.push(seq),
  );
  verifier.verify(
    "pkg.json",
    "pkg.json",
    () => true,
    (seq) => confirmed.push(seq),
  );
  assert.equal(verifier.currentEventSeq, 3);
  const settling = verifier.settle();
  gate.resolve({ mtimeMs: startedAt + 100, ctimeMs: startedAt + 100, size: 100, isDir: false });
  await settling;
  assert.deepEqual(confirmed, [3]);

  // stat 失败（瞬时删除/替换）保守确认。
  verifier.verify(
    "gone.ts",
    "gone.ts",
    () => true,
    (seq) => confirmed.push(seq),
  );
  await verifier.settle();
  assert.deepEqual(confirmed, [3, 4]);
});

test("SlotFileChangeTracker ignores LCode atomic temp files even when knownDirs is truncated", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-atomic-tmp-"));
  const entry = join(root, "fixture.cjs");
  const appFile = join(root, "app.ts");
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(appFile, "export const v = 1;\n"),
  ]);
  let invalidations = 0;
  const tracker = new SlotFileChangeTracker(
    {
      id: "ts",
      command: process.execPath,
      args: [entry],
      extensions: { ".ts": "typescript" },
      reuse: true,
      watchMode: "didChangeWatchedFiles",
    },
    root,
    root,
    () => false,
    () => {
      invalidations++;
    },
  );
  t.after(async () => {
    tracker.stop();
    await rm(root, { recursive: true, force: true });
  });
  await tracker.prepareForNewConnection(root, AbortSignal.timeout(5_000));
  tracker["knownDirsTruncated"] = true;
  if (tracker.startWatching(root)) {
    const tmpFile = `${appFile}.tmp.${process.pid}.0123456789ab`;
    await writeFile(tmpFile, "export const v = 2;\n");
    await rename(tmpFile, appFile);
    await delay(80);
    await tracker.settleVerifications();
    assert.equal(tracker["pendingDirChecks"].size, 0);
    assert.equal(invalidations, 0);
  }
});

test("Audit-6.6.32 #04: SelfNotifyEchoFilter suppresses same-version echoes and delivers rapid external same-length edits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-audit32-04-echo-"));
  const file = join(root, "Card.vue");
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await writeFile(file, '<template><div class="tag-b" /></template>\n');

  const filter = new SelfNotifyEchoFilter();
  filter.mark(file);
  await filter.settleMarks();

  // 同一版本回声被抑制
  const sameVersion = await filter.verifyAndConsume(file);
  assert.equal(sameVersion.status, "suppressed");

  // 紧随其后的外部同长度改写（tag-b -> tag-c）即使处于 300ms 窗口内也不得被吞掉
  await writeFile(file, '<template><div class="tag-c" /></template>\n');
  const changed = await filter.verifyAndConsume(file);
  assert.equal(changed.status, "changed");
  assert.equal(filter.hasPending(file), false);

  // 真实 CSS 语言服务 + 递归监视器验收（不靠固定延时替代事件等待）
  const cssServer = (await bundledServers(process.env)).find((s) => s.id === "css");
  if (!cssServer || !supportsRecursiveWatch()) return;
  const cssRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-04-css-"));
  const stylesPath = join(cssRoot, "styles.css");
  const cardPath = join(cssRoot, "Card.vue");
  await Promise.all([
    writeFile(stylesPath, ".tag-b { color: red; }\n.tag-c { color: blue; }\n"),
    writeFile(
      cardPath,
      '<template><div class="tag-a" /></template>\n<style src="./styles.css" />\n',
    ),
  ]);
  const manager = createLspManager([cssServer]);
  t.after(async () => {
    await manager.close();
    await rm(cssRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const findTag = (line: number) =>
    manager.query({
      workspaceRoot: cssRoot,
      filePath: "styles.css",
      operation: "findReferences",
      position: { line, character: 2 },
    });

  // 预热 CSS 服务并挂载工作区监视器
  await findTag(0);

  // 首次保存并通知 LCode -> 能找到 tag-b
  await writeFile(
    cardPath,
    '<template><div class="tag-b" /></template>\n<style src="./styles.css" />\n',
  );
  manager.notifyFilesChanged?.([cardPath], cssRoot);
  const refsB = await findTag(0);
  assert.ok(
    refsB.locations?.some((loc) => loc.file_path === "Card.vue"),
    JSON.stringify(refsB),
  );

  // 外部立即再次保存（处于 300ms 自通知窗口内，不调用 notifyFilesChanged）并等待真实监视事件落定
  const { watch } = await import("node:fs");
  const eventSeen = Promise.withResolvers<void>();
  const probeWatcher = watch(cssRoot, { recursive: true }, (_ev, name) => {
    if (name && name.toLowerCase().includes("card.vue")) eventSeen.resolve();
  });
  t.after(() => probeWatcher.close());
  await writeFile(
    cardPath,
    '<template><div class="tag-c" /></template>\n<style src="./styles.css" />\n',
  );
  await Promise.race([eventSeen.promise, delay(2000)]);

  let refsC = await findTag(1);
  // 若操作系统把独立 probeWatcher 回调排在槽位 watcher 之前，短暂让出事件循环直至槽位 watcher 投递。
  for (
    let attempt = 0;
    attempt < 20 && !refsC.locations?.some((loc) => loc.file_path === "Card.vue");
    attempt++
  ) {
    await delay(25);
    refsC = await findTag(1);
  }
  assert.ok(
    refsC.locations?.some((loc) => loc.file_path === "Card.vue"),
    `expected Card.vue in tag-c references after external save: ${JSON.stringify(refsC)}`,
  );
});
