import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test from "node:test";
import type { LspOperation } from "@lcode/shared";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { LspInputSchema } from "@lcode/contracts";

test("offline services resolve scoped references and report invalid inputs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-offline-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const files: Record<string, string> = {
    "child/pom.xml":
      "<project><parent><relativePath>../pom.xml</relativePath></parent><version>\u0024{versionKey}</version></project>",
    "detached/pom.xml":
      "<project><parent><relativePath/></parent><version>\u0024{versionKey}</version></project>",
    "unsafe.xml": '<!DOCTYPE data SYSTEM "https://invalid.invalid/dtd"><data><broken></data>',
    "bad.yml": "foo: [oops",
    "repeat.yml": "a: &x 1\nb: *x\nc: &x 2\nd: *x",
    "unknown.json": '{"$schema":"https://invalid.invalid/unknown","foo":,}',
    "cycle.json": '{"$schema":"./cycle.json","$ref":"#"}',
    "missing.scss": '@import "./absent.scss";',
    "nested.scss": "$tone: red;\n.a { $tone: blue;\ncolor: $tone; }",
    "child/Cargo.toml":
      '[package]\nname = "child"\nversion.workspace = true\n[dependencies]\nfoo = { workspace=true }',
    "other/Cargo.toml": "[dependencies]\nfoo=42",
    "page.html": '<div class="grid"></div>',
    "view.jsx": '<div className="flex"/>',
    "dynamic.vue": '<div :class="flex"></div>',
    "other/package.json": "{}",
    "other/plain.html": '<div class="flex"/>',
    "legacy/tailwind.config.cjs": 'throw Error("never run")',
    "legacy/view.jsx": '<div className="flex"/>',
    "unsafe.sh": 'source "$(echo ./lib.sh)"\nhello',
    "links.md":
      "[missing](../outside.md)\n[remote](https://invalid.invalid/)\n[here](#hello)\n# Hello",
    "app.yml": "a: &x 1\nb: *x\n---\na: &x 2\nb: *x\nc: ${a:3}",
    "pom.xml": "<project><properties><versionKey>1</versionKey></properties></project>",
    "mod/pom.xml":
      "<project><properties><versionKey>2</versionKey></properties><version>${versionKey}</version></project>",
    "A.xml": '<mapper namespace="a"><resultMap id="Base"/></mapper>',
    "B.xml": '<mapper namespace="b"><resultMap id="Base"/><select resultMap="a.Base"/></mapper>',
    "package.json": '{"scripts":42}',
    "tsconfig.json": '// comment\n{"compilerOptions":{"strict":"yes",},}',
    "ok.jsonc": '// comment\n{"ok":true,}',
    "bad.json": '// comment\n{"ok":true,}',
    "style.css": '@import "tailwindcss";\n@theme { --color-brand: red; }\n.a { @apply bg-brand; }',
    "a.css": ":root { --tone: red; } .a { color: var(--tone); }",
    "a.scss": "$tone: red; .a { color: $tone; }",
    "a.less": "@tone: red; .a { color: @tone; }",
    "bad.css": "a { color: ;",
    "Cargo.toml": "[package]\nname = 42",
    "bad.toml": "a = 1\na = 2",
    "guide.md": "# 标题\n# 标题\n",
    "README.md": "# Hello\n[ok](guide.md#标题-1)\n[bad](guide.md#missing)\n```\n[x](bad.md)\n```",
    "lib.sh": "hello() { echo ok; }",
    "main.sh": 'source ./lib.sh\nname=ok\nhello "$name"',
    "bad.bash": "if true; then",
    "App.vue": '<template><div class="flex block bg-brand" /></template>',
    "view.tsx": 'export const view = <div className="flex" />;',
  };
  for (const [file, text] of Object.entries(files)) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  async function query(filePath: string, operation: LspOperation, token = "", query?: string) {
    const rows = files[filePath]!.split("\n");
    const line = token ? rows.findLastIndex((row) => row.includes(token)) : 0;
    const character = token ? rows[line]!.lastIndexOf(token) : 0;
    return manager.query({
      workspaceRoot: root,
      filePath,
      operation,
      position: { line, character },
      ...(query ? { query } : {}),
    });
  }
  for (const id of ["json", "css", "toml", "markdown", "bash", "tailwind"])
    assert.ok(
      servers.some((s) => s.id === id),
      id,
    );
  for (const [file, token, target, line] of [
    ["app.yml", "*x", "app.yml", 4],
    ["app.yml", "a:3", "app.yml", 4],
    ["child/pom.xml", "versionKey", "pom.xml", 1],
    ["repeat.yml", "*x", "repeat.yml", 3],
    ["nested.scss", "$tone", "nested.scss", 2],
    ["B.xml", "Base", "A.xml", 1],
    ["README.md", "guide.md#标题", "guide.md", 2],
    ["main.sh", "hello", "lib.sh", 1],
    ["main.sh", "name", "main.sh", 2],
    ["a.css", "--tone", "a.css", 1],
    ["a.scss", "$tone", "a.scss", 1],
    ["a.less", "@tone", "a.less", 1],
  ] as const) {
    const result = await query(file, "goToDefinition", token);
    assert.ok(
      result.locations?.some((loc) => loc.file_path === target && loc.range?.start.line === line),
      file + JSON.stringify(result),
    );
  }
  assert.equal((await query("app.yml", "findReferences", "*x")).locations?.length, 2);
  assert.equal((await query("pom.xml", "findReferences", "versionKey>1")).locations?.length, 2);
  for (const file of [
    "unknown.json",
    "unsafe.xml",
    "bad.yml",
    "missing.scss",
    "other/Cargo.toml",
    "package.json",
    "tsconfig.json",
    "bad.json",
    "bad.css",
    "Cargo.toml",
    "bad.toml",
    "bad.bash",
    "README.md",
  ]) {
    const result = await query(file, "diagnostics");
    assert.ok(result.diagnostics?.length, file + JSON.stringify(result));
    if (file === "README.md")
      assert.deepEqual(
        result.diagnostics.map((d) => d.range.start.line),
        [3],
      );
  }
  assert.equal(
    (await query("detached/pom.xml", "goToDefinition", "versionKey")).locations?.length,
    0,
  );
  assert.equal((await query("unsafe.sh", "goToDefinition", "hello")).locations?.length, 0);
  assert.equal((await query("links.md", "diagnostics")).diagnostics?.length, 1);
  assert.equal((await query("child/Cargo.toml", "diagnostics")).status, "empty");
  await query("cycle.json", "diagnostics");
  assert.equal((await query("ok.jsonc", "diagnostics")).status, "empty");
  for (const file of ["package.json", "a.css", "Cargo.toml", "guide.md", "lib.sh"])
    assert.ok((await query(file, "documentSymbol")).locations?.length, file);
  assert.ok((await query("package.json", "hover", "scripts")).hover?.text);
  const candidates = await query("package.json", "listMembers", '"scripts');
  assert.match(JSON.stringify(candidates), /dependencies/);
  LspInputSchema.parse({
    operation: "hover",
    file_path: "App.vue",
    line: 1,
    character: 24,
    query: "tailwind",
  });
  for (const file of ["App.vue", "view.tsx", "legacy/view.jsx", "view.jsx"])
    assert.match(
      (await query(file, "hover", "flex", "tailwind")).hover?.text ?? "",
      /display:\s*flex/,
    );
  assert.match(
    (await query("page.html", "hover", "grid", "tailwind")).hover?.text ?? "",
    /display:\s*grid/,
  );
  assert.equal((await query("other/plain.html", "hover", "flex", "tailwind")).hover, null);
  assert.equal((await query("dynamic.vue", "hover", "flex", "tailwind")).hover, null);
  assert.equal(
    (await query("style.css", "goToDefinition", "bg-brand", "tailwind")).locations?.[0]?.range
      ?.start.line,
    2,
  );
  assert.ok((await query("App.vue", "diagnostics", "", "tailwind")).diagnostics?.length);
  assert.equal(
    (await query("App.vue", "goToDefinition", "bg-brand", "tailwind")).locations?.[0]?.file_path,
    "style.css",
  );
  assert.ok((await query("view.tsx", "hover", "view")).hover?.text);
});

