import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { SlotFileChangeTracker } from "./workspace-watcher.js";

async function fixture(t: TestContext, id: string, filePath: string) {
  const server = (await bundledServers(process.env)).find((entry) => entry.id === id);
  if (!server) {
    t.skip(`Missing bundled ${id} or toolchain`);
    return;
  }
  const outer = await mkdtemp(join(tmpdir(), "lcode-lsp-coverage-"));
  const workspaceRoot = join(outer, "frontend");
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(outer, { recursive: true, force: true });
  });
  await mkdir(workspaceRoot);
  const target = { workspaceRoot, filePath, position: { line: 0, character: 0 } };
  const diagnostics = () => manager.query({ ...target, operation: "diagnostics" });
  return { outer, root: workspaceRoot, manager, target, diagnostics };
}

for (const config of ["compile_flags.txt", "compile_commands.json"]) {
  test(`clangd observes external ${config} changes without a source edit`, async (t) => {
    const f = await fixture(t, "clangd", "main.cpp");
    if (!f) return;
    const { root, manager, target, diagnostics } = f;
    const file = join(root, target.filePath);
    await writeFile(
      file,
      [
        "#if VALID",
        "const int value = 42;",
        "#else",
        'const char* value = "oops";',
        "#endif",
        "int main() { return value; }",
      ].join("\n"),
    );
    const configure = (flag: string) =>
      writeFile(
        join(root, config),
        config === "compile_flags.txt"
          ? flag + "\n"
          : JSON.stringify([{ directory: root, file, arguments: ["clang++", flag, "-c", file] }]),
      );
    const query = (operation: "hover" | "goToDefinition") =>
      manager.query({ ...target, operation, position: { line: 5, character: 20 } });
    await configure("-DVALID=1");
    assert.equal((await diagnostics()).status, "empty");
    assert.equal((await query("goToDefinition")).locations?.[0]?.range?.start.line, 2);
    await configure("-DVALID=0");
    assert.ok((await diagnostics()).diagnostics?.some((item) => item.severity === 1));
    assert.match((await query("hover")).hover?.text ?? "", /char/);
    assert.equal((await query("goToDefinition")).locations?.[0]?.range?.start.line, 4);
  });
}

test("Go explicit notifications cover assets independently of filesystem events", () => {
  const root = join(tmpdir(), "go-workspace");
  let invalidations = 0;
  const changes = new SlotFileChangeTracker(
    {
      id: "gopls",
      command: "gopls",
      args: [],
      extensions: { ".go": "go" },
      projectRootMode: "go",
      watchMode: "didChangeWatchedFiles",
    },
    root,
    root,
    () => false,
    () => invalidations++,
  );
  const notify = (file: string) => changes.notifyFilesChanged([join(root, file)], true);
  assert.equal(notify("../outside.txt"), false);
  assert.equal(notify(".git/index"), false);
  assert.equal(notify("source.go"), false);
  assert.equal(notify("assets/README"), true);
  assert.equal(notify("templates/page.html"), true);
  assert.equal(invalidations, 2);
  changes.stop();
});

test("gopls reloads embed patterns after removal, restoration and explicit notification", async (t) => {
  const f = await fixture(t, "gopls", "main.go");
  if (!f) return;
  const { root, manager, diagnostics } = f;
  const resource = join(root, "assets", "a.txt");
  await mkdir(join(root, "assets"));
  await writeFile(resource, "data");
  await writeFile(join(root, "go.mod"), "module example.test/demo\n\ngo 1.22\n");
  await writeFile(
    join(root, "main.go"),
    [
      "package main",
      'import _ "embed"',
      "//go:embed assets/a.txt",
      "var data string",
      "func main() { println(data) }",
    ].join("\n"),
  );
  assert.equal((await diagnostics()).status, "empty");
  const missing = async () => {
    const result = await diagnostics();
    assert.ok(
      result.diagnostics?.some((item) => /no matching files/.test(item.message)),
      JSON.stringify(result),
    );
  };
  await unlink(resource);
  await missing();
  await writeFile(resource, "data");
  assert.equal((await diagnostics()).status, "empty");
  await rename(resource, resource + ".old");
  manager.notifyFilesChanged?.([resource], root);
  await missing();
  await rename(resource + ".old", resource);
  manager.notifyFilesChanged?.([resource], root);
  assert.equal((await diagnostics()).status, "empty");
});

test("TypeScript rechecks the ancestor boundary after a shared package is installed", async (t) => {
  const f = await fixture(t, "typescript", "app.ts");
  if (!f) return;
  const { root, outer, diagnostics } = f;
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { moduleResolution: "node" } }),
  );
  await writeFile(
    join(root, "app.ts"),
    'import { value } from "example-shared-dependency";\nexport { value };',
  );
  assert.ok((await diagnostics()).diagnostics?.some((d) => String(d.code) === "2307"));
  const pkg = join(outer, "node_modules", "example-shared-dependency");
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, "index.d.ts"), "export declare const value: number;");
  const result = await diagnostics();
  assert.equal(result.status, "empty", JSON.stringify(result));
});

for (const [id, file] of [
  ["typescript", "app.ts"],
  ["react", "View.tsx"],
  ["vue", "App.vue"],
] as const) {
  test(`${id} refreshes type declarations above the authorized workspace`, async (t) => {
    const f = await fixture(t, id, file);
    if (!f) return;
    const { root, outer, diagnostics } = f;
    const pkg = join(outer, "node_modules", "example");
    await mkdir(pkg, { recursive: true });
    const declaration = join(pkg, "index.d.ts");
    const source = 'import { useValue } from "example";\nconst check: number = useValue();';
    await Promise.all([
      writeFile(
        join(pkg, "package.json"),
        JSON.stringify({ name: "example", types: "index.d.ts" }),
      ),
      writeFile(declaration, "export declare function useValue(): number;"),
      writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            module: "ESNext",
            moduleResolution: "Bundler",
            jsx: "preserve",
          },
          include: [file],
        }),
      ),
      writeFile(
        join(root, file),
        id === "vue"
          ? '<script setup lang="ts">\n' + source + "\n</script>\n<template>{{ check }}</template>"
          : source + "\nexport { check };",
      ),
    ]);
    const initial = await diagnostics();
    assert.equal(initial.status, "empty", JSON.stringify(initial));
    await writeFile(declaration, "export declare function useValue(): string;");
    const result = await diagnostics();
    assert.ok(
      result.diagnostics?.some((item) => String(item.code) === "2322"),
      JSON.stringify(result),
    );
  });
}
