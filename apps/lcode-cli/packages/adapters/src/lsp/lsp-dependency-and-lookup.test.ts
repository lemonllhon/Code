import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

test("SignatureHelp preserves full 40-parameter signatures and marks ultra-long clipping as partial", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-sig-help-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const params40 = Array.from(
    { length: 40 },
    (_, i) => `param${String(i + 1).padStart(2, "0")}: number`,
  ).join(", ");
  const args40 = Array.from({ length: 40 }, (_, i) => String(i)).join(", ");
  const params300 = Array.from(
    { length: 300 },
    (_, i) => `veryLongParameterName_${String(i + 1).padStart(3, "0")}: ReadonlyArray<string>`,
  ).join(", ");

  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  await writeFile(
    join(root, "sig.ts"),
    [
      `export function forty(${params40}): Promise<boolean> { return Promise.resolve(true); }`,
      `forty(${args40});`,
      `export function huge(${params300}): Promise<boolean> { return Promise.resolve(false); }`,
      "huge(",
      "",
    ].join("\n"),
  );

  const res40 = await manager.query({
    operation: "signatureHelp",
    workspaceRoot: root,
    filePath: join(root, "sig.ts"),
    position: { line: 1, character: 6 },
  });
  assert.equal(res40.status, "ok");
  assert.equal(res40.truncated, false);
  assert.equal(res40.omitted, 0);
  assert.match(res40.hover?.text ?? "", /param40: number/);
  assert.match(res40.hover?.text ?? "", /Promise<boolean>/);

  const resHuge = await manager.query({
    operation: "signatureHelp",
    workspaceRoot: root,
    filePath: join(root, "sig.ts"),
    position: { line: 3, character: 5 },
  });
  assert.equal(resHuge.status, "partial");
  assert.equal(resHuge.truncated, true);
  assert.ok(resHuge.reasons?.includes("output_limit"));
});

test("Vue style reverse index invalidates when imported node_modules type declaration changes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-vue-style-nm-"));
  const servers = await bundledServers(process.env);
  const manager = createLspManager(servers);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "node_modules", "my-lib"), { recursive: true });

  const cssPath = join(root, "shared.css");
  const cardPath = join(root, "src", "Card.vue");
  const propsPath = join(root, "node_modules", "my-lib", "props.d.ts");

  await writeFile(cssPath, ".btn-sm { color: red; }\n.btn-lg { color: blue; }\n");
  await writeFile(propsPath, 'export type Props = { size: "sm" };\n');
  await writeFile(
    cardPath,
    [
      '<script setup lang="ts">',
      'import type { Props } from "../node_modules/my-lib/props";',
      "const props = defineProps<Props>();",
      "</script>",
      "<template>",
      '  <i :class="`btn-${props.size}`" />',
      "</template>",
      '<style src="../shared.css" />',
      "",
    ].join("\n"),
  );

  const refsFor = async (line: number) => {
    const res = await manager.query({
      operation: "findReferences",
      workspaceRoot: root,
      filePath: cssPath,
      position: { line, character: 2 },
    });
    assert.equal(res.status, "partial");
    return (res.locations ?? []).map((loc) => loc.file_path);
  };

  assert.ok((await refsFor(0)).includes("src/Card.vue"));
  assert.ok(!(await refsFor(1)).includes("src/Card.vue"));

  // 修改 node_modules 内的类型声明并通知变更：无需重载管理器即可立即反映新类名引用
  await writeFile(propsPath, 'export type Props = { size: "lg" };\n');
  manager.notifyFilesChanged?.([propsPath], root);

  assert.ok(!(await refsFor(0)).includes("src/Card.vue"));
  assert.ok((await refsFor(1)).includes("src/Card.vue"));
});

test("Python reused connection invalidates when an imported .py file under __pycache__ changes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-py-pycache-"));
  const servers = await bundledServers(process.env);
  const pyServer = servers.find((s) => s.id === "basedpyright");
  assert.ok(pyServer);
  const manager = createLspManager([{ ...pyServer, reuse: true, watchMode: "invalidate" }]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const pycacheDir = join(root, "__pycache__");
  await mkdir(pycacheDir, { recursive: true });
  const depPath = join(pycacheDir, "dep.py");
  const mainPath = join(root, "main.py");
  // 同时放入无关 .pyc 字节码文件，验证不会破坏快照复用或阻断 .py 源码失效检测
  await writeFile(join(pycacheDir, "dep.cpython-312.pyc"), Buffer.from([0, 1, 2, 3]));
  await writeFile(depPath, "def get_val() -> int:\n    return 1\n");
  await writeFile(
    mainPath,
    "from __pycache__.dep import get_val\nval = get_val()\nchecked: int = val\n",
  );

  const hoverVal = () =>
    manager.query({
      operation: "hover",
      workspaceRoot: root,
      filePath: mainPath,
      position: { line: 1, character: 1 },
    });
  const diagMain = () =>
    manager.query({
      operation: "diagnostics",
      workspaceRoot: root,
      filePath: mainPath,
      position: { line: 0, character: 0 },
    });

  assert.match((await hoverVal()).hover?.text ?? "", /\bint\b/);
  assert.equal((await diagMain()).diagnostics?.length, 0);

  // 修改 __pycache__/dep.py 返回类型从 int 改为 str，无需重建 manager 即可通过快照/监视失效拿到新类型与类型错误
  await writeFile(depPath, 'def get_val() -> str:\n    return "changed"\n');
  manager.notifyFilesChanged?.([depPath], root);

  assert.match((await hoverVal()).hover?.text ?? "", /\bstr\b/);
  const updatedDiag = await diagMain();
  assert.ok((updatedDiag.diagnostics?.length ?? 0) > 0);
});
