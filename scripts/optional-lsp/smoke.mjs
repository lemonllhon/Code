import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createLspManager } from "../../apps/lcode-cli/packages/adapters/src/lsp/index.ts";
import { optionalServers } from "../../apps/lcode-cli/packages/adapters/src/lsp/optional.ts";

const [, , root, language = "all"] = process.argv;
assert.ok(
  root && ["all", "java", "csharp"].includes(language),
  "smoke.mjs PACK_ROOT [java|csharp|all]",
);
const servers = await optionalServers(resolve(root), process.env);

for (const [id, name, ext] of [
  ["jdtls", "java", "java"],
  ["csharp-ls", "csharp", "cs"],
]) {
  if (language !== "all" && language !== name) continue;
  test(`${id} offline navigation`, async (t) => {
    const server = servers.find((s) => s.id === id);
    assert.ok(server, `${id} or its SDK not found`);
    const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode offline smoke "));
    const scratch = [];
    const cacheParents = [];
    let cancel;
    const manager = createLspManager([
      {
        ...server,
        async prepare(root) {
          const prepared = await server.prepare(root);
          scratch.push(prepared.cwd);
          const dataIdx = prepared.args.indexOf("-data");
          if (dataIdx >= 0 && prepared.args[dataIdx + 1]) {
            cacheParents.push(resolve(prepared.args[dataIdx + 1], ".."));
          }
          if (cancel) setImmediate(() => cancel.abort());
          return prepared;
        },
      },
    ]);
    t.after(async () => {
      await manager.close();
      await rm(workspaceRoot, { recursive: true, force: true });
      for (const dir of scratch) await assert.rejects(readdir(dir), { code: "ENOENT" });
      for (const dir of cacheParents)
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    });
    const files = {
      Reader: "public interface Reader { int read(); }",
      Local: `public class Local ${ext === "cs" ? ":" : "implements"} Reader { public int read() { return 1; } }`,
      Use: "public class Use { public long run(Reader r) { return r.read(); } }",
      Other: "public class Other { public int read() { return 2; } }",
    };
    const save = (key) => writeFile(join(workspaceRoot, `${key}.${ext}`), files[key]);
    await Promise.all(Object.keys(files).map(save));
    const buildFile = ext === "cs" ? "Ignore.csproj" : "build.gradle";
    await writeFile(
      join(workspaceRoot, buildFile),
      ext === "cs"
        ? '<Project Sdk="Microsoft.NET.Sdk"><Target Name="Forbidden" BeforeTargets="CoreCompile"><Error Text="Project build is disabled" /></Target></Project>'
        : 'throw new GradleException("Project build is disabled")',
    );
    const query = async (operation, file) => {
      const start = performance.now();
      const result = await manager.query({
        operation,
        filePath: `${file}.${ext}`,
        workspaceRoot,
        position: { line: 0, character: files[file].indexOf("read()") + 1 },
      });
      t.diagnostic(`${operation} ${Math.round(performance.now() - start)} ms, ${result.status}`);
      const allowedPartial =
        (operation === "hover" && result.reasons?.includes("scope_filtered")) ||
        (server.workspaceIncompleteOps === "cross_file" &&
          result.reasons?.includes("workspace_incomplete"));
      assert.equal(result.status, allowedPartial ? "partial" : "ok");
      assert.doesNotMatch(result.hover?.text ?? "", /\b(?:file|jdt|jar):\//iu);
      return result;
    };
    for (const [operation, file, target] of [
      ["goToDefinition", "Use", "Reader"],
      ["findReferences", "Reader", "Use"],
      ["goToImplementation", "Reader", "Local"],
    ]) {
      await t.test(operation, async () => {
        const { locations } = await query(operation, file);
        assert.ok(
          locations?.some(
            (l) =>
              l.file_path === `${target}.${ext}` &&
              l.range.start.line === 1 &&
              l.range.start.character === files[target].indexOf("read()") + 1,
          ),
        );
        assert.ok(!locations.some((l) => l.file_path === `Other.${ext}`));
      });
    }
    await t.test("hover and external edit", async () => {
      assert.match((await query("hover", "Use")).hover?.text ?? "", /int/i);
      for (const key of ["Reader", "Local"]) {
        files[key] = files[key].replace("int read", "long read");
        await save(key);
      }
      assert.match((await query("hover", "Use")).hover?.text ?? "", /long/i);
    });
    await t.test("cancel during initialization", async () => {
      manager.invalidate(workspaceRoot);
      cancel = new AbortController();
      await assert.rejects(
        manager.query(
          {
            operation: "hover",
            workspaceRoot,
            filePath: `Use.${ext}`,
            position: { line: 0, character: 6 },
          },
          { signal: cancel.signal },
        ),
        { name: "AbortError" },
      );
    });
    assert.equal(new Set(scratch).size, scratch.length);
    assert.deepEqual(
      (await readdir(workspaceRoot)).sort(),
      [...Object.keys(files).map((key) => `${key}.${ext}`), buildFile].sort(),
    );
  });
}
