import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveServerProjectRoot } from "./project-root.js";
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
});
