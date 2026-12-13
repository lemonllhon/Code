import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import type { LspOperation } from "@lcode/shared";
import { LanguageConnection } from "./connection.js";
import { createLspManager } from "./index.js";
import { vueServer } from "./vue.js";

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
  assert.equal(server.reuse, true);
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
      definition.locations?.map(({ file_path, range }) => [file_path, range.start]),
      [["App.vue", { line: 3, character: 7 }]],
    );
    const refs = await query("findReferences", 2, "title");
    assert.deepEqual(
      refs.locations?.map(({ file_path, range }) => [file_path, range.start]),
      [
        ["App.vue", { line: 3, character: 7 }],
        ["App.vue", { line: 7, character: component[6]!.indexOf("title") + 1 }],
      ],
    );
    const imported = await query("goToDefinition", 2, "useTitle");
    assert.deepEqual(
      imported.locations?.map(({ file_path, range }) => [file_path, range.start]),
      [["composable.ts", { line: 1, character: 17 }]],
    );
    const impl = await query("goToImplementation", 4, "read()");
    assert.deepEqual(
      impl.locations?.map(({ file_path }) => file_path),
      ["reader.ts"],
    );
    assert.match((await query("hover", 2, "title")).hover!.text, /42/);
    const cleanDiag = await manager.query({
      operation: "diagnostics",
      workspaceRoot,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });
    assert.equal(cleanDiag.status, "empty");
    await writeFile(
      join(workspaceRoot, "App.vue"),
      [...component.slice(0, 5), "const bad: number = 'oops';", ...component.slice(5)].join(
        "\r\n",
      ),
    );
    const errDiag = await manager.query({
      operation: "diagnostics",
      workspaceRoot,
      filePath: "App.vue",
      position: { line: 0, character: 0 },
    });
    assert.equal(errDiag.status, "ok");
    assert.ok(errDiag.diagnostics?.some((d) => d.severity === 1 && /string.*number/i.test(d.message)));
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
