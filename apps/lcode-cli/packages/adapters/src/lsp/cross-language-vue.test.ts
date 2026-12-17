import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { LanguageConnection } from "./connection.js";
import { bundledServers } from "./discovery.js";
import { textPreview } from "./edit-preview.js";
import { createLspManager } from "./index.js";
import { initialize } from "./query-document.js";
import { createCanonicalUriKeyResolver } from "./uri-key.js";

async function writeTree(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
}

function buildHoppscotchFixture(): Record<string, string> {
  return {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "Bundler",
        allowJs: true,
        strict: true,
        baseUrl: ".",
        paths: {
          "@helpers/*": ["src/helpers/*"],
          "~/*": ["src/*"],
        },
      },
      include: ["src/**/*.ts", "src/**/*.js", "src/**/*.vue"],
    }),
    "src/helpers/editorutils.ts": [
      "export function getEditorLangForMimeType(mimeType: string): string {",
      '  return mimeType.includes("json") ? "json" : "plain";',
      "}",
      "export function unrelatedHelper(): number {",
      "  return 1;",
      "}",
    ].join("\n"),
    "src/helpers/other.ts": [
      "export function getEditorLangForMimeType(mimeType: string): string {",
      '  return "other:" + mimeType;',
      "}",
    ].join("\n"),
    "src/helpers/editorutils.spec.js": [
      'import { getEditorLangForMimeType } from "./editorutils";',
      "const describe = (_label, fn) => fn();",
      'describe("getEditorLangForMimeType", () => {',
      '  getEditorLangForMimeType("application/json");',
      '  getEditorLangForMimeType("text/plain");',
      "});",
    ].join("\n"),
    "src/components/http/RawBody.vue": [
      '<script setup lang="ts">',
      'import { getEditorLangForMimeType } from "@helpers/editorutils";',
      'const lang = getEditorLangForMimeType("application/json");',
      "</script>",
      "<template><div>{{ lang }}</div></template>",
    ].join("\n"),
    "src/components/http/authorization/ASAP.vue": [
      '<script setup lang="ts">',
      "import {",
      "  getEditorLangForMimeType,",
      '} from "~/helpers/editorutils";',
      'const lang = getEditorLangForMimeType("text/plain");',
      "</script>",
      "<template><span>{{ lang }}</span></template>",
    ].join("\n"),
    "src/components/AliasConsumer.vue": [
      '<script setup lang="ts">',
      'import { getEditorLangForMimeType as resolveMime } from "@helpers/editorutils";',
      'const lang = resolveMime("application/json");',
      "</script>",
      "<template><p>{{ lang }}</p></template>",
    ].join("\n"),
    "src/components/Other.vue": [
      '<script setup lang="ts">',
      'import { getEditorLangForMimeType } from "../helpers/other";',
      'const otherLang = getEditorLangForMimeType("text/xml");',
      "</script>",
      "<template><p>{{ otherLang }}</p></template>",
    ].join("\n"),
    "src/components/UnrelatedImport.vue": [
      '<script setup lang="ts">',
      'import { unrelatedHelper } from "@helpers/editorutils";',
      "const value = unrelatedHelper();",
      "</script>",
      "<template><p>{{ value }}</p></template>",
    ].join("\n"),
  };
}

