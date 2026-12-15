import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test, { type TestContext } from "node:test";
import type { LspOperation } from "@lcode/shared";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

async function fixture(t: TestContext, files: Record<string, string>) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-style-impact-"));
  const manager = createLspManager(await bundledServers(process.env));
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  async function put(file: string, text: string) {
    files[file] = text;
    const path = join(workspaceRoot, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  for (const [file, text] of Object.entries(files)) await put(file, text);
  async function query(filePath: string, operation: LspOperation, token = "", tw = false) {
    const rows = files[filePath]!.split("\n");
    const line = rows.findIndex((row) => row.includes(token));
    const character = rows[line]!.indexOf(token);
    return manager.query({
      workspaceRoot,
      filePath,
      operation,
      position: { line, character },
      ...(tw ? { query: "tailwind" } : {}),
    });
  }
  return { query, put };
}
test("Vue literal bindings, CSS modules, scoped imports and reverse impact", async (t) => {
  const { query, put } = await fixture(t, {
    "Alias.vue":
      '<script setup>import { useCssModule } from "vue"; const classes=useCssModule()</script>\n<template><p :class="classes.hero"/></template>\n<style module>.hero{color:red}</style>',
    "Card.vue": [
      '<script setup>import css from "./card.module.css"</script>',
      "<template>𠮷<div :class=\"[{ active: flag }, ok ? 'yes' : 'no', $style.badge, ui['box'], css.row, 'shared', 'a-' + key]\"/></template>",
      "<style scoped>.active,.yes,.no,.badge,.box,.row { color: red }</style>",
      "<style module>.badge{color:blue}</style>",
      '<style module="ui">.box{color:blue}</style>',
      '<style src="./main.css" scoped/>',
    ].join("\r\n"),
    "card.module.css": ".row{color:blue}",
    "main.css": '@import "./shared.css";',
    "shared.css": '@import "./main.css";\n.shared {color:red}',
    "Other.vue": '<template><p class="shared"/></template><style src="./shared.css"/>',
    "Unrelated.vue": '<template><p class="shared"/></template><style>.shared{color:pink}</style>',
    "Missing.vue": '<template><p class="shared"/></template><style src="../outside.css"/>',
  });
  for (const [token, file, line] of [
    ["active", "Card.vue", 3],
    ["yes", "Card.vue", 3],
    ["no", "Card.vue", 3],
    ["badge", "Card.vue", 4],
    ["box", "Card.vue", 5],
    ["row", "card.module.css", 1],
    ["shared", "shared.css", 2],
    ["./main.css", "main.css", 1],
  ] as const) {
    const result = await query("Card.vue", "goToDefinition", token);
    assert.deepEqual(
      result.locations?.map((l) => [l.file_path, l.range?.start.line]),
      [[file, line]],
      token + JSON.stringify(result),
    );
  }
  for (const file of ["Card.vue", "shared.css"]) {
    const refs = await query(file, "findReferences", file === "Card.vue" ? "shared" : "shared {");
    assert.ok(refs.reasons?.includes("workspace_incomplete"), JSON.stringify(refs));
    assert.deepEqual([...new Set(refs.locations?.map((l) => l.file_path))].sort(), [
      "Card.vue",
      "Other.vue",
      "shared.css",
    ]);
  }
  const fromAlias = await query("Alias.vue", "goToDefinition", "hero");
  assert.equal(fromAlias.locations?.[0]?.range?.start.line, 3);
  const impact = await query("shared.css", "impact", "shared {");
  assert.ok(JSON.stringify(impact).includes("Other.vue"), JSON.stringify(impact));
  assert.equal((await query("Missing.vue", "goToDefinition", "shared")).locations?.length, 0);
  await put("shared.css", ".gone {color:red}");
  assert.equal((await query("Card.vue", "goToDefinition", "shared")).locations?.length, 0);
});

test("Tailwind static config, v4 imports and conditional class branches", async (t) => {
  const { query } = await fixture(t, {
    "legacy/tailwind.config.ts":
      'export default { theme:{extend:{colors:{brand:{500:"#123456"}}, spacing:{gutter:"2rem"},screens:{wide:"1100px"}}}}; throw Error("must never run")',
    "legacy/style.css": "@tailwind utilities;",
    "legacy/App.vue":
      "<template><div :class=\"[ok ? 'flex' : 'block', {'bg-brand-500': ok}, 'p-gutter', 'wide:grid']\"/></template>",
    "v4/assets.css":
      '@config "./tailwind.config.js"; @theme { --color-brand: #abcdef; } .card { @apply bg-brand bg-custom; }',
    "v4/tailwind.config.js": 'module.exports={theme:{extend:{colors:{brand:"red",custom:"blue"}}}}',
    "modern/style.css": '@import "tailwindcss";\n@import "./theme.css";',
    "modern/theme.css": "@theme { --color-mint: #00ffaa; --spacing-panel: 3rem; }",
    "modern/App.vue": '<template><div class="bg-mint px-panel"/></template>',
  });
  for (const [dir, token, file, value] of [
    ["legacy", "bg-brand-500", "tailwind.config.ts", "#123456"],
    ["legacy", "p-gutter", "tailwind.config.ts", "2rem"],
    ["legacy", "wide:grid", "tailwind.config.ts", "1100px"],
    ["modern", "bg-mint", "theme.css", "#00ffaa"],
    ["modern", "px-panel", "theme.css", "3rem"],
  ] as const) {
    const path = dir + "/App.vue";
    const result = await query(path, "goToDefinition", token, true);
    assert.equal(result.locations?.[0]?.file_path, dir + "/" + file, JSON.stringify(result));
    assert.ok((await query(path, "hover", token, true)).hover?.text.includes(value), token);
  }
  assert.match(
    (await query("v4/assets.css", "hover", "bg-brand", true)).hover?.text ?? "",
    /#abcdef/,
  );
  assert.match(
    (await query("v4/assets.css", "hover", "bg-custom", true)).hover?.text ?? "",
    /blue/,
  );
  assert.equal((await query("legacy/App.vue", "diagnostics", "", true)).diagnostics?.length, 0);
});
test("offline schema closure validates nested fields and keeps unrelated files syntax-only", async (t) => {
  const bad = {
    "package.json": '{"engines":{"node":12}}',
    "tsconfig.build.json": '{"compilerOptions":{"paths":{"x":true}}}',
    "jsconfig.json": '{"compilerOptions":{"checkJs":42}}',
    "Cargo.toml": '[package]\nname="demo"\nversion="1.0.0"\n[profile.release]\nopt-level=true',
    "pyproject.toml": '[project]\nname="demo"\nversion="1.0.0"\ndependencies=42',
  };
  const { query } = await fixture(t, {
    ...bad,
    "missing/Cargo.toml": "[package]\nversion.workspace = true",
    "typed/package.json": '{"prettier":{"printWidth":"no"}}',
    "valid/Cargo.toml":
      '[package]\nname="demo"\nversion="1.0.0"\n[dependencies]\nserde={version="1",features=["derive"]}',
    "valid/pyproject.toml": '[project]\nname="demo"\nversion="1.0.0"\ndependencies=["a"]',
    "other.toml": "x=true",
    "other.json": '{"engines":{"node":12}}',
  });
  assert.match(
    JSON.stringify((await query("missing/Cargo.toml", "diagnostics")).diagnostics),
    /name/,
  );
  assert.match(
    JSON.stringify((await query("typed/package.json", "diagnostics")).diagnostics),
    /number|integer/i,
  );
  for (const file of Object.keys(bad)) {
    const result = await query(file, "diagnostics");
    assert.ok(result.diagnostics?.length, file + JSON.stringify(result));
    if (file.endsWith(".toml"))
      assert.ok(
        result.diagnostics.some(
          (d) => d.range.start.line === bad[file as keyof typeof bad].split("\n").length,
        ),
        JSON.stringify(result),
      );
  }
  for (const file of ["valid/Cargo.toml", "valid/pyproject.toml", "other.toml", "other.json"])
    assert.deepEqual((await query(file, "diagnostics")).diagnostics, [], file);
});
