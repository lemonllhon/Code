import assert from "node:assert/strict";
import { rename, mkdtemp, writeFile, rm, mkdir, unlink } from "node:fs/promises";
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
  return {
    query,
    put,
    move: (a: string, b: string) => rename(join(workspaceRoot, a), join(workspaceRoot, b)),
    link: (filePath: string, query: string) =>
      manager.query({
        workspaceRoot,
        filePath,
        query,
        operation: "workspaceSymbol",
        position: { line: 0, character: 0 },
      }),
    remove: (file: string) => unlink(join(workspaceRoot, file)),
  };
}
test("finite Vue bindings preserve source positions, alternatives and Volar identifiers", async (t) => {
  const { query } = await fixture(t, {
    "App.vue": [
      "<template>𠮷<div :class=\"['card-' + tone, `bg-${on ? 'red' : 'blue'}`, 'raw-' + user()]\"/></template>",
      '<script setup lang="ts">const tone = on ? "good" : "bad" as const</script>',
      "<style>.card-good{}\n.card-bad{}\n.raw-user{}</style>",
    ].join("\r\n"),
    "style.css": '@import "tailwindcss"; @theme { --color-red: red; --color-blue: blue; }',
  });
  const defs = await query("App.vue", "goToDefinition", "card-");
  assert.deepEqual(defs.locations?.map((l) => l.range?.start.line).sort(), [3, 4]);
  const refs = await query("App.vue", "findReferences", "card-good");
  const hit = refs.locations?.find((l) => l.range?.start.line === 1);
  assert.ok(hit?.range);
  assert.equal(hit.range.end.character - hit.range.start.character, 5);
  assert.equal(
    (await query("App.vue", "goToDefinition", "tone")).locations?.[0]?.range?.start.line,
    2,
  );
  assert.equal((await query("App.vue", "findReferences", "raw-user")).locations?.length, 1);
  const hover = await query("App.vue", "hover", "bg-", true);
  assert.match(hover.hover?.text ?? "", /red/);
  assert.match(hover.hover?.text ?? "", /blue/);
  assert.equal((await query("App.vue", "goToDefinition", "bg-", true)).locations?.length, 2);
});

test("Vue typed prop alternatives respect scope and reject uncertain or over-budget combinations", async (t) => {
  const { query } = await fixture(t, {
    "Typed.vue": [
      '<script setup lang="ts">const props = defineProps<{size:"sm"|"lg"; mode?: "dark"; name: string}>()</script>',
      '<template><i :class="`base card-${props.size}`"/>',
      '<i v-for="props in rows" :class="`card-${props.size}`"/>',
      '<i :class="[`mode-${props.mode}`, `name-${props.name}`, `x-${props.size}${props.size}${props.size}${props.size}${props.size}`]"/></template>',
      "<style>.base{} .card-sm{} .card-lg{} .mode-dark{} .name-a{} .x-smsmsmsmsm{}</style>",
    ].join("\n"),
  });
  const defs = await query("Typed.vue", "goToDefinition", "card-");
  assert.equal(defs.locations?.length, 2, JSON.stringify(defs));
  assert.equal((await query("Typed.vue", "goToDefinition", "base")).locations?.length, 1);
  for (const [token, expected] of [
    ["card-sm", 2],
    ["mode-dark", 1],
    ["name-a", 1],
    ["x-smsmsmsmsm", 1],
  ] as const)
    assert.equal(
      (await query("Typed.vue", "findReferences", token)).locations?.length,
      expected,
      token,
    );
});

