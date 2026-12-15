import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  watch,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  hasExternalGoReplace,
  resolveClangdCompileCommandsDir,
  resolveServerProjectRoot,
} from "./project-root.js";
import { createLspManager } from "./index.js";
import type { InstalledLspServer } from "./server.js";

function fakeServer(projectRootMode?: InstalledLspServer["projectRootMode"]): InstalledLspServer {
  return {
    id: projectRootMode ?? "generic",
    command: process.execPath,
    args: [],
    extensions: { ".rs": "rust", ".go": "go", ".cpp": "cpp" },
    projectRootMode,
  };
}

test("Java resolves nested Gradle settings before outer build files and keeps Maven aggregation", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-java-roots-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nested = join(root, "nested");
  const moduleDir = join(nested, "service");
  await mkdir(moduleDir, { recursive: true });
  const file = join(moduleDir, "Main.java");
  await writeFile(file, "class Main {}");
  const locate = () => resolveServerProjectRoot(root, file, fakeServer("java"));
  await writeFile(join(root, "build.gradle"), "");
  await writeFile(join(moduleDir, "build.gradle.kts"), "");
  assert.equal(await locate(), root);
  await writeFile(join(root, "settings.gradle"), "");
  await writeFile(join(nested, "settings.gradle.kts"), "");
  assert.equal(await locate(), nested);
  await writeFile(join(root, "pom.xml"), "<project/>");
  assert.equal(await locate(), nested);
  await writeFile(join(moduleDir, "pom.xml"), "<project/>");
  assert.equal(await locate(), root);
});

test("manager close waits for in-flight Cargo root lookup and prevents a late server start", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-cargo-stop-")));
  const dir = join(root, "app");
  const server = { ...fakeServer("rust"), cargoPath: process.execPath };
  const manager = createLspManager([server]);
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await mkdir(dir);
  await writeFile(join(dir, "Cargo.toml"), "[package]\n");
  await writeFile(join(dir, "lib.rs"), "pub fn check() {}\n");
  // 用 Node 充当 Cargo；只在进程已经进入定位命令后关闭管理器，不能碰运气等超时。
  await writeFile(
    join(dir, "locate-project"),
    `
    const fs = require("node:fs");
    fs.writeFileSync("pid", String(process.pid));
    fs.writeFileSync("entered", "");
    setInterval(() => {}, 1000);
  `,
  );
  const entered = (async () => {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
    for await (const event of watch(dir, { signal })) if (event.filename === "entered") return;
  })();
  const query = manager.query({
    workspaceRoot: root,
    filePath: "app/lib.rs",
    operation: "hover",
    position: { line: 0, character: 7 },
  });
  const rejected = assert.rejects(query, { code: "unavailable" });
  await entered;
  const pid = Number(await readFile(join(dir, "pid"), "utf8"));
  await manager.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await rejected;
});