test("P1-001: TS cross-language references, impact and rename cover unopened Vue aliases without cross-editing same-name modules", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-ts-vue-cross-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeTree(root, buildHoppscotchFixture());

  const target = {
    workspaceRoot: root,
    filePath: "src/helpers/editorutils.ts",
    position: { line: 0, character: 16 },
  };
  const expectedFiles = [
    "src/components/AliasConsumer.vue",
    "src/components/http/RawBody.vue",
    "src/components/http/authorization/ASAP.vue",
    "src/helpers/editorutils.spec.js",
    "src/helpers/editorutils.ts",
  ];

  const refs = await manager.query({ ...target, operation: "findReferences" });
  assert.equal(refs.status, "ok", JSON.stringify(refs));
  assert.deepEqual(
    [...new Set(refs.locations?.map((loc) => loc.file_path))].sort(),
    expectedFiles,
    JSON.stringify(refs.locations),
  );
  // editorutils.spec.js 第 3 行 describe("getEditorLangForMimeType", ...) 字符串字面量不得计入符号引用
  const specLines = (refs.locations ?? [])
    .filter((loc) => loc.file_path === "src/helpers/editorutils.spec.js")
    .map((loc) => loc.range?.start.line);
  assert.deepEqual(
    specLines.sort((a, b) => (a ?? 0) - (b ?? 0)),
    [1, 4, 5],
  );

  const impact = await manager.query({ ...target, operation: "impact" });
  assert.equal(impact.status, "ok", JSON.stringify(impact));
  assert.deepEqual(
    [...new Set(impact.locations?.map((loc) => loc.file_path))].sort(),
    expectedFiles,
  );

  const rename = await manager.query({
    ...target,
    operation: "previewRename",
    query: "resolveEditorLanguage",
  });
  assert.equal(rename.status, "ok", JSON.stringify(rename));
  assert.ok(rename.preview?.patch);
  assert.ok(rename.preview?.digest);
  assert.deepEqual(rename.preview.files.map((f) => f.file_path).sort(), expectedFiles);
  assert.doesNotMatch(rename.preview.patch, /Other\.vue/);
  assert.doesNotMatch(rename.preview.patch, /UnrelatedImport\.vue/);
  assert.match(rename.preview.patch, /resolveEditorLanguage as resolveMime/);
});

