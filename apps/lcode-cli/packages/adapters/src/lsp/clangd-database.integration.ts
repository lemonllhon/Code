import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

for (const layout of ["regular", "workspace-link", "external-link"]) {
  test(`clangd applies only authorized nested .cache databases: ${layout}`, async (t) => {
    const server = (await bundledServers(process.env)).find((s) => s.id === "clangd");
    if (!server) return t.skip("Missing bundled clangd");
    const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-clangd-db-")));
    const workspaceRoot = join(base, "project");
    const pkg = join(workspaceRoot, "pkg");
    const cache = join(pkg, ".cache");
    const filePath = join("pkg", "main.cpp");
    const file = join(workspaceRoot, filePath);
    const manager = createLspManager([server]);
    t.after(async () => {
      await manager.close();
      await rm(base, { recursive: true, force: true, maxRetries: 3 });
    });
    await mkdir(cache, { recursive: true });
    await writeFile(
      file,
      [
        "#if FROM_DATABASE",
        "const int value = 42;",
        "#else",
        'const char* value = "fallback";',
        "#endif",
        "int main() { return value; }",
      ].join("\n"),
    );
    const authorized = layout !== "external-link";
    const out = layout === "regular" ? cache : join(authorized ? workspaceRoot : base, "out");
    await mkdir(out, { recursive: true });
    const database = join(out, "compile_commands.json");
    await writeFile(
      database,
      JSON.stringify([
        { directory: pkg, file, arguments: ["clang++", "-DFROM_DATABASE=1", "-c", file] },
      ]),
    );
    if (out !== cache) {
      try {
        await symlink(database, join(cache, "compile_commands.json"), "file");
      } catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
          return t.skip("File symlinks unavailable");
        throw error;
      }
    }
    const target = { workspaceRoot, filePath, position: { line: 5, character: 20 } };
    const definition = await manager.query({ ...target, operation: "goToDefinition" });
    assert.equal(definition.locations?.[0]?.range?.start.line, authorized ? 2 : 4);
    const result = await manager.query({ ...target, operation: "diagnostics" });
    if (authorized) assert.equal(result.status, "empty");
    else assert.ok(result.diagnostics?.some((item) => item.severity === 1));
  });
}
