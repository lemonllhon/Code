import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { resolveServerProjectRoot } from "./project-root.js";
import { childEnvironment } from "./server.js";

for (const missing of [false, true]) {
  test(`rust-analyzer standard library without RUST_SRC_PATH: ${missing ? "unavailable" : "installed"}`, async (t) => {
    const env = { ...process.env };
    delete env.RUST_SRC_PATH;
    const rust = (await bundledServers(env)).find((s) => s.id === "rust-analyzer");
    if (!rust) return t.skip("Missing rust-analyzer or Rust toolchain");
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-rust-stdlib-")));
    const server = missing ? { ...rust, rustcPath: join(root, "absent-rustc") } : rust;
    const manager = createLspManager([server]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const options = { cwd: root, env: childEnvironment(server), timeout: 30000, windowsHide: true };
    if (!missing) {
      const { stdout } = await promisify(execFile)("rustc", ["--print", "sysroot"], options);
      const src = join(stdout.trim(), "lib/rustlib/src/rust/library/std/src/lib.rs");
      if (
        !(await stat(src).then(
          (s) => s.isFile(),
          () => false,
        ))
      )
        return t.skip("rust-src not installed");
    }
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname="example"\nversion="0.1.0"\nedition="2021"\n',
    );
    const filePath = "src/main.rs";
    await writeFile(
      join(root, filePath),
      'fn main() {\n    let s = String::from("hello");\n    let _x: i32 = s.len();\n}\n',
    );
    await assert.rejects(promisify(execFile)("cargo", ["check", "--offline"], options), {
      stderr: /E0308/,
    });
    const target = { workspaceRoot: root, filePath };
    const position = { line: 1, character: 8 };
    const outcomes = await manager.queryBatch!({
      ...target,
      items: [
        { operation: "hover", position },
        { operation: "diagnostics", position },
      ],
    });
    const [hover, diag] = outcomes;
    assert.ok(hover?.ok && diag?.ok);
    if (missing) {
      const single = await manager.query({ ...target, operation: "diagnostics", position });
      for (const result of [hover.result, diag.result, single]) {
        assert.equal(result.status, "partial");
        assert.ok(result.reasons?.includes("rust_workspace_incomplete"));
      }
    } else {
      assert.match(hover.result.hover?.text ?? "", /String/);
      assert.ok(
        diag.result.diagnostics?.some((d) => d.code === "E0308"),
        JSON.stringify(diag),
      );
    }
  });
}

test("rust-analyzer and offline Cargo agree on nested workspaces and excluded packages", async (t) => {
  const server = (await bundledServers(process.env)).find((s) => s.id === "rust-analyzer");
  if (!server) return t.skip("Missing rust-analyzer or Rust toolchain");
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-rust-workspace-")));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const write = async (name: string, text: string) => {
    const file = join(root, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const pkg = (name: string) => `[package]\nname="${name}"\nversion="0.1.0"\nedition="2021"\n`;
  const filePath = "inner/app/src/main.rs";
  await Promise.all([
    write(
      "Cargo.toml",
      '[workspace]\nmembers=["other"]\nexclude=["inner", "standalone"]\nresolver="2"\n',
    ),
    write("other/Cargo.toml", pkg("other")),
    write("other/src/lib.rs", ""),
    write("inner/Cargo.toml", '[workspace]\nmembers=["app", "value"]\nresolver="2"\n'),
    write("inner/value/Cargo.toml", pkg("value")),
    write("inner/value/src/lib.rs", 'pub const NUM: &str = "bad";\n'),
    write("inner/app/Cargo.toml", pkg("app") + '[dependencies]\nvalue={path="../value"}\n'),
    write(filePath, "fn main() {\n    let _a: i32 = value::NUM;\n}\n"),
    write("standalone/Cargo.toml", pkg("standalone")),
    write("standalone/src/lib.rs", "pub fn ok() {}\n"),
  ]);
  const cargo = (dir: string, ...args: string[]) =>
    promisify(execFile)("cargo", args, {
      cwd: join(root, dir),
      env: childEnvironment(server),
      windowsHide: true,
      timeout: 30000,
    });
  for (const [dir, target, expected] of [
    ["inner/app", filePath, "inner"],
    ["standalone", "standalone/src/lib.rs", "standalone"],
  ] as const) {
    const { stdout } = await cargo(dir, "locate-project", "--workspace", "--frozen");
    const located = dirname(await realpath(JSON.parse(stdout).root));
    assert.equal(located, join(root, expected));
    assert.equal(await resolveServerProjectRoot(root, target, server), located);
  }
  await assert.rejects(cargo("inner/app", "check", "--offline"), { stderr: /E0308/ });
  const query = (operation: "hover" | "goToDefinition" | "findReferences" | "diagnostics") =>
    manager.query({
      workspaceRoot: root,
      filePath,
      operation,
      position: { line: 1, character: 25 },
    });
  assert.match((await query("hover")).hover?.text ?? "", /str/);
  assert.ok(
    (await query("goToDefinition")).locations?.some(
      (l) => join(root, l.file_path) === join(root, "inner/value/src/lib.rs"),
    ),
  );
  assert.ok(
    (await query("findReferences")).locations?.some(
      (l) => join(root, l.file_path) === join(root, filePath),
    ),
  );
  const result = await query("diagnostics");
  assert.ok(
    result.diagnostics?.some((d) => d.code === "E0308"),
    JSON.stringify(result),
  );
});