test("Tailwind Monorepo discovers sibling package config, presets, theme.extend.inset and negative positional utilities", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-tw-monorepo-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const files: Record<string, string> = {
    "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
    "package.json": JSON.stringify({ name: "hoppscotch-mono", private: true }),
    "packages/hoppscotch-ui/ui-preset.ts": [
      "export default {",
      "  theme: {",
      "    extend: {",
      '      spacing: { sidebar: "16rem" },',
      "    },",
      "  },",
      "};",
    ].join("\n"),
    "packages/hoppscotch-selfhost-web/package.json": JSON.stringify({
      name: "@hoppscotch/selfhost-web",
      dependencies: { "@hoppscotch/common": "workspace:*" },
    }),
    "packages/hoppscotch-selfhost-web/tailwind.config.ts": [
      'import preset from "../hoppscotch-ui/ui-preset";',
      "export default defineConfig({",
      "  presets: [preset],",
      '  content: ["../hoppscotch-common/src/**/*.{vue,ts}"],',
      "  theme: {",
      "    extend: {",
      "      inset: {",
      '        upperPrimaryStickyFold: "2.75rem",',
      "      },",
      "    },",
      "  },",
      "});",
    ].join("\n"),
    "packages/hoppscotch-common/package.json": JSON.stringify({
      name: "@hoppscotch/common",
    }),
    "packages/hoppscotch-common/src/components/Panel.vue": [
      "<template>",
      '  <div class="top-upperPrimaryStickyFold -top-upperPrimaryStickyFold inset-x-sidebar" />',
      "</template>",
    ].join("\n"),
  };
  for (const [file, text] of Object.entries(files)) {
    const abs = join(root, file);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
  const panelPath = "packages/hoppscotch-common/src/components/Panel.vue";
  const row = files[panelPath]!.split("\n")[1]!;
  const queryTw = (operation: "hover" | "goToDefinition", token: string) =>
    manager.query({
      workspaceRoot: root,
      filePath: panelPath,
      operation,
      position: { line: 1, character: row.indexOf(token) },
      query: "tailwind",
    });

  const topHover = await queryTw("hover", "top-upperPrimaryStickyFold");
  assert.match(topHover.hover?.text ?? "", /top:\s*2\.75rem;/, JSON.stringify(topHover));
  const topDef = await queryTw("goToDefinition", "top-upperPrimaryStickyFold");
  assert.equal(
    topDef.locations?.[0]?.file_path,
    "packages/hoppscotch-selfhost-web/tailwind.config.ts",
    JSON.stringify(topDef),
  );

  const negHover = await queryTw("hover", "-top-upperPrimaryStickyFold");
  assert.match(
    negHover.hover?.text ?? "",
    /top:\s*calc\(2\.75rem \* -1\);/,
    JSON.stringify(negHover),
  );

  const insetXHover = await queryTw("hover", "inset-x-sidebar");
  assert.match(
    insetXHover.hover?.text ?? "",
    /inset-inline:\s*16rem;/,
    JSON.stringify(insetXHover),
  );
  const insetXDef = await queryTw("goToDefinition", "inset-x-sidebar");
  assert.equal(
    insetXDef.locations?.[0]?.file_path,
    "packages/hoppscotch-ui/ui-preset.ts",
    JSON.stringify(insetXDef),
  );
});

