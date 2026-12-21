import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { applyTextEdits } from "./edit-preview-patch.js";
import { queryEditPreview } from "./edit-preview.js";
import { SelfNotifyEchoFilter } from "./workspace-watch-verify.js";
import { SlotFileChangeTracker } from "./workspace-watcher.js";
import { queryWorkspaceDiagnostics } from "./workspace-diagnostics.js";

const signal = new AbortController().signal;
const pos = { line: 1, character: 1 };

function diagnostics(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    range: { start: pos, end: { line: 5, character: 5 } },
    severity: 1,
    code: `D${i}`,
    source: "fixture",
    message: `d${i}`,
  }));
}

test("6-6-34/02 CR-only line endings: rename edits map to the correct line", () => {
  const applied = applyTextEdits("let old;\rlet other;", [
    {
      range: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } },
      newText: "let fresh;",
    },
  ]);
  assert.equal(applied.before, "let old;\nlet other;");
  assert.equal(applied.after, "let old;\nlet fresh;");
});

test("6-6-34/03 Windows lock: existing-but-unreadable is version unknown, never suppressed", async () => {
  const path = join(tmpdir(), "lsp-6634-locked.ts");
  const unknown = {
    exists: true,
    readable: false,
    isDir: false,
    mtimeMs: 10,
    ctimeMs: 10,
    size: 12,
  };
  const filter = new SelfNotifyEchoFilter(async () => unknown);
  filter.mark(path);
  const result = await filter.verifyAndConsume(path);
  assert.equal(
    result.status,
    "changed",
    "two unreadable snapshots must not be treated as same version",
  );

  const readable = {
    exists: true,
    readable: true,
    isDir: false,
    mtimeMs: 10,
    ctimeMs: 10,
    size: 12,
    hash: "a".repeat(64),
  };
  const stable = new SelfNotifyEchoFilter(async () => readable);
  stable.mark(path);
  assert.equal((await stable.verifyAndConsume(path)).status, "suppressed");
});

test("two confirmed deletions suppress the echo without masking a subsequent recreation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-deletion-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "dep.ts");
  const filter = new SelfNotifyEchoFilter();
  filter.mark(file);
  await filter.settleMarks(signal);
  assert.equal((await filter.verifyAndConsume(file, Infinity)).status, "suppressed");
  await writeFile(file, "const v = 2;");
  assert.equal((await filter.verifyAndConsume(file, Infinity)).status, "changed");
});

test("6-6-34/04 native diagnostics use the workspace limit once and retain a bounded prefix", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-native-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "sample.ts");
  await writeFile(file, "export const sample = 1;\n");
  const uri = pathToFileURL(file).href;
  const query = (count: number, long = false) =>
    queryWorkspaceDiagnostics(
      {
        request: async (method: string) => {
          assert.equal(method, "workspace/diagnostic");
          const items = diagnostics(count);
          if (long) for (const row of items) row.message = "中".repeat(1000);
          return { items: [{ uri, kind: "full", items }] };
        },
      } as never,
      { diagnosticProvider: { workspaceDiagnostics: true } },
      root,
      signal,
    );
  for (const count of [50, 51, 70, 100, 103]) {
    const result = await query(count);
    const codes = new Set(result.workspace!.items.map((row) => row.code));
    assert.equal(codes.size, Math.min(count, 100));
    assert.equal(result.truncated, count > 100);
    assert.equal(result.omitted, Math.max(0, count - 100));
    assert.equal(result.status, count > 100 ? "partial" : "ok");
    if (count > 100) assert.ok(result.reasons?.includes("location_limit"));
    else if (count > 50) assert.ok(codes.has("D50"));
  }
  const clipped = await query(51, true);
  assert.ok(clipped.workspace!.items.length > 0);
  assert.equal(clipped.workspace!.items.length + clipped.omitted, 51);
  assert.ok(clipped.reasons?.includes("output_limit"));
  assert.ok(Buffer.byteLength(JSON.stringify(clipped.workspace)) <= 60000);
});

