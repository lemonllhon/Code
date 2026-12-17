import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { isMuslLinux, nativeServers } from "./native.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

test("native discovery is platform-specific and skips missing toolchains and incomplete clang resources", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-native-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const suffix = process.platform === "win32" ? ".exe" : "";
  const file = async (path: string) => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, "not executable content", { mode: 0o755 });
  };
  for (const path of [
    "phpantom/phpantom_lsp",
    "rust-analyzer/rust-analyzer",
    "gopls/gopls",
    "clangd/bin/clangd",
  ])
    await file(path + suffix);
  const manifest = (target: string) =>
    writeFile(
      join(root, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        target,
        servers: ["phpantom", "rust-analyzer", "gopls", "clangd"].map((id) => ({
          id,
          version: "1",
          source: "test",
          license: "MIT",
          sha256: "a".repeat(64),
        })),
      }),
    );
  await manifest("wrong-target");
  assert.deepEqual(await nativeServers(root, {}), []);
  await manifest(`${process.platform}-${process.arch}`);
  assert.deepEqual(
    (await nativeServers(root, {})).map((s) => s.id),
    ["phpantom"],
  );
  await file("clangd/lib/clang/23/include/stddef.h");
  for (const tool of ["go", "cargo", "rustc"]) await file(tool + suffix);
  const all = await nativeServers(root, { PATH: root });
  assert.equal(all.length, 4);
  assert.deepEqual(all.map((s) => s.id).sort(), ["clangd", "gopls", "phpantom", "rust-analyzer"]);
  const verified = supportsRecursiveWatch();
  const expectedReusable = [
    ...(verified ? ["clangd", "rust-analyzer"] : []),
    ...(supportsRecursiveWatch() ? ["gopls", "phpantom"] : []),
  ].sort();
  assert.deepEqual(
    all
      .filter((s) => s.reuse)
      .map((s) => s.id)
      .sort(),
    expectedReusable,
  );
  assert.equal(all.find((s) => s.id === "clangd")?.watchMode, verified ? "invalidate" : undefined);
  if (supportsRecursiveWatch()) {
    assert.equal(all.find((s) => s.id === "gopls")?.watchMode, "didChangeWatchedFiles");
    assert.equal(all.find((s) => s.id === "phpantom")?.watchMode, "didChangeWatchedFiles");
  }
  assert.ok(all.filter((s) => !s.reuse).every((s) => s.reuse === false));
  assert.equal(all.find((s) => s.id === "clangd")?.extensions[".hpp"], "cpp");
  assert.ok(all.find((s) => s.id === "clangd")?.args.includes("--completion-parse=always"));
  assert.deepEqual(all.find((s) => s.id === "rust-analyzer")?.initializationOptions?.procMacro, {
    enable: false,
  });
  const rust = all.find((s) => s.id === "rust-analyzer")!;
  assert.equal(rust.environment?.RUSTUP_AUTO_INSTALL, "0");
  assert.ok(rust.initializationOptions);
  assert.equal((rust.initializationOptions.cargo as { sysroot: unknown }).sysroot, null);
  await mkdir(join(root, "library/core"), { recursive: true });
  const incomplete = (
    await nativeServers(root, { PATH: root, RUST_SRC_PATH: join(root, "library") })
  ).find((s) => s.id === "rust-analyzer")!;
  assert.ok(incomplete.initializationOptions);
  assert.equal((incomplete.initializationOptions.cargo as { sysroot: unknown }).sysroot, null);
  for (const name of ["core", "std", "alloc"]) await file("library/" + name + "/src/lib.rs");
  const local = await nativeServers(root, { PATH: root, RUST_SRC_PATH: join(root, "library") });
  const selected = local.find((s) => s.id === "rust-analyzer")!;
  const cargo = selected.initializationOptions?.cargo as Record<string, unknown>;
  assert.equal(cargo.sysrootSrc, join(root, "library"));
  assert.equal(cargo.sysroot, "discover");
  assert.deepEqual(selected.settings?.["rust-analyzer"], selected.initializationOptions);
});

test("isMuslLinux detects Linux runtimes without glibcVersionRuntime while leaving glibc Linux/macOS/Windows intact", () => {
  assert.equal(isMuslLinux("linux", { glibcVersionRuntime: "2.39" }), false);
  assert.equal(isMuslLinux("linux", { osName: "Linux" }), true);
  assert.equal(isMuslLinux("darwin", { osName: "Darwin" }), false);
  assert.equal(isMuslLinux("win32", { osName: "Windows" }), false);
});
