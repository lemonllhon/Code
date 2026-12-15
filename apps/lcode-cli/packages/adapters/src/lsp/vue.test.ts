import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import type { LspOperation } from "@lcode/shared";
import { LanguageConnection } from "./connection.js";
import { createLspManager } from "./index.js";
import { vueServer } from "./vue.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const cliRoot = fileURLToPath(new URL("../../../cli/", import.meta.url));
const require = createRequire(join(cliRoot, "package.json"));
const assets = new URL("../../../../../../scripts/vue-lsp/index.mjs", import.meta.url);

test("offline Vue bundle navigates script setup and template expressions through Volar", async (t) => {
  const { stageVueServer, vueRequiredFiles } = await import(assets.href);
  const fixture = await mkdtemp(join(tmpdir(), "lcode-vue-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const root = join(fixture, "language-servers");
  const workspaceRoot = join(fixture, "Vue project");
  await mkdir(workspaceRoot);
  await assert.rejects(stageVueServer(root, cliRoot), /typescript/i);
  await cp(
    dirname(require.resolve("lcode-typescript-sdk/package.json")),
    join(root, "typescript"),
    {
      recursive: true,
    },
  );
  assert.equal(await vueServer(root), undefined);
  const metadata = await stageVueServer(root, cliRoot);
  const server = await vueServer(root);
  assert.ok(server);
  assert.deepEqual(server.extensions, { ".vue": "vue" });
  assert.equal(server.reuse, supportsRecursiveWatch());
  assert.equal(metadata.id, "vue");
  assert.equal(metadata.version, "3.4.1");
  assert.equal(
    metadata.sha256,
    createHash("sha256")
      .update(await readFile(server.args[0]!))
      .digest("hex"),
  );
  for (const file of vueRequiredFiles) assert.ok((await stat(join(root, file))).isFile(), file);
  assert.match(await readFile(join(root, "vue/LICENSES.txt"), "utf8"), /@vue\/typescript-plugin/);

  const component = [
    '<script setup lang="ts">',
    'import { useTitle, type Reader } from "./composable";',
    "const title = useTitle();",
    "declare const reader: Reader;",
    "const result = reader.read();",
    "</script>",
    "<template><p>𠮷 {{ title }} {{ result }}</p></template>",
  ];
  const dependency = join(workspaceRoot, "composable.ts");
  const source = (value: string) =>
    `export function useTitle() { return ${value} as const; }\nexport interface Reader { read(): string; }`;
  await writeFile(dependency, source("42"));
  await writeFile(join(workspaceRoot, "App.vue"), component.join("\r\n"));
  await writeFile(join(workspaceRoot, "other.ts"), 'export const title = "unrelated";');
  await writeFile(
    join(workspaceRoot, "project-plugin.cjs"),
    'require("node:fs").writeFileSync("plugin-loaded", "unexpected");',
  );
  await writeFile(
    join(workspaceRoot, "reader.ts"),
    'import type { Reader } from "./composable";\nexport class Local implements Reader { read() { return "local"; } }',
  );
  await writeFile(
    join(workspaceRoot, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        plugins: [{ name: "./project-plugin.cjs" }],
      },
      vueCompilerOptions: { plugins: ["./project-plugin.cjs"] },
      include: ["*.vue", "*.ts"],
    }),
  );
  const manager = createLspManager([server]);
  const query = async (operation: LspOperation, line: number, token: string) => {
    const character = component[line]!.indexOf(token);
    assert.ok(character >= 0);
    const start = performance.now();
    const result = await manager.query({
      operation,
      workspaceRoot,
      filePath: "App.vue",
      position: { line, character },
    });
    t.diagnostic(`${operation} ${Math.round(performance.now() - start)} ms`);
    return result;
  };
  try {
    const definition = await query("goToDefinition", 6, "title");
    assert.deepEqual(
      definition.locations?.map(({ file_path, range }) => [file_path, range?.start]),
      [["App.vue", { line: 3, character: 7 }]],
    );
    const refs = await query("findReferences", 2, "title");
    assert.deepEqual(
      refs.locations?.map(({ file_path, range }) => [file_path, range?.start]),
      [
        ["App.vue", { line: 3, character: 7 }],
        ["App.vue", { line: 7, character: component[6]!.indexOf("title") + 1 }],
      ],
    );
    const imported = await query("goToDefinition", 2, "useTitle");
    assert.deepEqual(
      imported.locations?.map(({ file_path, range }) => [file_path, range?.start]),
      [["composable.ts", { line: 1, character: 17 }]],
    );
    const impl = await query("goToImplementation", 4, "read()");
    assert.deepEqual(
      impl.locations?.map(({ file_path }) => file_path),
      ["reader.ts"],
    );
    assert.match((await query("hover", 2, "title")).hover!.text, /42/);
    const lookup = (operation: LspOperation, token: string, query?: string) =>
      manager.query({
        operation,
        workspaceRoot,
        filePath: "App.vue",
        position: { line: 4, character: component[4]!.indexOf(token) + token.length },
        query,
      });
    assert.match((await lookup("signatureHelp", "read(")).hover?.text ?? "", /read\(/);
    assert.match((await lookup("listMembers", "reader.")).hover?.text ?? "", /read/);
    const symbols = await lookup("documentSymbol", "");
    assert.deepEqual(symbols.locations?.find((item) => item.name === "result")?.range?.start, {
      line: 5,
      character: 7,
    });
    assert.equal((await lookup("workspaceSymbol", "", "useTitle")).status, "ok");
    const rename = await lookup("previewRename", "res", "nextResult");
    assert.equal(rename.status, "ok", JSON.stringify(rename));
    assert.match(rename.preview!.text, /nextResult/);
    assert.match(rename.preview!.patch!, /\{\{ nextResult \}\}/);
    const templateRename = await manager.query({
      operation: "previewRename",
      workspaceRoot,
      filePath: "App.vue",
      position: { line: 6, character: component[6]!.indexOf("result") },
      query: "nextResult",
    });
    assert.equal(templateRename.preview?.patch, rename.preview!.patch);
    const invalidRename = await lookup("previewRename", "const result =", "nope");
    assert.equal(invalidRename.status, "empty", JSON.stringify(invalidRename));
    assert.equal((await lookup("previewRename", "", "nope")).status, "empty");
    await writeFile(
      join(workspaceRoot, "App.vue"),
      component.join("\r\n").replace("reader.read()", "reader.reed()"),
    );
    const fixes = await lookup("codeActions", "reader.re");
    assert.match(fixes.preview!.text, /Declare method 'reed'/);
    const fix = await lookup("codeActions", "reader.re", "1");
    assert.match(fix.preview!.patch!, /composable\.ts[\s\S]*reed\(/);
    assert.equal(await readFile(dependency, "utf8"), source("42"));
    await writeFile(join(workspaceRoot, "App.vue"), component.join("\r\n"));
    const cleanDiag = await manager.query({
      operation: "diagnostics",
      workspaceRoot,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });
    assert.equal(cleanDiag.status, "empty");
    await writeFile(
      join(workspaceRoot, "App.vue"),
      [...component.slice(0, 5), "const bad: number = 'oops';", ...component.slice(5)].join("\r\n"),
    );
    const errDiag = await manager.query({
      operation: "diagnostics",
      workspaceRoot,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });
    assert.equal(errDiag.status, "ok");
    assert.ok(
      errDiag.diagnostics?.some((d) => d.severity === 1 && /string.*number/i.test(d.message)),
    );
    await writeFile(join(workspaceRoot, "App.vue"), component.join("\r\n"));
    await writeFile(dependency, source('"updated"'));
    assert.match((await query("hover", 2, "title")).hover!.text, /updated/);
    // 无 tsconfig.json 的 Vue 工程也可正常查询（推断项目）
    await rm(join(workspaceRoot, "tsconfig.json"));
    assert.match((await query("hover", 2, "title")).hover!.text, /updated/);
    await assert.rejects(stat(join(workspaceRoot, "plugin-loaded")), { code: "ENOENT" });
  } finally {
    await manager.close();
  }

  const signal = AbortSignal.timeout(15000);
  const connection = await LanguageConnection.start(server, workspaceRoot, signal);
  try {
    await connection.request("initialize", { processId: process.pid, capabilities: {} }, signal);
    connection.notify("initialized", {});
    for (const method of ["workspace/executeCommand", "tsserver/request", "workspace/applyEdit"]) {
      await assert.rejects(connection.request(method, { command: "reload" }, signal), {
        code: "server_error",
      });
    }
    const uri = pathToFileURL(join(workspaceRoot, "App.vue")).href;
    const params = { textDocument: { uri }, position: { line: 2, character: 6 } };
    await assert.rejects(connection.request("textDocument/hover", params, signal), {
      code: "server_error",
    });
    connection.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "vue", version: 1, text: component.join("\r\n") },
    });
    const change = (version: number, value: string, target = uri) =>
      connection.notify("textDocument/didChange", {
        textDocument: { uri: target, version },
        contentChanges: [{ text: component.join("\r\n").replace("useTitle();", value) }],
      });
    const inspect = () => connection.request("textDocument/hover", params, signal);
    const symbols = () =>
      connection.request("textDocument/documentSymbol", { textDocument: { uri } }, signal);
    assert.match(JSON.stringify(await symbols()), /title/);
    connection.notify("textDocument/didClose", { textDocument: { uri } });
    await assert.rejects(symbols(), { code: "server_error" });
    connection.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "vue", version: 1, text: component.join("\r\n") },
    });
    const diagnostics = () =>
      connection.request("textDocument/diagnostic", { textDocument: { uri } }, signal);
    change(2, "123 as const; const invalid: number = 'bad';");
    change(1, "789 as const;");
    assert.match(JSON.stringify(await symbols()), /invalid/);
    assert.match(JSON.stringify(await diagnostics()), /2322/);
    assert.match(JSON.stringify(await inspect()), /123/);
    change(3, "456 as const;");
    change(2, "789 as const;");
    change(4, "789 as const;", uri + ".vue");
    assert.match(JSON.stringify(await inspect()), /456/);
    assert.doesNotMatch(JSON.stringify(await diagnostics()), /2322/);
    change(4, "456 as const; const invalid: number = 'bad';");
    assert.match(JSON.stringify(await diagnostics()), /2322/);
    const controller = new AbortController();
    const pending = connection.request("textDocument/hover", params, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    await connection.close();
  }
  await rm(join(root, "typescript/lib/typescript.js"));
  assert.equal(await vueServer(root), undefined);
});