test("P1-001 fail-closed: blocks rename preview as partial when Vue server is unavailable or a Vue alias is unverified", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-ts-vue-blocked-"));
  const allServers = await bundledServers(process.env);
  const tsOnlyManager = createLspManager(allServers.filter((s) => s.id !== "vue"));
  const fullManager = createLspManager(allServers);
  t.after(async () => {
    await tsOnlyManager.close();
    await fullManager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeTree(root, buildHoppscotchFixture());

  const target = {
    workspaceRoot: root,
    filePath: "src/helpers/editorutils.ts",
    position: { line: 0, character: 16 },
  };

  // 场景 A：Vue 语言服务不可用时，findReferences 与 previewRename 均须标为 partial + workspace_incomplete 且不得产出可执行 patch/digest
  const noVueRefs = await tsOnlyManager.query({ ...target, operation: "findReferences" });
  assert.equal(noVueRefs.status, "partial", JSON.stringify(noVueRefs));
  assert.ok(noVueRefs.reasons?.includes("workspace_incomplete"));

  const noVueRename = await tsOnlyManager.query({
    ...target,
    operation: "previewRename",
    query: "resolveEditorLanguage",
  });
  assert.equal(noVueRename.status, "partial", JSON.stringify(noVueRename));
  assert.ok(noVueRename.reasons?.includes("workspace_incomplete"));
  assert.equal(noVueRename.preview?.patch, undefined);
  assert.equal(noVueRename.preview?.digest, undefined);
  assert.match(noVueRename.preview?.text ?? "", /RawBody\.vue|ASAP\.vue/);

  // 场景 B：存在无法被 tsconfig 解析的损坏别名导入组件，即使启用 Vue 服务也必须阻断不完整重命名
  await writeTree(root, {
    "src/components/BrokenAlias.vue": [
      '<script setup lang="ts">',
      'import { getEditorLangForMimeType } from "@unmapped/editorutils";',
      'const broken = getEditorLangForMimeType("text/plain");',
      "</script>",
      "<template><p>{{ broken }}</p></template>",
    ].join("\n"),
  });
  fullManager.notifyFilesChanged?.([join(root, "src/components/BrokenAlias.vue")], root);

  const brokenRename = await fullManager.query({
    ...target,
    operation: "previewRename",
    query: "resolveEditorLanguage",
  });
  assert.equal(brokenRename.status, "partial", JSON.stringify(brokenRename));
  assert.ok(brokenRename.reasons?.includes("workspace_incomplete"));
  assert.equal(brokenRename.preview?.patch, undefined);
  assert.equal(brokenRename.preview?.digest, undefined);
  assert.match(brokenRename.preview?.text ?? "", /BrokenAlias\.vue/);
});

test("P2 Vue server: supports concurrent multi-document state, resilient didChange, and includeDeclaration:false", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-vue-multidoc-"));
  const servers = await bundledServers(process.env);
  const vue = servers.find((s) => s.id === "vue");
  assert.ok(vue, "bundled vue server must be available");
  await writeTree(root, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
      include: ["*.vue", "*.ts"],
    }),
    "util.ts": "export function formatLabel(v: number): string { return String(v); }\n",
    "A.vue": [
      '<script setup lang="ts">',
      'import { formatLabel } from "./util";',
      "const aLabel = formatLabel(1);",
      "</script>",
      "<template><p>{{ aLabel }}</p></template>",
    ].join("\n"),
    "B.vue": [
      '<script setup lang="ts">',
      'import { formatLabel } from "./util";',
      "const bLabel = formatLabel(2);",
      "</script>",
      "<template><p>{{ bLabel }}</p></template>",
    ].join("\n"),
  });

  const signal = new AbortController().signal;
  const conn = await LanguageConnection.start(vue, root, signal);
  t.after(async () => {
    await conn.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await initialize(conn, signal, vue);

  const uriUtil = pathToFileURL(join(root, "util.ts")).href;
  const uriA = pathToFileURL(join(root, "A.vue")).href;
  const uriB = pathToFileURL(join(root, "B.vue")).href;

  conn.notify("textDocument/didOpen", {
    textDocument: {
      uri: uriUtil,
      languageId: "typescript",
      version: 1,
      text: "export function formatLabel(v: number): string { return String(v); }\n",
    },
  });
  conn.notify("textDocument/didOpen", {
    textDocument: {
      uri: uriA,
      languageId: "vue",
      version: 1,
      text: '<script setup lang="ts">\nimport { formatLabel } from "./util";\nconst aLabel = formatLabel(1);\n</script>\n<template><p>{{ aLabel }}</p></template>',
    },
  });
  conn.notify("textDocument/didOpen", {
    textDocument: {
      uri: uriB,
      languageId: "vue",
      version: 1,
      text: '<script setup lang="ts">\nimport { formatLabel } from "./util";\nconst bLabel = formatLabel(2);\n</script>\n<template><p>{{ bLabel }}</p></template>',
    },
  });

  // 同时打开三个文档后，各自 hover 均保持独立可用
  const hoverA = (await conn.request(
    "textDocument/hover",
    { textDocument: { uri: uriA }, position: { line: 2, character: 7 } },
    signal,
  )) as { contents?: { value?: string } } | null;
  const hoverB = (await conn.request(
    "textDocument/hover",
    { textDocument: { uri: uriB }, position: { line: 2, character: 7 } },
    signal,
  )) as { contents?: { value?: string } } | null;
  assert.match(hoverA?.contents?.value ?? "", /string/);
  assert.match(hoverB?.contents?.value ?? "", /string/);

  // 发送异常/增量 didChange 与旧版本号请求后，已打开文档状态不得被清空
  conn.notify("textDocument/didChange", {
    textDocument: { uri: uriA, version: 2 },
    contentChanges: [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, text: "x" },
    ],
  });
  conn.notify("textDocument/didChange", {
    textDocument: { uri: uriA, version: 1 },
    contentChanges: [{ text: "stale" }],
  });
  const hoverAfterBadChange = (await conn.request(
    "textDocument/hover",
    { textDocument: { uri: uriA }, position: { line: 2, character: 7 } },
    signal,
  )) as { contents?: { value?: string } } | null;
  assert.match(hoverAfterBadChange?.contents?.value ?? "", /string/);

  // includeDeclaration: false 必须精确排除声明位置，同时保留跨文件引用
  const refsWithDecl = (await conn.request(
    "textDocument/references",
    {
      textDocument: { uri: uriUtil },
      position: { line: 0, character: 17 },
      context: { includeDeclaration: true },
    },
    signal,
  )) as Array<{ uri: string; range: { start: { line: number } } }>;
  const refsWithoutDecl = (await conn.request(
    "textDocument/references",
    {
      textDocument: { uri: uriUtil },
      position: { line: 0, character: 17 },
      context: { includeDeclaration: false },
    },
    signal,
  )) as Array<{ uri: string; range: { start: { line: number } } }>;
  assert.ok(
    refsWithDecl.length > refsWithoutDecl.length,
    "includeDeclaration:false must drop declaration",
  );
  assert.equal(
    refsWithoutDecl.some((item) => item.uri.toLowerCase() === uriUtil.toLowerCase()),
    false,
    JSON.stringify(refsWithoutDecl),
  );
  assert.ok(refsWithoutDecl.some((item) => item.uri.toLowerCase() === uriA.toLowerCase()));
  assert.ok(refsWithoutDecl.some((item) => item.uri.toLowerCase() === uriB.toLowerCase()));
});

