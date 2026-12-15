import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

for (const size of [2001, 10000]) {
  test("offline style impact across " + size + " components", async (t) => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-scale-vue-"));
    const manager = createLspManager(await bundledServers(process.env));
    t.after(async () => {
      await manager.close();
      await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
    });
    const files = Array.from(
      { length: size },
      (_, i) => "src/" + String(i).padStart(5, "0") + ".vue",
    );
    const last = files.at(-1)!;
    await mkdir(join(workspaceRoot, "src"));
    await writeFile(join(workspaceRoot, "shared.css"), ".card-ok{}");
    const consumer =
      '<template><p :class="\'card-\' + tone"/></template><script setup>const tone="ok"</script><style src="../shared.css"/>';
    const unrelated = '<template><p class="card-ok"/></template><style>.card-ok{}</style>';
    async function groups(task: (name: string) => Promise<void>) {
      for (let i = 0; i < size; i += 32) await Promise.all(files.slice(i, i + 32).map(task));
    }
    await groups(async (name) =>
      writeFile(join(workspaceRoot, name), name === last ? consumer : unrelated),
    );
    const textHits: string[] = [];
    const start = performance.now();
    await groups(async (name) => {
      if ((await readFile(join(workspaceRoot, name), "utf8")).includes("card-ok"))
        textHits.push(name);
    });
    t.diagnostic(
      JSON.stringify({
        textMs: Math.round(performance.now() - start),
        falsePositives: textHits.length,
        missed: Number(!textHits.includes(last)),
        bytes: Buffer.byteLength(JSON.stringify(textHits)),
      }),
    );
    async function query(stage: string) {
      const begin = performance.now();
      const result = await manager.query({
        workspaceRoot,
        filePath: "shared.css",
        operation: "findReferences",
        position: { line: 0, character: 1 },
      });
      const hits = result.locations
        ?.filter((loc) => loc.file_path !== "shared.css")
        .map((loc) => loc.file_path);
      t.diagnostic(
        JSON.stringify({
          stage,
          ms: Math.round(performance.now() - begin),
          hits,
          bytes: Buffer.byteLength(JSON.stringify(result)),
        }),
      );
      assert.ok(result.reasons?.includes("workspace_incomplete"));
      return hits;
    }
    const cold = await query("cold");
    const warm = await query("warm");
    await writeFile(join(workspaceRoot, last), unrelated);
    assert.deepEqual(await query("edit"), []);
    await writeFile(join(workspaceRoot, last), consumer);
    const restored = await query("restore");
    await unlink(join(workspaceRoot, last));
    assert.deepEqual(await query("delete"), []);
    assert.deepEqual([cold, warm, restored], [[last], [last], [last]]);
  });
}
