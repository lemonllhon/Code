import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LspQuery } from "@lcode/contracts";
import { createLspManager } from "./index.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));
const consumers = 1200;
const writeBatch = 32;

test(
  "large TS project bounds references without losing direct navigation or serving stale results",
  { timeout: 90000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-lsp-scale-"));
    const manager = createLspManager([
      {
        id: "typescript",
        command: process.execPath,
        args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
        tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
        extensions: { ".ts": "typescript" },
      },
    ]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });
    const write = (name: string, text: string) => writeFile(join(root, name), text);
    await write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }),
    );
    await write("lib.ts", "export const source = 17;");
    const consumer = `import {source} from "./lib";\nexport const item = source;`;
    for (let i = 0; i < consumers; i += writeBatch) {
      await Promise.all(
        Array.from({ length: Math.min(writeBatch, consumers - i) }, (_, n) =>
          write("input" + (i + n) + ".ts", consumer),
        ),
      );
    }
    const last = "input" + (consumers - 1) + ".ts";
    const target = { workspaceRoot: root, filePath: last, position: { line: 1, character: 20 } };
    const run = async (operation: LspQuery["operation"], count = 1) => {
      const started = performance.now();
      const results = await Promise.all(
        Array.from({ length: count }, () => manager.query({ ...target, operation })),
      );
      t.diagnostic(
        [consumers, operation, count, Math.round(performance.now() - started) + "ms"].join(" "),
      );
      for (const copy of results.slice(1)) assert.deepEqual(copy, results[0]);
      return results[0]!;
    };
    assert.equal((await run("goToDefinition")).locations?.[0]?.file_path, "lib.ts");
    const references = await manager.query({
      workspaceRoot: root,
      filePath: "lib.ts",
      operation: "findReferences",
      position: { line: 0, character: 14 },
    });
    assert.equal(references.status, "partial");
    assert.equal(references.locations?.length, 100);
    assert.ok(references.reasons?.includes("request_limit"));
    assert.ok(Buffer.byteLength(JSON.stringify(references)) <= 65536);
    assert.match((await run("hover", 8)).hover!.text, /17/);
    await write("lib.ts", "\nexport const source = 42;");
    manager.invalidate(root);
    assert.equal((await run("goToDefinition")).locations?.[0]?.range?.start.line, 2);
    assert.match((await run("hover")).hover!.text, /42/);
  },
);