test("P2 rename preview limits report explicit actionable error messages", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-rename-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const req = {
    operation: "previewRename" as const,
    workspaceRoot: root,
    filePath: "f0.ts",
    position: { line: 0, character: 0 },
    query: "renamed",
  };
  const manyFiles: Record<string, unknown[]> = {};
  for (let i = 0; i < 21; i++) {
    manyFiles[pathToFileURL(join(root, `f${i}.ts`)).href] = [];
  }
  await assert.rejects(
    textPreview({ changes: manyFiles }, req, signal, "Rename → renamed"),
    /20-file limit/,
  );

  const oneFile = pathToFileURL(join(root, "f0.ts")).href;
  const manyEdits = Array.from({ length: 201 }, () => ({
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    newText: "x",
  }));
  await assert.rejects(
    textPreview({ changes: { [oneFile]: manyEdits } }, req, signal, "Rename → renamed"),
    /200-edit limit/,
  );
});

test("Audit-01: TS member/type/barrel-reexport references, impact and rename cover Vue across all 3 tsconfig setups", async (t) => {
  const servers = await bundledServers(process.env);
  const configs: Array<[string, string | null]> = [
    ["no-tsconfig", null],
    [
      "ts-only-tsconfig",
      JSON.stringify({
        compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
        include: ["*.ts"],
      }),
    ],
    [
      "ts-and-vue-tsconfig",
      JSON.stringify({
        compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
        include: ["*.ts", "*.vue"],
      }),
    ],
  ];

  for (const [label, tsconfig] of configs) {
    const root = await mkdtemp(join(tmpdir(), `lcode-audit01-${label}-`));
    const manager = createLspManager(servers);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    await writeTree(root, {
      ...(tsconfig ? { "tsconfig.json": tsconfig } : {}),
      "base.ts": [
        "export interface Api {",
        "  calcValue(): number;",
        "}",
        "export const obj: Api = {",
        "  calcValue() {",
        "    return 7;",
        "  },",
        "};",
      ].join("\n"),
      "barrel.ts": 'export * from "./base";\n',
      "other.ts": "export const obj = { calcValue() { return 99; } };\n",
      "App.vue": [
        '<script setup lang="ts">',
        'import { obj } from "./base";',
        "const val = obj.calcValue();",
        "</script>",
        "<template><p>{{ val }}</p></template>",
      ].join("\n"),
      "TypeConsumer.vue": [
        '<script setup lang="ts">',
        'import type { Api } from "./base";',
        "function readApi(api: Api) { return api.calcValue(); }",
        "</script>",
        "<template><p>{{ readApi }}</p></template>",
      ].join("\n"),
      "BarrelConsumer.vue": [
        '<script setup lang="ts">',
        'import * as b from "./barrel";',
        "const bVal = b.obj.calcValue();",
        "</script>",
        "<template><p>{{ bVal }}</p></template>",
      ].join("\n"),
      "Other.vue": [
        '<script setup lang="ts">',
        'import { obj } from "./other";',
        "const oVal = obj.calcValue();",
        "</script>",
        "<template><p>{{ oVal }}</p></template>",
      ].join("\n"),
      "LocalObj.vue": [
        '<script setup lang="ts">',
        "const local = { calcValue() { return 0; } };",
        "const lVal = local.calcValue();",
        "</script>",
        "<template><p>{{ lVal }}</p></template>",
      ].join("\n"),
    });

    const target = {
      workspaceRoot: root,
      filePath: "base.ts",
      position: { line: 4, character: 2 },
    };
    const expected = ["App.vue", "BarrelConsumer.vue", "TypeConsumer.vue", "base.ts"];

    const refs = await manager.query({ ...target, operation: "findReferences" });
    assert.equal(refs.status, "ok", `${label} refs: ${JSON.stringify(refs)}`);
    assert.deepEqual(
      [...new Set(refs.locations?.map((l) => l.file_path))].sort(),
      expected,
      `${label} refs files`,
    );

    const impact = await manager.query({ ...target, operation: "impact" });
    assert.equal(impact.status, "ok", `${label} impact: ${JSON.stringify(impact)}`);
    assert.deepEqual(
      [...new Set(impact.locations?.map((l) => l.file_path))].sort(),
      expected,
      `${label} impact files`,
    );

    const rename = await manager.query({
      ...target,
      operation: "previewRename",
      query: "compute",
    });
    assert.equal(rename.status, "ok", `${label} rename: ${JSON.stringify(rename)}`);
    assert.ok(rename.preview?.patch);
    assert.ok(rename.preview?.digest);
    assert.deepEqual(
      rename.preview.files.map((f) => f.file_path).sort(),
      expected,
      `${label} rename files`,
    );
    assert.doesNotMatch(rename.preview.patch, /Other\.vue/);
    assert.doesNotMatch(rename.preview.patch, /LocalObj\.vue/);
  }
});

