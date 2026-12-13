import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLspManager, type InstalledLspServer } from "./index.js";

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
  await Promise.all([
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
    position: { line: 4, character: 0 },
    symbolName: "currentProfile",
  });
  assert.equal(typeDef.status, "ok");
  assert.equal(typeDef.locations?.[0]?.file_path, "types.ts");
  assert.equal(typeDef.locations?.[0]?.range.start.line, 1);

  // missing symbolName on line fails cleanly before sending bogus column 0
  await assert.rejects(
    manager.query({
      operation: "hover",
      workspaceRoot,
      filePath: "service.ts",
      position: { line: 4, character: 0 },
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
  assert.equal(loadFn.range.start.line, 2);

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
