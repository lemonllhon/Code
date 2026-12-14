import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import type { LspQuery } from "@lcode/contracts";
import { createLspManager, type InstalledLspServer } from "./index.js";
import { nativeServers } from "./native.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));

async function project(t: TestContext, server: InstalledLspServer, files: Record<string, string>) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-hierarchy-"));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  await Promise.all(
    Object.entries(files).map(([name, text]) => writeFile(join(workspaceRoot, name), text)),
  );
  return (operation: LspQuery["operation"], filePath: string, line: number, token: string) => {
    const character = files[filePath]!.split("\n")[line]!.indexOf(token);
    assert.ok(character >= 0);
    return manager.query({ operation, filePath, workspaceRoot, position: { line, character } });
  };
}

test("real TypeScript follows a direct call in both directions and merges cross-file impact", async (t) => {
  const query = await project(
    t,
    {
      id: "typescript",
      command: process.execPath,
      args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
      tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
      extensions: { ".ts": "typescript" },
    },
    {
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "commonjs" } }),
      "api.ts": "export function load() { return 1; }\nexport interface Reader { read(): number; }",
      "use.ts": `import {load, Reader} from "./api";
export function outer() { return inner(); }
export function inner() { return load() + load(); }
export const use = (x: Reader) => x.read();`,
      "impl.ts": `import {Reader} from "./api";\nexport class Local implements Reader { read() { return 2; } }`,
      "unrelated.ts": "export function load() { return 0; }\nexport const read = load;",
    },
  );
  const incoming = await query("incomingCalls", "api.ts", 0, "load");
  assert.deepEqual(
    incoming.locations?.map(({ file_path, range, name, relation }) => [
      file_path,
      range?.start,
      name,
      relation,
    ]),
    [["use.ts", { line: 3, character: 17 }, "inner", "caller"]],
  );
  const outgoing = await query("outgoingCalls", "use.ts", 2, "inner");
  assert.deepEqual(
    outgoing.locations?.map(({ file_path, range, name, relation }) => [
      file_path,
      range?.start,
      name,
      relation,
    ]),
    [["api.ts", { line: 1, character: 17 }, "load", "callee"]],
  );
  const impact = await query("impact", "api.ts", 1, "read");
  const sites = impact.locations?.map(({ file_path, relation }) => `${file_path}:${relation}`);
  assert.ok(sites?.includes("impl.ts:implementation"));
  assert.ok(sites?.includes("use.ts:reference"));
  assert.ok(!sites?.some((site) => site.startsWith("unrelated.ts:")));
  await assert.rejects(query("subtypes", "api.ts", 1, "Reader"), { code: "unsupported_operation" });
});

test("bundled clangd reports direct supertypes and subtypes, not transitive descendants", async (t) => {
  const assets = resolve(import.meta.dirname, "../../../cli/dist/packages/language-servers");
  const server = (await nativeServers(assets, process.env)).find(({ id }) => id === "clangd");
  if (!server) return t.skip("bundled clangd unavailable");
  const query = await project(t, server, {
    "types.cpp": "struct Base {};\nstruct Child : Base {};\nstruct Leaf : Child {};\n",
  });
  const parents = await query("supertypes", "types.cpp", 1, "Child");
  assert.deepEqual(
    parents.locations?.map(({ range, name, relation }) => [range?.start, name, relation]),
    [[{ line: 1, character: 8 }, "Base", "supertype"]],
  );
  const children = await query("subtypes", "types.cpp", 0, "Base");
  assert.deepEqual(
    children.locations?.map(({ range, name, relation }) => [range?.start, name, relation]),
    [[{ line: 2, character: 8 }, "Child", "subtype"]],
  );
});
