import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createNodeFileSystemAdapter } from "@lcode/adapters";
import { createLiveUserLsp, type UserLspManager } from "@lcode/adapters/lsp";
import type { LspPort } from "@lcode/contracts";
import {
  PermissionService,
  createToolExecutor,
  createToolRegistry,
  registerBuiltInTools,
} from "@lcode/core";

function buildExecutor(params: {
  sessionId: string;
  getWorkingDirectory: () => string;
  workspaceRoot: string;
  lspPort: LspPort;
}) {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  return createToolExecutor({
    registry,
    sessionId: params.sessionId as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: params.getWorkingDirectory,
    getWorkspaceRoot: () => params.workspaceRoot,
    fileSystemPort: createNodeFileSystemAdapter(),
    lspPort: params.lspPort,
  });
}

const parseJsonBody = (modelContent: unknown) => JSON.parse(String(modelContent).split("\n")[0]!);

async function createWorkspaceLiveLsp(root: string): Promise<UserLspManager> {
  const configPath = join(root, ".lcode-lsp-settings.json");
  await writeFile(configPath, JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } }));
  const live = createLiveUserLsp({ configPath });
  await live.refresh?.();
  return live;
}

test("real TS workspaceDiagnostics rejects mid-scan file mutations without A-grade evidence or corrupt baseline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-e2e-scan-race-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.ts");
  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  await writeFile(aPath, 'export const a: number = "broken";\n');
  await writeFile(bPath, "export const b: number = 1;\n");

  let mutateOnNextB = false;
  const hookedPort: LspPort = {
    query: async (req, opts) => {
      if (mutateOnNextB && req.filePath.endsWith("b.ts")) {
        mutateOnNextB = false;
        await writeFile(aPath, 'export const a: number = "broken-again";\n');
        manager.notifyFilesChanged?.([aPath], root);
      }
      return manager.query(req, opts);
    },
  };

  const executor = buildExecutor({
    sessionId: "e2e-scan-race",
    getWorkingDirectory: () => root,
    workspaceRoot: root,
    lspPort: hookedPort,
  });

  let callSeq = 0;
  const runScan = () =>
    executor.execute({
      id: `scan-${++callSeq}`,
      name: "LSP",
      input: { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts", "b.ts"] },
    });

  // 1. 首次扫描记录 TS2322
  const first = await runScan();
  assert.equal(first.success, true);
  assert.equal(parseJsonBody(first.modelContent).workspace.items.length, 1);

  // 2. 修复 a.ts，在扫描 b.ts 时再次引入错误并通知语言服务器：整次扫描必须以 source_changed 失败
  await writeFile(aPath, "export const a: number = 1;\n");
  manager.notifyFilesChanged?.([aPath], root);
  mutateOnNextB = true;
  const second = await runScan();
  assert.equal(second.success, false);
  assert.match(JSON.stringify(second.error ?? second.modelContent), /source_changed/);

  // 3. 第三次扫描：重现的错误不能被误计为 added，也不得出具 A 级证据
  const third = await runScan();
  assert.equal(third.success, true);
  const thirdBody = parseJsonBody(third.modelContent);
  assert.equal(thirdBody.workspace.items.length, 1);
  assert.equal(thirdBody.workspace.comparison, undefined);
  assert.notEqual(thirdBody.evidence[0].level, "A");
  assert.equal(thirdBody.evidence[0].requiresVerification, true);

  // 4. 完整无竞争修复后，正确输出 resolved: 1 与 A 级 verified-delta 证据；Windows 大小写异名路径不重复计数
  await writeFile(aPath, "export const a: number = 99;\n");
  manager.notifyFilesChanged?.([aPath], root);
  const fourth = await runScan();
  assert.equal(fourth.success, true);
  const fourthBody = parseJsonBody(fourth.modelContent);
  assert.equal(fourthBody.status, "empty");
  assert.deepEqual(fourthBody.workspace.comparison, { added: 0, existing: 0, resolved: 1 });
  assert.equal(fourthBody.evidence[0].level, "A");
  assert.equal(fourthBody.evidence[0].source, "verified-delta");
  assert.equal(fourthBody.evidence[0].requiresVerification, false);

  if (process.platform === "win32") {
    await writeFile(aPath, 'export const a: number = "case-dup";\n');
    manager.notifyFilesChanged?.([aPath], root);
    const caseRes = await executor.execute({
      id: "scan-case",
      name: "LSP",
      input: { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts", "A.ts"] },
    });
    assert.equal(caseRes.success, true);
    const caseBody = parseJsonBody(caseRes.modelContent);
    assert.deepEqual(caseBody.workspace.files, ["a.ts"]);
    assert.equal(caseBody.workspace.items.length, 1);
  }
});