test("6-6-34/05 quickfix null keeps the diagnostic coverage reasons", async () => {
  for (const response of [null, [], [{ title: "Fix" }]]) {
    const calls: string[] = [];
    const connection = {
      request: async (method: string) => {
        calls.push(method);
        if (method === "textDocument/diagnostic") return { kind: "full", items: diagnostics(51) };
        if (method === "textDocument/codeAction") return response;
        throw new Error(`unexpected method ${method}`);
      },
    } as never;
    const result = await queryEditPreview(
      connection,
      { codeActionProvider: true, diagnosticProvider: { identifier: "fixture" } },
      {
        operation: "codeActions",
        workspaceRoot: tmpdir(),
        filePath: "sample.ts",
        position: { line: 2, character: 2 },
      },
      pathToFileURL(join(tmpdir(), "sample.ts")).href,
      1,
      "let old;",
      signal,
    );
    assert.ok(calls.includes("textDocument/codeAction"));
    assert.equal(result.status, "partial", "null must not erase the truncated diagnostic context");
    assert.equal(result.truncated, true);
    assert.equal(result.omitted, 1);
    assert.deepEqual(result.reasons, ["location_limit"]);
  }
});

for (const id of ["ts", "vue"]) {
  test(`6-6-34/06 ${id} classifies coalesced saves and delete/recreate on one connection`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-events-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "dep.ts");
    const changes: number[] = [];
    const connection = {
      notify(method: string, params: { changes: Array<{ uri: string; type: number }> }) {
        assert.equal(method, "workspace/didChangeWatchedFiles");
        for (const change of params.changes) {
          assert.equal(change.uri, pathToFileURL(file).href);
          changes.push(change.type);
        }
      },
    } as never;
    const tracker = new SlotFileChangeTracker(
      {
        id,
        command: process.execPath,
        args: [],
        extensions: { ".ts": "typescript" },
        reuse: true,
        watchMode: "didChangeWatchedFiles",
      },
      root,
      root,
      () => false,
      () => assert.fail("ordinary change must hot-sync"),
    );
    t.after(() => tracker.stop());
    await tracker.prepareForNewConnection(root, signal);
    for (const next of ["v1", "v2", null, "v3"]) {
      if (next === null) await unlink(file);
      else await writeFile(file, next);
      tracker.notifyFilesChanged([file, file], true);
      assert.equal(await tracker.flush(connection, signal), "ok");
    }
    assert.deepEqual(changes, [1, 2, 3, 1]);
  });
}

for (const [id, extension] of [
  ["typescript", "ts"],
  ["vue", "vue"],
] as const) {
  test(
    `${id} hot diagnostics after a new dependency match a fresh connection`,
    { timeout: 60_000 },
    async (t) => {
      const server = (await bundledServers(process.env)).find((s) => s.id === id);
      if (!server) return t.skip(`bundled ${id} server unavailable`);
      const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-watch-query-")));
      const hot = createLspManager([server]),
        cold = createLspManager([server]);
      t.after(async () => {
        await Promise.all([hot.close(), cold.close()]);
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      });
      const filePath = join(root, "app." + extension);
      const dep = join(root, "dep.ts");
      const query = async (manager: typeof hot) => {
        const result = await manager.query({
          workspaceRoot: root,
          filePath,
          operation: "diagnostics",
          position: { line: 0, character: 0 },
        });
        return result.diagnostics?.map((x) => x.code);
      };
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true, moduleResolution: "bundler", module: "esnext" },
          include: ["*.ts", "*.vue"],
        }),
      );
      const program =
        'import { dep } from "./dep";\nconst sample:number=dep;\nconsole.log(sample);';
      await writeFile(
        filePath,
        extension === "vue" ? '<script setup lang="ts">\n' + program + "\n</script>\n" : program,
      );
      assert.ok((await query(hot))?.includes("2307"));
      await writeFile(dep, 'export const dep="abc";\n');
      hot.notifyFilesChanged?.([dep], root);
      const after = await query(hot);
      assert.ok(after?.includes("2322"));
      assert.deepEqual(after, await query(cold));
    },
  );
}