test("setup imports, ref, reactive, computed and class helpers remain static candidates", async (t) => {
  const { query, put } = await fixture(t, {
    "types.ts": 'export interface Shape { size:"sm"|"lg" }',
    "Rich.vue": [
      '<script setup lang="ts">',
      'import type { Shape as Props } from "./types"',
      'import {computed, reactive, ref} from "vue"',
      'import cx from "clsx"; import {cva} from "class-variance-authority"',
      "const props=defineProps<Props>()",
      'const state=reactive({tone:"red"})',
      'const weight=ref("bold")',
      "const look=computed(()=>`card-${props.size}`)",
      'const button=cva ("btn",{variants:{tone:{primary:"primary",danger:"danger"}}})',
      "</script>",
      '<template><p :class="cx(look, weight, state.tone, button({tone:t}), {active:ok})"/>',
      '<i :class="`box-${props.size}`"/></template>',
      "<style>.red{} .bold{} .card-sm{} .card-lg{} .active{} .btn{} .primary{} .danger{} .box-sm{} .box-lg{}</style>",
    ].join("\n"),
  });
  for (const name of [
    "card-sm",
    "card-lg",
    ".red",
    ".bold",
    ".primary",
    ".danger",
    ".btn",
    ".active",
  ]) {
    const result = await query("Rich.vue", "findReferences", name);
    assert.ok(
      result.locations?.some((loc) => loc.range?.start.line === 11),
      name + JSON.stringify(result),
    );
  }
  assert.equal((await query("Rich.vue", "goToDefinition", "box-")).locations?.length, 2);
  await put("types.ts", 'export interface Shape {size:"sm"}');
  assert.equal((await query("Rich.vue", "goToDefinition", "box-")).locations?.length, 1);
});
test("large Vue search finds late computed consumers and refreshes their dependencies", async (t) => {
  const files: Record<string, string> = { "shared.css": ".card-good{color:red}" };
  for (let i = 0; i < 2000; i++)
    files["dir" + (i % 200) + "/Other" + i + ".vue"] =
      '<template><i class="card-good"/></template><style src="./unrelated.css"/>' +
      " ".repeat(1100);
  const late = "zz/src/Late.vue";
  files[late] =
    "<template><i :class=\"`card-${active ? 'good' : 'bad'}`\"/></template><style src=\"../../shared.css\"/>";
  const { query, put, remove } = await fixture(t, files);
  const refs = () => query("shared.css", "findReferences", "card-good");
  const start = performance.now();
  const result = await refs();
  t.diagnostic("2001 components, first query " + Math.round(performance.now() - start) + " ms");
  assert.ok(result.reasons?.includes("workspace_incomplete"));
  assert.deepEqual(result.locations?.map((l) => l.file_path).sort(), ["shared.css", late]);
  await put(late, files[late]!.replace("shared.css", "absent.css"));
  assert.deepEqual(
    (await refs()).locations?.map((l) => l.file_path),
    ["shared.css"],
  );
  await remove(late);
  assert.deepEqual(
    (await refs()).locations?.map((l) => l.file_path),
    ["shared.css"],
  );
});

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

test("dynamic and implicit components are bounded local candidates", async (t) => {
  const { query } = await fixture(t, {
    "Main.vue": "<template><component :is=\"ok ? 'HelloCard' : 'Other'\"/><MyPanel/></template>",
    "components/HelloCard.vue": "<template>hello</template>",
    "components/MyPanel.vue": "<template>panel</template>",
  });
  for (const name of ["HelloCard", "MyPanel"])
    assert.ok(
      (await query("Main.vue", "goToDefinition", name)).locations?.some(
        (loc) => loc.file_path === "components/" + name + ".vue",
      ),
    );
});

test("typed class consumers follow type edits and directory moves", async (t) => {
  const { query, put, move } = await fixture(t, {
    "shared.css": ".btn-sm{} .btn-lg{}",
    "src/Card.vue":
      '<script setup lang="ts">import type { Props } from "../types";const props=defineProps<Props>()</script><template><i :class="`btn-${props.size}`"/></template><style src="../shared.css"/>',
    "types.ts": 'export type Props = { size:"sm" }',
  });
  const consumers = async (token: string) =>
    (await query("shared.css", "findReferences", token)).locations
      ?.filter((l) => l.file_path.endsWith(".vue"))
      .map((l) => l.file_path);
  assert.deepEqual(await consumers("btn-sm"), ["src/Card.vue"]);
  await put("types.ts", 'export type Props = { size:"lg" }');
  assert.deepEqual(await consumers("btn-sm"), []);
  assert.deepEqual(await consumers("btn-lg"), ["src/Card.vue"]);
  await move("src", "other");
  assert.deepEqual(await consumers("btn-lg"), ["other/Card.vue"]);
});
test("link query through an authorized anchor returns bounded cross-language candidates", async (t) => {
  const { link } = await fixture(t, {
    "app.css": ".ok{}",
    "api.ts": 'fetch("/users")',
    "App.java": '@GetMapping("/users")',
  });
  const result = await link("app.css", "link:http:/users");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.locations?.map((l) => l.file_path).sort(), ["App.java", "api.ts"]);
});