test("Vue bridge degrades past 2048 watched files, refreshes same-size/mtime edits, and invalidates node_modules types", async (t) => {
  const { stageVueServer } = await import(assets.href);
  const fixture = await mkdtemp(join(tmpdir(), "lcode-vue-consistency-"));
  let manager: ReturnType<typeof createLspManager> | undefined;
  t.after(async () => {
    await manager?.close();
    await rm(fixture, { recursive: true, force: true });
  });
  const root = join(fixture, "language-servers");
  await cp(
    dirname(require.resolve("lcode-typescript-sdk/package.json")),
    join(root, "typescript"),
    { recursive: true },
  );
  await stageVueServer(root, cliRoot);
  const server = await vueServer(root);
  assert.ok(server);

  // 1. 超过 2048 个受监视辅助文件时不能静默交付旧诊断或旧 Hover
  const largeWs = join(fixture, "large");
  const auxDir = join(largeWs, "aux");
  await mkdir(auxDir, { recursive: true });
  const aFile = join(largeWs, "a.ts");
  const zFile = join(largeWs, "z.ts");
  const appVue = join(largeWs, "App.vue");
  const appSource = [
    '<script setup lang="ts">',
    'import { valA } from "./a";',
    'import { valZ } from "./z";',
    "const x: number = valA;",
    "const y: number = valZ;",
    "</script>",
    "<template><p>{{ x }} {{ y }}</p></template>",
  ].join("\n");
  await Promise.all([
    writeFile(aFile, "export const valA = 123;\n"),
    writeFile(zFile, "export const valZ = 123;\n"),
    writeFile(appVue, appSource),
    writeFile(
      join(largeWs, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
        include: ["**/*.vue", "**/*.ts"],
      }),
    ),
  ]);
  for (let batch = 0; batch < 2100; batch += 100) {
    await Promise.all(
      Array.from({ length: 100 }, (_, offset) => {
        const idx = String(batch + offset).padStart(4, "0");
        return writeFile(join(auxDir, `f${idx}.ts`), `export const n${idx} = ${batch + offset};\n`);
      }),
    );
  }
  manager = createLspManager([server]);

  const diagLarge = () =>
    manager.query({
      operation: "diagnostics",
      workspaceRoot: largeWs,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });
  const hoverLarge = (line: number, symbolName: string) =>
    manager.query({
      operation: "hover",
      workspaceRoot: largeWs,
      filePath: "App.vue",
      position: { line, character: 0 },
      symbolName,
    });

  assert.equal((await diagLarge()).status, "empty");
  // 同时修改位于监视上限前后的 a.ts 与 z.ts，并模拟显式通知
  await Promise.all([
    writeFile(aFile, 'export const valA = "badA";\n'),
    writeFile(zFile, 'export const valZ = "badZ";\n'),
  ]);
  manager.notifyFilesChanged?.([aFile, zFile], largeWs);
  const brokenLarge = await diagLarge();
  assert.equal(brokenLarge.status, "ok", JSON.stringify(brokenLarge));
  assert.equal(
    brokenLarge.diagnostics?.filter((d) => d.severity === 1).length,
    2,
    JSON.stringify(brokenLarge),
  );
  assert.match((await hoverLarge(3, "valA")).hover?.text ?? "", /badA/);
  assert.match((await hoverLarge(4, "valZ")).hover?.text ?? "", /badZ/);

  // 纯外部写盘（不调用 notifyFilesChanged）在超出 2048 监视上限时也必须因降级重建拿到最新值
  await writeFile(zFile, 'export const valZ = "externalZ";\n');
  assert.match((await hoverLarge(4, "valZ")).hover?.text ?? "", /externalZ/);

  // 2. 同大小同 mtime 修改依赖文件 + node_modules 类型声明/源码入口变更 + 整包目录替换均不得沿用旧类型
  const smallWs = join(fixture, "small");
  const pkgDir = join(smallWs, "node_modules", "demo-types");
  const srcPkgDir = join(smallWs, "node_modules", "src-pkg");
  await Promise.all([mkdir(pkgDir, { recursive: true }), mkdir(srcPkgDir, { recursive: true })]);
  const depFile = join(smallWs, "dep.ts");
  const dtsFile = join(pkgDir, "index.d.ts");
  const srcEntryFile = join(srcPkgDir, "index.ts");
  await Promise.all([
    writeFile(depFile, 'export const tag = "111" as const;\n'),
    writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "demo-types", types: "index.d.ts" }),
    ),
    writeFile(dtsFile, "export declare const pkgVal: number;\n"),
    writeFile(
      join(srcPkgDir, "package.json"),
      JSON.stringify({ name: "src-pkg", types: "index.ts", exports: "./index.ts" }),
    ),
    writeFile(srcEntryFile, "export const srcVal: number = 7;\n"),
    writeFile(
      join(smallWs, "App.vue"),
      [
        '<script setup lang="ts">',
        'import { tag } from "./dep";',
        'import { pkgVal } from "demo-types";',
        'import { srcVal } from "src-pkg";',
        "const current = tag;",
        "const count: number = pkgVal;",
        "const fromSrc: number = srcVal;",
        "</script>",
        "<template><p>{{ current }} {{ count }} {{ fromSrc }}</p></template>",
      ].join("\n"),
    ),
    writeFile(
      join(smallWs, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler" },
        include: ["*.vue", "*.ts"],
      }),
    ),
  ]);

  const hoverSmall = () =>
    manager.query({
      operation: "hover",
      workspaceRoot: smallWs,
      filePath: "App.vue",
      position: { line: 4, character: 0 },
      symbolName: "current",
    });
  const diagSmall = () =>
    manager.query({
      operation: "diagnostics",
      workspaceRoot: smallWs,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });

  assert.match((await hoverSmall()).hover?.text ?? "", /111/);
  assert.equal((await diagSmall()).status, "empty");

  // 保持完全一致的文件大小与 mtime
  const beforeStat = await stat(depFile);
  await writeFile(depFile, 'export const tag = "222" as const;\n');
  await utimes(depFile, beforeStat.atime, beforeStat.mtime);
  manager.notifyFilesChanged?.([depFile], smallWs);
  assert.match((await hoverSmall()).hover?.text ?? "", /222/);

  // 修改 node_modules 中的 .d.ts 类型声明
  await writeFile(dtsFile, "export declare const pkgVal: string;\n");
  if (supportsRecursiveWatch()) {
    await delay(150);
  } else {
    manager.notifyFilesChanged?.([dtsFile], smallWs);
  }
  const pkgBroken = await diagSmall();
  assert.equal(pkgBroken.status, "ok", JSON.stringify(pkgBroken));
  assert.ok(
    pkgBroken.diagnostics?.some((d) => /string.*number/i.test(d.message)),
    JSON.stringify(pkgBroken),
  );

  // 整个依赖包目录替换（移出旧包目录，将新包目录整体移入 node_modules/demo-types）
  const replacementPkg = join(fixture, "demo-types-v2");
  await mkdir(replacementPkg, { recursive: true });
  await Promise.all([
    writeFile(
      join(replacementPkg, "package.json"),
      JSON.stringify({ name: "demo-types", types: "index.d.ts" }),
    ),
    writeFile(join(replacementPkg, "index.d.ts"), "export declare const pkgVal: boolean;\n"),
  ]);
  await rename(pkgDir, join(fixture, "demo-types-old"));
  await rename(replacementPkg, pkgDir);
  if (supportsRecursiveWatch()) {
    await delay(150);
  } else {
    manager.notifyFilesChanged?.([pkgDir], smallWs);
  }
  const replacedDiag = await diagSmall();
  assert.equal(replacedDiag.status, "ok", JSON.stringify(replacedDiag));
  assert.ok(
    replacedDiag.diagnostics?.some((d) => /boolean.*number/i.test(d.message)),
    `whole-directory package replacement must update Vue types: ${JSON.stringify(replacedDiag)}`,
  );

  // 修改包内作为类型入口的 index.ts（非 .d.ts）同样必须失效更新
  await writeFile(join(pkgDir, "index.d.ts"), "export declare const pkgVal: number;\n");
  await writeFile(srcEntryFile, 'export const srcVal: string = "changed-src";\n');
  if (supportsRecursiveWatch()) {
    await delay(150);
  } else {
    manager.notifyFilesChanged?.([join(pkgDir, "index.d.ts"), srcEntryFile], smallWs);
  }
  const srcEntryDiag = await diagSmall();
  assert.equal(srcEntryDiag.status, "ok", JSON.stringify(srcEntryDiag));
  assert.ok(
    srcEntryDiag.diagnostics?.some((d) => /string.*number/i.test(d.message)),
    `editing package index.ts type entry must update Vue types: ${JSON.stringify(srcEntryDiag)}`,
  );
});
