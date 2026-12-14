import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createLspManager } from "./index.js";
import { nativeServers } from "./native.js";

const probeReuse = process.argv.includes("--probe-reuse");
const [assetRoot, selectedId] = process.argv.slice(2).filter((arg) => arg !== "--probe-reuse");
const packages = resolve(assetRoot ?? "apps/lcode-cli/packages/cli/dist/packages/language-servers");
const servers = await nativeServers(packages, process.env);
const cases: {
  id: string;
  typeChange: [string, string];
  files: Record<string, string>;
  source: string;
  token: string;
  implementation: string;
  consumer: string;
}[] = [
  {
    id: "phpantom",
    typeChange: ["int", "float"],
    files: {
      "composer.json": JSON.stringify({ autoload: { "psr-4": { "Demo\\": "src/" } } }),
      "src/Reader.php": "<?php namespace Demo; interface Reader { public function fetch(): int; }",
      "src/Local.php":
        "<?php namespace Demo; class Local implements Reader { public function fetch(): int { return 42; } }",
      "src/Test.php": "<?php namespace Demo; function load(Reader $r): int { return $r->fetch(); }",
    },
    source: "src/Reader.php",
    token: "fetch",
    implementation: "src/Local.php",
    consumer: "src/Test.php",
  },
  {
    id: "gopls",
    typeChange: ["int", "uint"],
    files: {
      "go.mod": "module example.test/store\n\ngo 1.22\n",
      "read.go": "package store\ntype Reader interface { Fetch() int }",
      "local.go": "package store\ntype Local struct{}\nfunc (l Local) Fetch() int { return 42 }",
      "use.go": "package store\nfunc Load(r Reader) int { return r.Fetch() }",
    },
    source: "read.go",
    token: "Fetch",
    implementation: "local.go",
    consumer: "use.go",
  },
  {
    id: "rust-analyzer",
    typeChange: ["i32", "u32"],
    files: {
      "Cargo.toml": "[package]\nname='demo'\nversion='0.1.0'\nedition='2021'\n",
      "src/lib.rs": "mod local; mod usage;\npub trait Reader { fn fetch(&self) -> i32; }",
      "src/local.rs":
        "pub struct Local; impl crate::Reader for Local { fn fetch(&self) -> i32 { 42 } }",
      "src/usage.rs": "pub fn load(r: &dyn crate::Reader) -> i32 { r.fetch() }",
    },
    source: "src/lib.rs",
    token: "fetch",
    implementation: "src/local.rs",
    consumer: "src/usage.rs",
  },
  {
    id: "clangd",
    typeChange: ["size_t", "double"],
    files: {
      "reader.hpp":
        "#pragma once\n#include <stddef.h>\nstruct Reader { virtual size_t fetch() = 0; };",
      "local.cpp":
        '#include "reader.hpp"\nstruct Local : Reader { size_t fetch() override { return 42; } };\nsize_t load(Reader& r) { return r.fetch(); }',
    },
    source: "reader.hpp",
    token: "fetch",
    implementation: "local.cpp",
    consumer: "local.cpp",
  },
];

async function verify(item: (typeof cases)[number]) {
  const server = servers.find((s) => s.id === item.id);
  assert.ok(server, `Missing ${item.id} or toolchain`);
  const root = await mkdtemp(join(tmpdir(), "lcode-native-"));
  const manager = createLspManager([probeReuse ? { ...server, reuse: true } : server]);
  try {
    const files: Record<string, string> = { ...item.files };
    if (item.id === "clangd")
      files["compile_commands.json"] = JSON.stringify([
        {
          directory: root,
          file: join(root, "local.cpp"),
          arguments: ["clang++", "-std=c++17", "-c", "local.cpp"],
        },
      ]);
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), text);
    }
    const source = files[item.source]!;
    const consumer = files[item.consumer]!.split("\n");
    const line = consumer.findLastIndex((l) => l.includes(item.token));
    async function definition() {
      const fresh = await manager.query({
        workspaceRoot: root,
        operation: "goToDefinition",
        filePath: item.consumer,
        position: { line, character: consumer[line]!.lastIndexOf(item.token) },
      });
      const location = fresh.locations?.find(
        (l) => l.file_path.split(sep).join("/") === item.source,
      );
      assert.ok(location?.range, `${item.id} missing definition in ${item.source}`);
      return location.range.start.line;
    }
    const definitionLine = await definition();
    await writeFile(
      join(root, item.source),
      item.id === "phpantom" ? source.replace("<?php", "<?php\n") : `\n${source}`,
    );
    const changed = await definition();
    assert.equal(changed, definitionLine + 1, `${item.id} stale unopened dependency`);
    console.log(item.id, "external definition moved", definitionLine, changed);
    const [original, updated] = item.typeChange;
    const edited = source.replace(/\b(?:int|i32|size_t)\b/u, updated);
    assert.notEqual(edited, source);
    await writeFile(join(root, item.source), edited);
    const hover = await manager.query({
      workspaceRoot: root,
      operation: "hover",
      filePath: item.consumer,
      position: { line, character: consumer[line]!.lastIndexOf(item.token) },
    });
    assert.ok(
      hover.hover?.text.includes(updated),
      `${item.id} missing changed return type ${updated}: ${hover.hover?.text}`,
    );
    await writeFile(join(root, item.source), source);
    for (const operation of [
      "goToDefinition",
      "hover",
      "findReferences",
      "goToImplementation",
    ] as const) {
      const filePath =
        operation === "goToDefinition" || operation === "hover" ? item.consumer : item.source;
      const lines = files[filePath]!.split("\n");
      const line = lines.findLastIndex((l) => l.includes(item.token));
      const start = performance.now();
      const result = await manager.query({
        workspaceRoot: root,
        operation,
        filePath,
        position: { line, character: lines[line]!.lastIndexOf(item.token) },
      });
      const locations = result.locations?.map((l) => l.file_path.split(sep).join("/"));
      if (operation === "goToDefinition")
        assert.equal(
          result.locations?.find((l) => l.file_path.split(sep).join("/") === item.source)?.range
            ?.start.line,
          definitionLine,
          `${item.id} stale restored dependency`,
        );
      console.log(
        item.id,
        operation,
        Math.round(performance.now() - start),
        "ms",
        locations ?? result.hover?.text.slice(0, 120),
      );
      if (operation === "hover")
        assert.ok(
          result.hover?.text.includes(original) && !result.hover.text.includes(updated),
          `${item.id} stale return type`,
        );
      else
        assert.ok(
          locations?.includes(
            operation === "goToDefinition"
              ? item.source
              : operation === "findReferences"
                ? item.consumer
                : item.implementation,
          ),
          `${item.id} ${operation} missing expected file`,
        );
    }
  } finally {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
}

const selected = cases.filter((c) => !selectedId || selectedId === c.id);
assert.ok(selected.length, "Unknown native server");
for (const item of selected) {
  try {
    await verify(item);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
