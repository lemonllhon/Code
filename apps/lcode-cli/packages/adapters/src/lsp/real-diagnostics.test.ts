import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createLspManager, type InstalledLspServer } from "./index.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));

async function project(t: TestContext, server: InstalledLspServer, file: string) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-diagnostics-"));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const filePath = join(workspaceRoot, file);
  return async (text: string) => {
    await writeFile(filePath, text);
    const result = await manager.query({
      operation: "diagnostics",
      workspaceRoot,
      filePath,
      position: { line: 0, character: 0 },
    });
    assert.equal(result.operation, "diagnostics");
    assert.ok(result.version && result.version > 0);
    assert.equal(result.truncated, false);
    assert.ok(!JSON.stringify(result).includes("lcode-diagnostics-"));
    return result;
  };
}

test("real TypeScript reports semantic errors, a clean edit and a new syntax error on one connection", async (t) => {
  const query = await project(
    t,
    {
      id: "typescript",
      command: process.execPath,
      args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
      tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
      extensions: { ".ts": "typescript" },
    },
    "诊断 file.ts",
  );
  const bad = await query("export const x: string = 42;\n");
  assert.equal(bad.status, "ok");
  const mismatch = bad.diagnostics!.find((d) => d.code === "2322");
  assert.equal(mismatch?.severity, 1);
  assert.deepEqual(mismatch?.range, {
    start: { line: 1, character: 14 },
    end: { line: 1, character: 15 },
  });
  const clean = await query(`export const x: string = "ok";\n`);
  assert.equal(clean.status, "empty");
  assert.deepEqual(clean.diagnostics, []);
  const syntax = await query("\nexport const x = ;\n");
  assert.ok(syntax.diagnostics?.some((d) => d.code === "1109" && d.range.start.line === 2));
  assert.ok(!syntax.diagnostics?.some((d) => d.code === "2322"));
  assert.ok(bad.version! < clean.version! && clean.version! < syntax.version!);
  const suggestions = await query("const a = (x: string) => 1;\n");
  assert.ok(suggestions.diagnostics?.some((d) => d.code === "6133" && d.severity === 4));
});

test("real basedpyright publishes only the current version after each edit", async (t) => {
  const query = await project(
    t,
    {
      id: "basedpyright",
      basedpyright: true,
      reuse: false,
      command: process.execPath,
      args: [require.resolve("basedpyright/langserver.index.js"), "--stdio"],
      extensions: { ".py": "python" },
    },
    "sample.py",
  );
  const bad = await query("x: str = 42\n");
  assert.equal(bad.status, "ok");
  const mismatch = bad.diagnostics!.find((d) => d.code === "reportAssignmentType");
  assert.equal(mismatch?.severity, 1);
  assert.deepEqual(mismatch?.range, {
    start: { line: 1, character: 10 },
    end: { line: 1, character: 12 },
  });
  const clean = await query(`x: str = "ok"\n`);
  assert.equal(clean.status, "empty");
  assert.deepEqual(clean.diagnostics, []);
  const missing = await query("print(missing)\n");
  assert.ok(missing.diagnostics?.some((d) => d.code === "reportUndefinedVariable"));
  assert.ok(!missing.diagnostics?.some((d) => d.code === "reportAssignmentType"));
});
