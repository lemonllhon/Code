import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createLspManager, type InstalledLspServer } from "./index.js";
import { queryDocumentSymbols, queryWorkspaceSymbols } from "./symbols.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));
const tsServer: InstalledLspServer = {
  id: "typescript",
  command: process.execPath,
  args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
  tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
  extensions: { ".ts": "typescript" },
};

test("real TypeScript supports goToTypeDefinition, documentSymbol, workspaceSymbol and symbolName snapping", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-lsp-symbols-"));
  const manager = createLspManager([tsServer]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const notes = [
    ["找不到/库/例/样本.ts:3:12", "找不到[path redacted]"],
    ["读取/用户/乙/应用/文件.ts:10:2失败", "读取[path redacted]失败"],
    ["Open /tmp/project name/file with spaces.ts in editor", "Open [path redacted] in editor"],
  ] as const;
  await Promise.all([
    writeFile(
      join(workspaceRoot, "notes.ts"),
      notes.map(([doc], i) => `/** ${doc} */\nexport const note${i} = ${i};`).join("\n"),
    ),
    writeFile(
      join(workspaceRoot, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, module: "ESNext" } }),
    ),
    writeFile(
      join(workspaceRoot, "types.ts"),
      "export interface UserProfile {\n  id: string;\n  displayName: string;\n}\n",
    ),
    writeFile(
      join(workspaceRoot, "service.ts"),
      [
        'import type { UserProfile } from "./types";',
        "/** Secret path note: C:\\Users\\alice\\private\\keys.txt and /home/alice/secret.env */",
        "export function loadUserProfile(id: string): UserProfile {",
        '  return { id, displayName: "Ada" };',
        "}",
        'const currentProfile = loadUserProfile("1");',
        "export const greeting = currentProfile.displayName;",
      ].join("\n"),
    ),
  ]);

  // symbolName snapping without manual column calculation
  const typeDef = await manager.query({
    operation: "goToTypeDefinition",
    workspaceRoot,
    filePath: "service.ts",
    position: { line: 5, character: 0 },
    symbolName: "currentProfile",
  });
  assert.equal(typeDef.status, "ok");
  assert.equal(typeDef.locations?.[0]?.file_path, "types.ts");
  assert.equal(typeDef.locations?.[0]?.range?.start.line, 1);

  // real TypeScript hover redacts ordinary absolute paths in doc comments
  const docHover = await manager.query({
    operation: "hover",
    workspaceRoot,
    filePath: "service.ts",
    position: { line: 2, character: 0 },
    symbolName: "loadUserProfile",
  });
  assert.equal(docHover.status, "partial");
  assert.ok(docHover.reasons?.includes("scope_filtered"));
  assert.doesNotMatch(docHover.hover?.text ?? "", /alice|keys\.txt|secret\.env/iu);
  assert.match(docHover.hover?.text ?? "", /\[path redacted\]/);

  // 每条注释单独查询，避免其他路径已触发的 scope_filtered 掩盖漏判。
  for (const [i, [, expected]] of notes.entries()) {
    const result = await manager.query({
      operation: "hover",
      workspaceRoot,
      filePath: "notes.ts",
      position: { line: i * 2 + 1, character: 0 },
      symbolName: `note${i}`,
    });
    assert.ok(result.hover?.text.endsWith(expected), result.hover?.text);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.reasons, ["scope_filtered"]);
    assert.equal(result.truncated, false);
  }

  // missing symbolName on line fails cleanly before sending bogus column 0
  await assert.rejects(
    manager.query({
      operation: "hover",
      workspaceRoot,
      filePath: "service.ts",
      position: { line: 5, character: 0 },
      symbolName: "nonExistentSymbol",
    }),
    { code: "invalid_position" },
  );

  // documentSymbol requires no cursor
  const docSyms = await manager.query({
    operation: "documentSymbol",
    workspaceRoot,
    filePath: "service.ts",
    position: { line: 0, character: 0 },
  });
  assert.equal(docSyms.status, "ok");
  const loadFn = docSyms.locations?.find((loc) => loc.name === "loadUserProfile");
  assert.ok(loadFn, JSON.stringify(docSyms.locations));
  assert.equal(loadFn.kind, "function");
  assert.equal(loadFn.range?.start.line, 3);

  // workspaceSymbol searches across files strictly inside workspaceRoot
  const wsSyms = await manager.query({
    operation: "workspaceSymbol",
    workspaceRoot,
    filePath: "service.ts",
    position: { line: 0, character: 0 },
    query: "UserProfile",
  });
  assert.equal(wsSyms.status, "ok");
  assert.ok(
    wsSyms.locations?.some((loc) => loc.file_path === "types.ts" && loc.name === "UserProfile"),
    JSON.stringify(wsSyms.locations),
  );
});

test("real TypeScript hover preserves deprecation advice and literal declarations with URIs", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-lsp-hover-"));
  const manager = createLspManager([tsServer]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const filePath = "inline.ts";
  await writeFile(
    join(workspaceRoot, filePath),
    [
      "/** @deprecated use newFn instead file:///private/old.ts */",
      "export function oldFn() {}",
      'export const uri = "file:///private/value.ts";',
    ].join("\n"),
  );
  for (const [line, symbolName, expected] of [
    [1, "oldFn", /@deprecated.*use newFn instead \[path redacted\]/u],
    [2, "uri", /const uri: "\[path redacted\]"/u],
  ] as const) {
    await t.test(symbolName, async () => {
      const result = await manager.query({
        operation: "hover",
        workspaceRoot,
        filePath,
        position: { line, character: 0 },
        symbolName,
      });
      assert.match(result.hover?.text ?? "", expected);
      assert.doesNotMatch(JSON.stringify(result), /file:|private|old\.ts|value\.ts/iu);
      assert.equal(result.status, "partial");
      assert.deepEqual(result.reasons, ["scope_filtered"]);
      assert.equal(result.truncated, false);
    });
  }
});

test("workspaceSymbol preserves multiple positionless symbols in one file without fabricating 1:1", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-ws-norng-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "mod.ts");
  await writeFile(file, "export const Alpha = 1;\nexport const Beta = 2;\n");
  const uri = pathToFileURL(file).href;
  const connection = {
    async request() {
      return [
        { name: "Alpha", kind: 14, location: { uri } },
        { name: "Beta", kind: 14, location: { uri } },
      ];
    },
  };
  const result = await queryWorkspaceSymbols(
    connection as never,
    { workspaceSymbolProvider: true },
    "a",
    root,
    new AbortController().signal,
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(result.locations, [
    { file_path: "mod.ts", name: "Alpha", kind: "constant" },
    { file_path: "mod.ts", name: "Beta", kind: "constant" },
  ]);
});

test("documentSymbol rejects foreign-file SymbolInformation entries with scope_filtered", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-docsym-scope-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fileA = join(root, "a.ts");
  const fileB = join(root, "b.ts");
  await Promise.all([
    writeFile(fileA, "export const A = 1;\n"),
    writeFile(fileB, "export const B = 2;\n"),
  ]);
  const uriA = pathToFileURL(fileA).href;
  const uriB = pathToFileURL(fileB).href;
  const span = { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } };
  const connection = {
    async request() {
      return [{ name: "ForeignA", kind: 14, location: { uri: uriA, range: span } }];
    },
  };
  const result = await queryDocumentSymbols(
    connection as never,
    { documentSymbolProvider: true },
    uriB,
    root,
    new AbortController().signal,
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.locations, []);
  assert.deepEqual(result.reasons, ["scope_filtered"]);
});