test("Audit-11: Tailwind Monorepo ignores unrelated apps and comments, and preserves ambiguity across directory renames", async (t) => {
  const servers = await bundledServers(process.env);
  const runCase = async (files: Record<string, string>) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-tw-audit11-"));
    const manager = createLspManager(servers);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    for (const [file, text] of Object.entries(files)) {
      const abs = join(root, file);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }
    const panelPath = "packages/common/src/Panel.vue";
    const row = files[panelPath]!.split("\n")[1]!;
    const q = (operation: "hover" | "goToDefinition") =>
      manager.query({
        workspaceRoot: root,
        filePath: panelPath,
        operation,
        position: { line: 1, character: row.indexOf("top-float") },
        query: "tailwind",
      });
    return { hover: await q("hover"), def: await q("goToDefinition") };
  };

  const baseFiles = {
    "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
    "package.json": JSON.stringify({ name: "mono", private: true }),
    "packages/common/package.json": JSON.stringify({ name: "@mono/common" }),
    "packages/common/src/Panel.vue": '<template>\n  <div class="top-float" />\n</template>\n',
  };

  // 1. 仅有无关 shop（即便注释中提及 common）-> 不得命中
  const unrelated = await runCase({
    ...baseFiles,
    "packages/shop/package.json": JSON.stringify({ name: "@mono/shop" }),
    "packages/shop/tailwind.config.ts": [
      "// unrelated app comment mentioning common and @mono/common",
      "export default {",
      '  content: ["./src/**/*.{vue,ts}"],',
      '  theme: { extend: { inset: { float: "9rem" } } },',
      "};",
    ].join("\n"),
  });
  assert.equal(unrelated.hover.hover, null, JSON.stringify(unrelated.hover));
  assert.deepEqual(unrelated.def.locations, []);

  // 2. 仅 admin 关联 common -> 精确返回 3rem 与 admin 配置
  const single = await runCase({
    ...baseFiles,
    "packages/admin/package.json": JSON.stringify({
      name: "@mono/admin",
      dependencies: { "@mono/common": "workspace:*" },
    }),
    "packages/admin/tailwind.config.ts":
      'export default { content: ["../common/src/**/*.{vue,ts}"], theme: { extend: { inset: { float: "3rem" } } } };',
    "packages/shop/package.json": JSON.stringify({ name: "@mono/shop" }),
    "packages/shop/tailwind.config.ts":
      '// common\nexport default { content: ["./src/**/*.{vue,ts}"], theme: { extend: { inset: { float: "9rem" } } } };',
  });
  assert.match(single.hover.hover?.text ?? "", /top:\s*3rem;/);
  assert.doesNotMatch(single.hover.hover?.text ?? "", /9rem/);
  assert.deepEqual(
    single.def.locations?.map((l) => l.file_path),
    ["packages/admin/tailwind.config.ts"],
  );

  // 3. admin 与 shop 同时关联且值冲突 -> 保留两处来源并显式提示歧义；admin 改名 zadmin 结果顺序与值集合完全不变
  const buildConflict = (adminDir: string) => ({
    ...baseFiles,
    [`packages/${adminDir}/package.json`]: JSON.stringify({
      name: `@mono/${adminDir}`,
      dependencies: { "@mono/common": "workspace:*" },
    }),
    [`packages/${adminDir}/tailwind.config.ts`]:
      'export default { content: ["../common/src/**/*.{vue,ts}"], theme: { extend: { inset: { float: "3rem" } } } };',
    "packages/shop/package.json": JSON.stringify({
      name: "@mono/shop",
      dependencies: { "@mono/common": "workspace:*" },
    }),
    "packages/shop/tailwind.config.ts":
      'export default { content: ["../common/src/**/*.{vue,ts}"], theme: { extend: { inset: { float: "9rem" } } } };',
  });
  const conflictA = await runCase(buildConflict("admin"));
  const conflictZ = await runCase(buildConflict("zadmin"));
  for (const res of [conflictA, conflictZ]) {
    const text = res.hover.hover?.text ?? "";
    assert.match(text, /Ambiguous Tailwind token/);
    assert.match(text, /top:\s*3rem;/);
    assert.match(text, /top:\s*9rem;/);
    assert.ok(text.indexOf("3rem") < text.indexOf("9rem"), `deterministic value order: ${text}`);
    assert.equal(res.def.locations?.length, 2, JSON.stringify(res.def));
  }
});