test("real TS workspaceDiagnostics paginates >50 diagnostics in a single file without dropping items", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-e2e-scan-70-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  const lines = Array.from({ length: 70 }, (_, i) => `export const bad_${i}: number = "str_${i}";`);
  await writeFile(join(root, "many.ts"), lines.join("\n") + "\n");

  const executor = buildExecutor({
    sessionId: "e2e-scan-70",
    getWorkingDirectory: () => root,
    workspaceRoot: root,
    lspPort: manager,
  });

  const page0 = await executor.execute({
    id: "p0",
    name: "LSP",
    input: { operation: "workspaceDiagnostics", file_path: "many.ts", files: ["many.ts"] },
  });
  assert.equal(page0.success, true);
  assert.equal((page0.output as { workspace: { items: unknown[] } }).workspace.items.length, 70);

  const page50 = await executor.execute({
    id: "p50",
    name: "LSP",
    input: {
      operation: "workspaceDiagnostics",
      file_path: "many.ts",
      files: ["many.ts"],
      offset: 50,
    },
  });
  assert.equal(page50.success, true);
  assert.equal(parseJsonBody(page50.modelContent).workspace.items.length, 20);
});

test("real TS semantic rename blocks shadowing & keywords, allows property keywords, and applies on duplicate blocks & subdirs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-e2e-rename-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  const srcDir = join(root, "src");
  await mkdir(srcDir, { recursive: true });

  const calcPath = join(srcDir, "calc.ts");
  await writeFile(
    calcPath,
    [
      "export function calc(user: number) {",
      "  const f = (id: number) => user + id;",
      "  return f(2) + user;",
      "}",
      "",
    ].join("\n"),
  );

  let cwd = srcDir;
  const executor = buildExecutor({
    sessionId: "e2e-rename",
    getWorkingDirectory: () => cwd,
    workspaceRoot: root,
    lspPort: manager,
  });

  let seq = 0;
  // 1. 遮蔽（user -> id）、反向捕获（id -> user）及非法保留字（user -> class / arguments）均拒绝
  for (const bad of [
    { line: 1, character: 22, new_name: "id" },
    { line: 2, character: 14, new_name: "user" },
    { line: 1, character: 22, new_name: "class" },
    { line: 1, character: 22, new_name: "arguments" },
  ]) {
    const res = await executor.execute({
      id: `bad-${++seq}`,
      name: "LSP",
      input: { operation: "previewRename", file_path: "calc.ts", ...bad },
    });
    assert.equal(res.success, false, JSON.stringify({ bad, res }));
    assert.match(JSON.stringify(res.error ?? res.modelContent), /unsupported_operation/);
  }

  // 2. 在子目录 cwd (project/src) 下安全重命名 user -> other 并通过 ApplyPatch 落盘，验证 calc(7) === 16
  const okPreviewRes = await executor.execute({
    id: "ok-preview",
    name: "LSP",
    input: {
      operation: "previewRename",
      file_path: "calc.ts",
      line: 1,
      character: 22,
      new_name: "other",
    },
  });
  assert.equal(okPreviewRes.success, true);
  const okPreview = parseJsonBody(okPreviewRes.modelContent).preview as {
    patch: string;
    digest: string;
  };
  assert.match(okPreview.patch, /\*\*\* Update File: src\/calc\.ts/);

  const readCalc = await executor.execute({
    id: "read-calc",
    name: "Read",
    input: { file_path: "calc.ts" },
  });
  assert.equal(readCalc.success, true);

  const patchCalc = await executor.execute({
    id: "patch-calc",
    name: "ApplyPatch",
    input: {
      patch: okPreview.patch,
      semantic: {
        operation: "previewRename",
        file_path: "calc.ts",
        line: 1,
        character: 22,
        query: "other",
        digest: okPreview.digest,
      },
    },
  });
  assert.equal(patchCalc.success, true, JSON.stringify(patchCalc));
  manager.notifyFilesChanged?.([calcPath], root);

  const mod = (await import(pathToFileURL(calcPath).href)) as { calc: (v: number) => number };
  assert.equal(mod.calc(7), 16);

  // 3. 对象属性名重命名为 `class` 保持合法通过
  const propPath = join(srcDir, "prop.ts");
  await writeFile(propPath, "const item = { tag: 'btn' };\nexport const out = item.tag;\n");
  manager.notifyFilesChanged?.([propPath], root);
  const propPreviewRes = await executor.execute({
    id: "prop-preview",
    name: "LSP",
    input: {
      operation: "previewRename",
      file_path: "prop.ts",
      line: 1,
      character: 16,
      new_name: "class",
    },
  });
  assert.equal(propPreviewRes.success, true);
  await executor.execute({ id: "read-prop", name: "Read", input: { file_path: "prop.ts" } });
  const propPreview = parseJsonBody(propPreviewRes.modelContent).preview as {
    patch: string;
    digest: string;
  };
  const patchProp = await executor.execute({
    id: "patch-prop",
    name: "ApplyPatch",
    input: {
      patch: propPreview.patch,
      semantic: {
        operation: "previewRename",
        file_path: "prop.ts",
        line: 1,
        character: 16,
        query: "class",
        digest: propPreview.digest,
      },
    },
  });
  assert.equal(patchProp.success, true, JSON.stringify(patchProp));
  assert.match(await readFile(propPath, "utf8"), /item\.class/);

  // 4. 重复局部代码块：重命名第二个函数内的局部变量成功落盘，不误改第一个函数
  cwd = root;
  const dupPath = join(srcDir, "dup.ts");
  await writeFile(
    dupPath,
    [
      "export function first() {",
      "  const base = 1;",
      "  const count = base + 1;",
      "  return count * 2;",
      "}",
      "export function second() {",
      "  const base = 1;",
      "  const count = base + 1;",
      "  return count * 2;",
      "}",
      "",
    ].join("\n"),
  );
  manager.notifyFilesChanged?.([dupPath], root);
  const dupPreviewRes = await executor.execute({
    id: "dup-preview",
    name: "LSP",
    input: {
      operation: "previewRename",
      file_path: "src/dup.ts",
      line: 8,
      character: 9,
      new_name: "secondCount",
    },
  });
  assert.equal(dupPreviewRes.success, true);
  const dupPreview = parseJsonBody(dupPreviewRes.modelContent).preview as {
    patch: string;
    digest: string;
  };
  await executor.execute({ id: "read-dup", name: "Read", input: { file_path: "src/dup.ts" } });
  const patchDup = await executor.execute({
    id: "patch-dup",
    name: "ApplyPatch",
    input: {
      patch: dupPreview.patch,
      semantic: {
        operation: "previewRename",
        file_path: "src/dup.ts",
        line: 8,
        character: 9,
        query: "secondCount",
        digest: dupPreview.digest,
      },
    },
  });
  assert.equal(patchDup.success, true, JSON.stringify(patchDup));
  const dupContent = await readFile(dupPath, "utf8");
  const [firstPart, secondPart] = dupContent.split("export function second()");
  assert.match(firstPart!, /const count = base \+ 1;/);
  assert.doesNotMatch(firstPart!, /secondCount/);
  assert.match(secondPart!, /const secondCount = base \+ 1;/);
});

