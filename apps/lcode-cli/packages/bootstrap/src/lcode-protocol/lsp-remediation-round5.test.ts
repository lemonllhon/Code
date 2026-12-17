import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLiveUserLsp, type UserLspManager } from "@lcode/adapters/lsp";

async function createWorkspaceLiveLsp(t: test.TestContext, root: string): Promise<UserLspManager> {
  const configPath = join(root, ".lcode-lsp-settings.json");
  await writeFile(configPath, JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } }));
  const manager = createLiveUserLsp({ configPath });
  await manager.refresh?.();
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return manager;
}

test("real TS server blocks quoted/computed overrides, structural field swaps, and allows extends URL without DOM comment", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r5-ts-real-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  // Audit-03: real TS quoted method override & object __proto__
  const quotedFile = join(root, "quoted.ts");
  await writeFile(
    quotedFile,
    [
      "class Base { value() { return 1; } }",
      'class Derived extends Base { "other"() { return 2; } }',
      'export const holder = { "user": { data: 7 } };',
      "export const d = new Derived();",
    ].join("\n"),
  );
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: quotedFile,
      position: { line: 1, character: 31 },
      query: "value",
    }),
    { code: "unsupported_operation" },
  );
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: quotedFile,
      position: { line: 2, character: 26 },
      query: "__proto__",
    }),
    { code: "unsupported_operation" },
  );
  const safeQuoted = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: quotedFile,
    position: { line: 2, character: 26 },
    query: "fresh",
  });
  assert.equal(safeQuoted.status, "ok", JSON.stringify(safeQuoted));
  assert.ok(safeQuoted.preview?.patch);

  // Audit-04: real TS structural interface rename blocks silent field swap and TS2345, allows annotated safe control
  const structFile = join(root, "struct.ts");
  await writeFile(
    structFile,
    [
      "interface Opt { user: number; }",
      "const obj = { user: 7, value: 3 };",
      "function calc(x: Opt) { return x.user; }",
      "export const res = calc(obj);",
    ].join("\n"),
  );
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: structFile,
      position: { line: 0, character: 16 },
      query: "value",
    }),
    { code: "unsupported_operation" },
  );
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: structFile,
      position: { line: 0, character: 16 },
      query: "fresh",
    }),
    { code: "unsupported_operation" },
  );

  const safeStructFile = join(root, "struct-safe.ts");
  await writeFile(
    safeStructFile,
    [
      "interface SafeOpt { user: number; }",
      "const obj: SafeOpt = { user: 7 };",
      "function calc(x: SafeOpt) { return x.user; }",
      "export const res = calc(obj);",
    ].join("\n"),
  );
  const safeStruct = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: safeStructFile,
    position: { line: 0, character: 20 },
    query: "fresh",
  });
  assert.equal(safeStruct.status, "ok", JSON.stringify(safeStruct));
  assert.ok(safeStruct.preview?.patch);

  // Audit-10: real TS class extends URL succeeds under default config without // Window comment
  const urlFile = join(root, "url-item.ts");
  await writeFile(urlFile, "export class Item extends URL { user() { return this.href; } }\n");
  const urlRename = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: urlFile,
    position: { line: 0, character: 32 },
    query: "getLink",
  });
  assert.equal(urlRename.status, "ok", JSON.stringify(urlRename));
  assert.ok(urlRename.preview?.patch);
});

test("real Vue server blocks dynamic directive @[user] capture by same-node v-for while allowing safe rename", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r5-vue-real-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  const vueFile = join(root, "Dyn.vue");
  await writeFile(
    vueFile,
    [
      '<script setup lang="ts">',
      'const user = "click";',
      "function doIt() {}",
      "</script>",
      "<template>",
      `  <div v-for="id in ['dblclick']" :key="id" @[user]="doIt()">{{ id }}</div>`,
      "  <span>{{ user }}</span>",
      "</template>",
    ].join("\n"),
  );
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: vueFile,
      position: { line: 1, character: 6 },
      query: "id",
    }),
    { code: "unsupported_operation" },
  );
  const safeVue = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: vueFile,
    position: { line: 1, character: 6 },
    query: "keyName",
  });
  assert.equal(safeVue.status, "ok", JSON.stringify(safeVue));
  assert.ok(safeVue.preview?.patch);
});

test("real Python basedpyright server blocks class-body LOAD_NAME shift and duplicate keyword args while allowing safe controls", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r5-py-real-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  // Audit-06: real basedpyright class-body later assignment shifts earlier read
  const clsFile = join(root, "cls_shift.py");
  const clsSource = [
    "value = 1",
    "def f(user: int) -> int:",
    "    class C:",
    "        result: int = user",
    "        value: int = 2",
    "    return C.result + user",
  ].join("\n");
  await writeFile(clsFile, clsSource);
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: clsFile,
      position: { line: 1, character: 6 },
      query: "value",
    }),
    { code: "unsupported_operation" },
  );
  assert.equal(await readFile(clsFile, "utf8"), clsSource);
  const clsSafe = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: clsFile,
    position: { line: 1, character: 6 },
    query: "fresh",
  });
  assert.equal(clsSafe.status, "ok", JSON.stringify(clsSafe));
  assert.ok(clsSafe.preview?.patch);

  // Audit-07: real basedpyright parameter rename colliding with existing keyword arg
  const kwFile = join(root, "kw_conflict.py");
  const kwSource = [
    "def f(user: int, **kw: int) -> tuple[int, dict[str, int]]:",
    "    return user, kw",
    "out = f(user=1, value=2)",
  ].join("\n");
  await writeFile(kwFile, kwSource);
  await assert.rejects(
    manager.query({
      operation: "previewRename",
      workspaceRoot: root,
      filePath: kwFile,
      position: { line: 0, character: 6 },
      query: "value",
    }),
    { code: "unsupported_operation" },
  );
  assert.equal(await readFile(kwFile, "utf8"), kwSource);
  const kwSafe = await manager.query({
    operation: "previewRename",
    workspaceRoot: root,
    filePath: kwFile,
    position: { line: 0, character: 6 },
    query: "fresh",
  });
  assert.equal(kwSafe.status, "ok", JSON.stringify(kwSafe));
  assert.ok(kwSafe.preview?.patch);
});
