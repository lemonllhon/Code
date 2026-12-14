import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { createLiveLsp } from "./live.js";

for (const batch of [false, true]) {
  test(`live TypeScript ${batch ? "batch" : "single"} fences final authorization`, async (t) => {
    const server = (await bundledServers(process.env)).find((s) => s.id === "typescript");
    if (!server) return t.skip("Missing bundled TypeScript server");
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-live-delivery-")));
    const filePath = join(root, "main.ts");
    const manager = createLspManager([server], undefined, () => false);
    let policyRead = 0;
    let finalRead: (() => Promise<void>) | undefined;
    let authorized = true;
    const live = createLiveLsp(async () => {
      // 预热后，每个查询独占一次准入读取与一次最终读取。
      if (++policyRead === 2) await finalRead?.();
      return authorized
        ? { revision: "a", load: async () => ({ ...manager, extensionsFor: () => [".ts"] }) }
        : undefined;
    });
    t.after(async () => {
      await live.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    await writeFile(join(root, "tsconfig.json"), "{}");
    await live.refresh();
    const target = { workspaceRoot: root, filePath };
    const diagnostics = { operation: "diagnostics" as const, position: { line: 0, character: 0 } };
    const hover = { operation: "hover" as const, position: { line: 0, character: 13 } };
    const source = (value: string) =>
      writeFile(filePath, `export const word = ${value};\nexport const value: number = word;\n`);
    let completed = 0;
    const query = async (action?: () => Promise<void>, signal?: AbortSignal) => {
      finalRead = action;
      policyRead = 0;
      const options = { signal, onMeta: () => completed++ };
      if (!batch) return live.query({ ...target, ...diagnostics }, options);
      const [first, second] = await live.queryBatch!(
        { ...target, items: [diagnostics, hover] },
        options,
      );
      assert.ok(first?.ok && second?.ok);
      assert.equal(first.result.sourceHash, undefined);
      return first.result;
    };
    for (const change of ["explicit", "notify", "disk", "dependency", "invalidate only"] as const) {
      await t.test(change, async () => {
        await source("42");
        live.invalidate(root);
        completed = 0;
        let entered = false;
        await assert.rejects(
          query(async () => {
            entered = true;
            if (change === "dependency") live.notifyFilesChanged?.([join(root, "other.ts")], root);
            else if (change === "invalidate only") live.invalidate(root);
            else {
              await source('"new"');
              if (change === "explicit") live.invalidate(root);
              if (change === "notify") live.notifyFilesChanged?.([filePath], root);
            }
          }),
          { code: "source_changed" },
        );
        assert.ok(entered);
        assert.equal(completed, 0);
        const next = await query();
        if (change === "dependency" || change === "invalidate only")
          assert.equal(next.status, "empty");
        else assert.ok(next.diagnostics?.some((d) => String(d.code) === "2322"));
        assert.equal(completed, 1);
      });
    }
    await source("42");
    live.invalidate(root);
    completed = 0;
    const other = join(tmpdir(), "lcode-other-workspace");
    const result = await query(async () => {
      assert.equal(completed, 0);
      live.invalidate(other);
      live.notifyFilesChanged?.([join(other, "main.ts")]);
    });
    assert.equal(result.status, "empty");
    assert.equal(completed, 1);
    const controller = new AbortController();
    await assert.rejects(
      query(async () => controller.abort(), controller.signal),
      { name: "AbortError" },
    );
    assert.equal(completed, 1);
    await assert.rejects(
      query(async () => {
        authorized = false;
      }),
      { code: "unavailable" },
    );
    assert.equal(completed, 1);
  });
}