test("real TS Read, previewRename and ApplyPatch preserve UTF-8 BOM and line separators", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-format-e2e-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const executor = buildExecutor({
    sessionId: "lsp-format",
    getWorkingDirectory: () => root,
    workspaceRoot: root,
    lspPort: manager,
  });
  const formats = ["\n", "\r\n", "\r"];
  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  const source = (id: number, name: string) =>
    "\uFEFF" +
    [`const ${name} = 7;`, "// 中文", `export const result = ${name};`, ""].join(formats[id]);
  for (const id of formats.keys())
    await writeFile(join(root, `src${id}.ts`), source(id, "oldValue"));
  for (const id of formats.keys()) {
    const file_path = `src${id}.ts`;
    const request = { operation: "previewRename", file_path, line: 3, character: 23 };
    const read = await executor.execute({ id: "read-" + id, name: "Read", input: { file_path } });
    assert.equal(read.success, true, JSON.stringify(read.error));
    const planned = await executor.execute({
      id: "preview-" + id,
      name: "LSP",
      input: { ...request, new_name: "freshValue" },
    });
    assert.equal(planned.success, true, JSON.stringify(planned.error));
    const { patch, digest } = parseJsonBody(planned.modelContent).preview;
    const written = await executor.execute({
      id: "write-" + id,
      name: "ApplyPatch",
      input: { patch, semantic: { ...request, query: "freshValue", digest } },
    });
    assert.equal(written.success, true, JSON.stringify(written.error ?? written.modelContent));
    assert.deepEqual(await readFile(join(root, file_path)), Buffer.from(source(id, "freshValue")));
  }
});