test("Audit-02: unedited Vue subclass blocks conflicting superclass rename while allowing safe rename without touching Vue", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-audit02-vue-sub-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await writeTree(root, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
      include: ["*.ts", "*.vue"],
    }),
    "base.ts": [
      "export class Base {",
      "  calcValue() {",
      "    return 1;",
      "  }",
      "}",
      "export function read(x: Base) {",
      "  return x.calcValue();",
      "}",
    ].join("\n"),
    "App.vue": [
      '<script setup lang="ts">',
      'import { Base, read } from "./base";',
      "class Derived extends Base {",
      "  other() {",
      "    return 2;",
      "  }",
      "}",
      "const out = read(new Derived());",
      "</script>",
      "<template><p>{{ out }}</p></template>",
    ].join("\n"),
  });

  const target = {
    workspaceRoot: root,
    filePath: "base.ts",
    position: { line: 1, character: 2 },
  };
  await assert.rejects(manager.query({ ...target, operation: "previewRename", query: "other" }), {
    code: "unsupported_operation",
  });

  const safe = await manager.query({ ...target, operation: "previewRename", query: "fresh" });
  assert.equal(safe.status, "ok", JSON.stringify(safe));
  assert.deepEqual(
    safe.preview?.files.map((f) => f.file_path),
    ["base.ts"],
  );
  assert.doesNotMatch(safe.preview?.patch ?? "", /App\.vue/);
});

test("macOS APFS & symlink URI keys normalize case-insensitive volumes while keeping case-sensitive volumes distinct", async () => {
  const realBase = join(tmpdir(), "private-var-sim", "base.ts");
  const aliasBase = join(tmpdir(), "symlink-var-sim", "Base.ts");
  const distinctUpper = join(tmpdir(), "private-var-sim", "Base.ts");
  const realBaseUri = pathToFileURL(realBase).href;
  const aliasBaseUri = pathToFileURL(aliasBase).href;
  const distinctUpperUri = pathToFileURL(distinctUpper).href;

  // 模拟 macOS 默认大小写不敏感 APFS + /var -> /private/var 符号链接
  const apfsInsensitive = createCanonicalUriKeyResolver({
    sampleUri: realBaseUri,
    async realpathFn(p) {
      return p.replace("symlink-var-sim", "private-var-sim");
    },
    async statFn() {
      return { dev: 1n, ino: 42n };
    },
  });
  assert.equal(await apfsInsensitive(realBaseUri), await apfsInsensitive(aliasBaseUri));
  assert.equal(await apfsInsensitive("untitled:scratch"), "untitled:scratch");

  // 模拟 macOS 大小写敏感 APFS / Linux ext4：仍解析符号链接，但绝不合并 base.ts 与 Base.ts
  const apfsSensitiveDistinctIno = createCanonicalUriKeyResolver({
    sampleUri: realBaseUri,
    async realpathFn(p) {
      return p.replace("symlink-var-sim", "private-var-sim");
    },
    async statFn(p) {
      return p.endsWith("Base.ts") ? { dev: 1n, ino: 99n } : { dev: 1n, ino: 42n };
    },
  });
  assert.notEqual(
    await apfsSensitiveDistinctIno(realBaseUri),
    await apfsSensitiveDistinctIno(distinctUpperUri),
  );
  assert.equal(
    await apfsSensitiveDistinctIno(aliasBaseUri),
    await apfsSensitiveDistinctIno(distinctUpperUri),
  );

  // 模拟大小写敏感卷上互换大小写路径 ENOENT 的常见场景
  const apfsSensitiveEnoent = createCanonicalUriKeyResolver({
    sampleUri: realBaseUri,
    async realpathFn(p) {
      return p;
    },
    async statFn(p) {
      if (p.endsWith("Base.ts")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { dev: 1n, ino: 42n };
    },
  });
  assert.notEqual(
    await apfsSensitiveEnoent(realBaseUri),
    await apfsSensitiveEnoent(distinctUpperUri),
  );
});
