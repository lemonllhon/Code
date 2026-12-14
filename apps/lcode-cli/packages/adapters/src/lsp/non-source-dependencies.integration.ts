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

for (const config of [
  "compile_flags.txt",
  "compile_commands.json",
  ".cache/compile_commands.json",
]) {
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
    const configure = async (flag: string) => {
      if (config.includes("/")) await mkdir(join(root, ".cache"), { recursive: true });
      await writeFile(
        join(root, config),
        config === "compile_flags.txt"
          ? flag + "\n"
          : JSON.stringify([{ directory: root, file, arguments: ["clang++", flag, "-c", file] }]),
      );
    };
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

test("gopls picks nearest nested go.work matching go compiler instead of outer go.work", async (t) => {
  const f = await fixture(t, "gopls", "inner/app/main.go");
  if (!f) return;
  const { root, diagnostics } = f;
  await mkdir(join(root, "outerlib"), { recursive: true });
  await mkdir(join(root, "inner/innerlib"), { recursive: true });
  await mkdir(join(root, "inner/app"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "go.work"), "go 1.22\nuse (\n  ./outerlib\n  ./inner/app\n)\n"),
    writeFile(join(root, "outerlib/go.mod"), "module example.test/shared\n\ngo 1.22\n"),
    writeFile(join(root, "outerlib/val.go"), "package shared\nconst Value int = 42\n"),
    writeFile(join(root, "inner/go.work"), "go 1.22\nuse (\n  ./innerlib\n  ./app\n)\n"),
    writeFile(join(root, "inner/innerlib/go.mod"), "module example.test/shared\n\ngo 1.22\n"),
    writeFile(join(root, "inner/innerlib/val.go"), 'package shared\nconst Value string = "oops"\n'),
    writeFile(
      join(root, "inner/app/go.mod"),
      "module example.test/app\n\ngo 1.22\n\nrequire example.test/shared v0.0.0\n",
    ),
    writeFile(
      join(root, "inner/app/main.go"),
      'package main\nimport "example.test/shared"\nfunc main() {\n\tvar n int = shared.Value\n\t_ = n\n}\n',
    ),
  ]);
  const result = await diagnostics();
  assert.ok(
    result.diagnostics?.some((item) => item.severity === 1),
    `expected type mismatch diagnostic from innerlib, got ${JSON.stringify(result)}`,
  );
});

test("gopls reloads special //go:embed resources (_*.go, .hidden.go, testdata/*.go, web/node_modules/*)", async (t) => {
  const f = await fixture(t, "gopls", "main.go");
  if (!f) return;
  const { root, diagnostics } = f;
  const embedGo = join(root, "assets", "_embed.go");
  const nmAsset = join(root, "web", "node_modules", "pkg", "a.txt");
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "web", "node_modules", "pkg"), { recursive: true });
  await Promise.all([
    writeFile(join(root, "go.mod"), "module example.test/embedspecial\n\ngo 1.22\n"),
    writeFile(embedGo, "package ignored\n"),
    writeFile(nmAsset, "ok"),
    writeFile(
      join(root, "main.go"),
      [
        "package main",
        'import _ "embed"',
        "//go:embed assets/_embed.go",
        "var src string",
        "//go:embed web/node_modules/pkg/a.txt",
        "var asset string",
        "func main() { println(src, asset) }",
      ].join("\n"),
    ),
  ]);
  assert.equal((await diagnostics()).status, "empty");
  await unlink(embedGo);
  assert.ok(
    (await diagnostics()).diagnostics?.some((item) => /no matching files/.test(item.message)),
  );
  await writeFile(embedGo, "package ignored\n");
  assert.equal((await diagnostics()).status, "empty");
  await unlink(nmAsset);
  assert.ok(
    (await diagnostics()).diagnostics?.some((item) => /no matching files/.test(item.message)),
  );
  await writeFile(nmAsset, "ok");
  assert.equal((await diagnostics()).status, "empty");
});

test("phpantom invalidates Composer vendor dependency edits and hot-syncs src/vendor business code", async (t) => {
  const f = await fixture(t, "phpantom", "src/App.php");
  if (!f) return;
  const { root, manager } = f;
  await mkdir(join(root, "vendor/acme/pkg/src"), { recursive: true });
  await mkdir(join(root, "src/vendor"), { recursive: true });
  const vendorClass = join(root, "vendor/acme/pkg/src/Helper.php");
  const bizClass = join(root, "src/vendor/OrderService.php");
  const appFile = join(root, "src/App.php");
  await Promise.all([
    writeFile(
      join(root, "composer.json"),
      JSON.stringify({
        autoload: {
          "psr-4": { "App\\": "src/", "Acme\\Pkg\\": "vendor/acme/pkg/src/" },
        },
      }),
    ),
    writeFile(
      vendorClass,
      "<?php\nnamespace Acme\\Pkg;\nclass Helper { public static function val(): int { return 1; } }\n",
    ),
    writeFile(
      bizClass,
      "<?php\nnamespace App\\vendor;\nclass OrderService { public static function code(): int { return 7; } }\n",
    ),
    writeFile(
      appFile,
      [
        "<?php",
        "namespace App;",
        "use Acme\\Pkg\\Helper;",
        "use App\\vendor\\OrderService;",
        "$a = Helper::val();",
        "$b = OrderService::code();",
      ].join("\n"),
    ),
  ]);
  const hoverAt = (line: number, character: number) =>
    manager.query({
      workspaceRoot: root,
      filePath: appFile,
      operation: "hover",
      position: { line, character },
    });
  const waitForHover = async (line: number, character: number, pattern: RegExp) => {
    const deadline = Date.now() + 2500;
    let last = "";
    while (Date.now() < deadline) {
      last = (await hoverAt(line, character)).hover?.text ?? "";
      if (pattern.test(last)) return last;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return last;
  };
  assert.match((await hoverAt(4, 15)).hover?.text ?? "", /int/i);
  assert.match((await hoverAt(5, 21)).hover?.text ?? "", /int/i);

  // 外部更新 Composer vendor 依赖返回类型后，必须触发重建并反映新类型
  await writeFile(
    vendorClass,
    '<?php\nnamespace Acme\\Pkg;\nclass Helper { public static function val(): string { return "ok"; } }\n',
  );
  assert.match(await waitForHover(4, 15, /string/i), /string/i);

  // 普通业务目录 src/vendor/ 改动不得被忽略，必须实时反映新类型
  await writeFile(
    bizClass,
    '<?php\nnamespace App\\vendor;\nclass OrderService { public static function code(): string { return "x"; } }\n',
  );
  assert.match(await waitForHover(5, 21, /string/i), /string/i);
});

test("Go explicit notifications cover assets independently of filesystem events", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-go-notify-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "source.go"), "package demo\n");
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
  t.after(() => changes.stop());
  await changes.prepareForNewConnection(root, new AbortController().signal);
  const notify = (file: string) => changes.notifyFilesChanged([join(root, file)], true);
  assert.equal(notify("../outside.txt"), false);
  assert.equal(notify(".git/index"), false);
  assert.equal(notify("../node_modules/app/a.go"), false);
  assert.equal(notify(".git/node_modules/app/a.go"), false);
  assert.equal(notify(".lcode/node_modules/app/a.go"), false);
  assert.equal(notify("source.go"), false);
  assert.equal(notify("assets/README"), true);
  assert.equal(notify("templates/page.html"), true);
  assert.equal(notify("node_modules/app/a.go"), true);
  assert.equal(invalidations, 3);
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
