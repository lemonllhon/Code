import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LspOperation } from "@lcode/shared";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

test("Vue maps static classes, embedded styles and diagnostics to the current SFC snapshot", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "vue-styles-"));
  const manager = createLspManager(await bundledServers(process.env));
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 4 });
  });
  const filePath = "Card.vue";
  const path = join(workspaceRoot, filePath);
  const rows = [
    '<script setup lang="ts">',
    "const decoy = '<div class=\"block flex\"/>';",
    'const count: number = "oops";',
    "</script>",
    '<template>𠮷<div class="card flex"><span class="card"/></div><div :class="decoy"/><!-- <b class="card"/> --></template>',
    "<style scoped>/* 𠮷 */ .card:hover { color: red; }</style>",
    '<style lang="scss" scoped>$tone: red; .wrap { .card { color: $tone; } }</style>',
    '<style lang="less">@tone: blue; .other { color: @tone; }</style>',
    "<style module>.card { color: blue; }</style>",
    '<style src="./x.css"></style>',
    '<style lang="stylus">.card { invalid }</style>',
    "<style>.broken { color: ; width: v-bind(count); }</style>",
    '<style>@import "tailwindcss"; @theme { --color-brand: red; } .button { @apply bg-brand; }</style>',
  ];
  const save = () => writeFile(path, rows.join("\r\n"));
  await save();
  function query(operation: LspOperation, line = 0, token = "", tailwind = false) {
    const character = token ? rows[line]!.lastIndexOf(token) : 0;
    assert.ok(character >= 0, token);
    return manager.query({
      workspaceRoot,
      filePath,
      operation,
      position: { line, character },
      ...(tailwind ? { query: "tailwind" } : {}),
    });
  }
  const binding = await query("goToDefinition", 11, "count");
  assert.ok(
    binding.locations?.some((item) => item.range?.start.line === 3),
    JSON.stringify(binding),
  );
  assert.match((await query("hover", 2, "count")).hover?.text ?? "", /number/);
  const defs = await query("goToDefinition", 4, "card flex");
  assert.deepEqual(
    defs.locations?.map((loc) => loc.range?.start),
    [5, 6].map((line) => ({ line: line + 1, character: rows[line]!.indexOf("card") + 1 })),
  );
  const refs = await query("findReferences", 5, "card");
  assert.deepEqual(refs.locations?.map((loc) => loc.range?.start.line).sort(), [5, 5, 6, 7]);
  assert.match((await query("hover", 4, "card flex")).hover?.text ?? "", /scoped/);
  for (const [line, name] of [
    [6, "$tone"],
    [7, "@tone"],
  ] as const) {
    const result = await query("goToDefinition", line, name);
    assert.deepEqual(result.locations?.[0]?.range?.start, {
      line: line + 1,
      character: rows[line]!.indexOf(name) + 1,
    });
    assert.equal((await query("findReferences", line, name)).locations?.length, 2);
  }
  assert.ok(
    (await query("documentSymbol")).locations?.some(
      (loc) => loc.name === ".card:hover" && loc.range?.start.line === 6,
    ),
  );
  const issues = (await query("diagnostics")).diagnostics ?? [];
  assert.ok(issues.some((d) => d.range.start.line === 3 && d.source === "vue"));
  assert.ok(
    issues.some((d) => d.range.start.line === 12 && d.source === "css"),
    JSON.stringify(issues),
  );
  assert.ok(!issues.some((d) => d.range.start.line === 13), JSON.stringify(issues));
  assert.equal(
    (await query("goToDefinition", 8, "card")).locations?.some(
      (loc) => loc.range?.start.line === 5,
    ),
    false,
  );
  assert.equal((await query("hover", 1, "flex", true)).hover, null);
  assert.match((await query("hover", 4, "flex", true)).hover?.text ?? "", /display:\s*flex/);
  assert.equal((await query("diagnostics", 0, "", true)).diagnostics?.length, 0);
  assert.equal(
    (await query("goToDefinition", 12, "bg-brand", true)).locations?.[0]?.range?.start.line,
    13,
  );
  rows[5] = "<style>.gone { color: red; }</style>";
  rows[11] = "<style>.fixed { color: blue; }</style>";
  await save();
  assert.equal((await query("goToDefinition", 4, "card flex")).locations?.length, 1);
  assert.ok(!(await query("diagnostics")).diagnostics?.some((d) => d.source === "css"));
});