test("resolveServerProjectRoot locates nested Cargo workspace, go.work/go.mod and clangd roots within workspace", async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-root-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "monorepo");
  await mkdir(join(root, "crates/execd/crates/builtins/src"), { recursive: true });
  await writeFile(join(root, "crates/execd/Cargo.toml"), '[workspace]\nmembers = ["crates/*"]\n');
  await writeFile(
    join(root, "crates/execd/crates/builtins/Cargo.toml"),
    '[package]\nname = "builtins"\n',
  );
  await writeFile(join(root, "crates/execd/crates/builtins/src/lib.rs"), "pub fn ok() {}\n");

  const rustRoot = await resolveServerProjectRoot(
    root,
    "crates/execd/crates/builtins/src/lib.rs",
    fakeServer("rust"),
  );
  assert.equal(rustRoot, join(root, "crates/execd"));

  await writeFile(join(root, "Cargo.toml"), '[workspace]\nexclude = ["crates/execd"]\n');
  assert.equal(
    await resolveServerProjectRoot(
      root,
      "crates/execd/crates/builtins/src/lib.rs",
      fakeServer("rust"),
    ),
    rustRoot,
  );
  await rm(join(root, "Cargo.toml"));

  // Without a [workspace] ancestor, selects nearest Cargo.toml.
  await mkdir(join(root, "tools/cli/src"), { recursive: true });
  await writeFile(join(root, "tools/cli/Cargo.toml"), '[package]\nname = "cli"\n');
  await writeFile(join(root, "tools/cli/src/main.rs"), "fn main() {}\n");
  assert.equal(
    await resolveServerProjectRoot(root, "tools/cli/src/main.rs", fakeServer("rust")),
    join(root, "tools/cli"),
  );

  // Go prefers go.work over nested go.mod.
  await mkdir(join(root, "services/api/cmd"), { recursive: true });
  await writeFile(join(root, "services/go.work"), "go 1.24\n");
  await writeFile(join(root, "services/api/go.mod"), "module example.com/api\n");
  await writeFile(join(root, "services/api/cmd/main.go"), "package main\n");
  assert.equal(
    await resolveServerProjectRoot(root, "services/api/cmd/main.go", fakeServer("go")),
    join(root, "services"),
  );

  // clangd detects compile_commands.json inside build/.
  await mkdir(join(root, "native/core/build"), { recursive: true });
  await writeFile(join(root, "native/core/build/compile_commands.json"), "[]");
  await writeFile(join(root, "native/core/main.cpp"), "int main() { return 0; }\n");
  assert.equal(
    await resolveServerProjectRoot(root, "native/core/main.cpp", fakeServer("clangd")),
    join(root, "native/core"),
  );

  // Never escapes workspace root even if an outer Cargo.toml exists above root.
  await writeFile(join(base, "Cargo.toml"), "[workspace]\n");
  await mkdir(join(root, "loose"), { recursive: true });
  await writeFile(join(root, "loose/single.rs"), "fn f() {}\n");
  assert.equal(await resolveServerProjectRoot(root, "loose/single.rs", fakeServer("rust")), root);

  // Nested go.work: selects NEAREST go.work (matching `go list`/`go build`), not outer go.work.
  await mkdir(join(root, "go-nested/inner/app"), { recursive: true });
  await writeFile(join(root, "go-nested/go.work"), "go 1.24\nuse ./outerlib\n");
  await writeFile(join(root, "go-nested/inner/go.work"), "go 1.24\nuse ./innerlib\n");
  await writeFile(join(root, "go-nested/inner/app/go.mod"), "module example.com/app\n");
  await writeFile(join(root, "go-nested/inner/app/main.go"), "package main\n");
  assert.equal(
    await resolveServerProjectRoot(root, "go-nested/inner/app/main.go", fakeServer("go")),
    join(root, "go-nested/inner"),
  );

  // clangd detects .cache/compile_commands.json and returns --compile-commands-dir target.
  await mkdir(join(root, "native/cached/.cache"), { recursive: true });
  await writeFile(join(root, "native/cached/.cache/compile_commands.json"), "[]");
  await writeFile(join(root, "native/cached/main.cpp"), "int main() { return 0; }\n");
  assert.equal(
    await resolveServerProjectRoot(root, "native/cached/main.cpp", fakeServer("clangd")),
    join(root, "native/cached"),
  );
  assert.equal(
    await resolveClangdCompileCommandsDir(join(root, "native/cached"), root),
    join(root, "native/cached/.cache"),
  );
  assert.equal(await resolveClangdCompileCommandsDir(join(root, "native/core"), root), undefined);

  // Ancestor go.work above authorized workspace conservatively disables reuse.
  await mkdir(join(base, "go-sub/app"), { recursive: true });
  await writeFile(join(base, "go-sub/app/go.mod"), "module example.com/sub\n");
  assert.equal(await hasExternalGoReplace(join(base, "go-sub/app"), join(base, "go-sub")), false);
  await writeFile(join(base, "go.work"), "go 1.24\nuse ./go-sub/app\n");
  assert.equal(await hasExternalGoReplace(join(base, "go-sub/app"), join(base, "go-sub")), true);

  // Same-line closing paren in go.work use block is still parsed cleanly.
  await mkdir(join(root, "go-paren/app"), { recursive: true });
  await writeFile(join(root, "go-paren/go.work"), "go 1.24\nuse (\n  ../escape)\n");
  assert.equal(await hasExternalGoReplace(join(root, "go-paren"), join(root, "go-paren")), true);
});

test("clangd rechecks linked databases against the verified workspace before launch", async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-clangd-link-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project");
  const pkg = join(root, "pkg");
  const cache = join(pkg, ".cache");
  const name = "compile_commands.json";
  const database = join(root, "out", name);
  const link = join(cache, name);
  await mkdir(cache, { recursive: true });
  await mkdir(join(root, "out"));
  await writeFile(join(pkg, "main.cpp"), "int main() { return 0; }\n");
  await writeFile(database, "[]");
  try {
    await symlink(database, link, "file");
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
      return t.skip("File symlinks unavailable");
    throw error;
  }
  const discover = () => resolveServerProjectRoot(root, "pkg/main.cpp", fakeServer("clangd"));
  assert.equal(await discover(), pkg);
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), cache);
  assert.equal(await resolveClangdCompileCommandsDir(pkg), undefined);
  const preferred = join(pkg, name);
  await symlink(database, preferred, "file");
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), undefined);
  await rm(preferred);

  const external = join(base, "external", name);
  await mkdir(join(base, "external"));
  await writeFile(external, "[]");
  await rm(link);
  await symlink(external, link, "file");
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), undefined);
  assert.equal(await discover(), root);

  // 即使最终文件在授权根内，也不能通过已改向根外的 .cache 目录传入数据库参数。
  await rm(cache, { recursive: true });
  await rm(external);
  await symlink(database, external, "file");
  await symlink(join(base, "external"), cache, process.platform === "win32" ? "junction" : "dir");
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), undefined);
  assert.equal(await discover(), root);
});

test("clangd does not adopt a redirected canonical workspace or an unrelated project", async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-clangd-boundary-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project");
  const other = join(base, "other");
  const pkg = join(other, "pkg");
  await mkdir(join(pkg, ".cache"), { recursive: true });
  await writeFile(join(pkg, ".cache", "compile_commands.json"), "[]");
  await mkdir(root);
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), undefined);
  await rm(root, { recursive: true });
  await symlink(other, root, process.platform === "win32" ? "junction" : "dir");
  assert.equal(await resolveClangdCompileCommandsDir(pkg, root), undefined);
});
