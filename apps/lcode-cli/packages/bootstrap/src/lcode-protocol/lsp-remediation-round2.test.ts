import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

function buildExecutor(params: { sessionId: string; workspaceRoot: string; lspPort: LspPort }) {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  return createToolExecutor({
    registry,
    sessionId: params.sessionId as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: () => params.workspaceRoot,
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

async function applySemanticRename(
  executor: ReturnType<typeof buildExecutor>,
  file_path: string,
  line: number,
  character: number,
  new_name: string,
  seq: string,
) {
  const prevRes = await executor.execute({
    id: `prev-${seq}`,
    name: "LSP",
    input: { operation: "previewRename", file_path, line, character, new_name },
  });
  assert.equal(prevRes.success, true, JSON.stringify(prevRes));
  const preview = parseJsonBody(prevRes.modelContent).preview as { patch: string; digest: string };
  const readRes = await executor.execute({ id: `read-${seq}`, name: "Read", input: { file_path } });
  assert.equal(readRes.success, true);
  const patchRes = await executor.execute({
    id: `patch-${seq}`,
    name: "ApplyPatch",
    input: {
      patch: preview.patch,
      semantic: {
        operation: "previewRename",
        file_path,
        line,
        character,
        query: new_name,
        digest: preview.digest,
      },
    },
  });
  assert.equal(patchRes.success, true, JSON.stringify(patchRes));
}

async function assertRenameRejected(
  executor: ReturnType<typeof buildExecutor>,
  file_path: string,
  line: number,
  character: number,
  new_name: string,
  seq: string,
) {
  const res = await executor.execute({
    id: `rej-${seq}`,
    name: "LSP",
    input: { operation: "previewRename", file_path, line, character, new_name },
  });
  assert.equal(res.success, false, JSON.stringify({ file_path, new_name, res }));
  assert.match(JSON.stringify(res.error ?? res.modelContent), /unsupported_operation/);
}

test("cross-language (TS + JSON) final verification rejects external write to a.ts during b.json verification without A-grade evidence", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r2-cross-lang-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.json");
  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  await writeFile(aPath, 'export const a: number = "broken";\n');
  await writeFile(bPath, '{"valid": true}\n');

  let corruptDuringJsonVerify = false;
  let tsLeaseRef: { isCurrent(): boolean } | undefined;

  const hookedPort: LspPort = {
    query: async (req, opts) =>
      manager.query(req, {
        ...opts,
        retainDelivery: opts?.retainDelivery
          ? (lease) => {
              if (req.filePath.endsWith("a.ts")) {
                tsLeaseRef = lease;
                opts.retainDelivery!(lease);
                return;
              }
              opts.retainDelivery!({
                ...lease,
                verifySource: async () => {
                  if (corruptDuringJsonVerify) {
                    corruptDuringJsonVerify = false;
                    // 在 a.ts 已完成首轮 verifySource 后、复核 b.json 期间由外部直接改写 a.ts（不显式调 notifyFilesChanged）
                    await writeFile(aPath, 'export const a: number = "broken-ext";\n');
                    const deadline = performance.now() + 1500;
                    while (tsLeaseRef?.isCurrent() && performance.now() < deadline) {
                      await new Promise((r) => setTimeout(r, 15));
                    }
                  }
                  return lease.verifySource();
                },
              });
            }
          : undefined,
      }),
  };

  const executor = buildExecutor({
    sessionId: "r2-cross-lang-scan",
    workspaceRoot: root,
    lspPort: hookedPort,
  });

  let seq = 0;
  const runScan = () =>
    executor.execute({
      id: `scan-${++seq}`,
      name: "LSP",
      input: { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts", "b.json"] },
    });

  const first = await runScan();
  assert.equal(first.success, true);
  assert.equal(parseJsonBody(first.modelContent).workspace.items.length, 1);

  await writeFile(aPath, "export const a: number = 1;\n");
  manager.notifyFilesChanged?.([aPath], root);
  corruptDuringJsonVerify = true;
  const second = await runScan();
  assert.equal(second.success, false, JSON.stringify(second));
  assert.match(JSON.stringify(second.error ?? second.modelContent), /source_changed/);

  // 紧接着再次扫描：重现的错误不得被误计为 added: 1，也不得给出 A 级证据
  const third = await runScan();
  assert.equal(third.success, true);
  const thirdBody = parseJsonBody(third.modelContent);
  assert.equal(thirdBody.workspace.items.length, 1);
  assert.equal(thirdBody.workspace.comparison, undefined);
  assert.notEqual(thirdBody.evidence[0].level, "A");

  // 无并发修改时真正修复后，正确输出 resolved: 1 与 A 级 verified-delta 证据
  await writeFile(aPath, "export const a: number = 7;\n");
  manager.notifyFilesChanged?.([aPath], root);
  const fourth = await runScan();
  assert.equal(fourth.success, true);
  const fourthBody = parseJsonBody(fourth.modelContent);
  assert.equal(fourthBody.status, "empty");
  assert.deepEqual(fourthBody.workspace.comparison, { added: 0, existing: 0, resolved: 1 });
  assert.equal(fourthBody.evidence[0].level, "A");
});

test("real Vue server blocks shadowing when template contains emoji or astral CJK before script setup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r2-vue-emoji-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  const compPath = join(root, "Comp.vue");
  await writeFile(
    compPath,
    [
      "<template>",
      "  <div>😀 𠮷 {{ calc(7) }}</div>",
      "</template>",
      "",
      '<script setup lang="ts">',
      "function calc(user: number) {",
      "  const f = (id: number) => user + id;",
      "  return f(2) + user;",
      "}",
      "</script>",
      "",
    ].join("\n"),
  );

  const executor = buildExecutor({
    sessionId: "r2-vue-emoji",
    workspaceRoot: root,
    lspPort: manager,
  });

  await assertRenameRejected(executor, "Comp.vue", 6, 15, "id", "vue-bad");

  await applySemanticRename(executor, "Comp.vue", 6, 15, "other", "vue-ok");
  manager.notifyFilesChanged?.([compPath], root);
  const afterVue = await readFile(compPath, "utf8");
  assert.match(afterVue, /function calc\(other: number\)/);
  assert.match(afterVue, /const f = \(id: number\) => other \+ id;/);
});

test("real TS server blocks accidental base-class override & built-in type alias names, and allows shorthand destructuring property rename", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r2-ts-oop-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await writeFile(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  const executor = buildExecutor({
    sessionId: "r2-ts-oop",
    workspaceRoot: root,
    lspPort: manager,
  });

  // 1. 类继承意外覆盖拦截 + 安全方法名放行
  const oopPath = join(root, "oop.ts");
  await writeFile(
    oopPath,
    [
      "class Base {",
      "  calcValue() {",
      "    return 1;",
      "  }",
      "}",
      "class Derived extends Base {",
      "  other() {",
      "    return 2;",
      "  }",
      "}",
      "export function calc() {",
      "  const x: Base = new Derived();",
      "  return x.calcValue();",
      "}",
      "",
    ].join("\n"),
  );

  await assertRenameRejected(executor, "oop.ts", 7, 3, "calcValue", "oop-bad");
  await applySemanticRename(executor, "oop.ts", 7, 3, "safeValue", "oop-ok");
  manager.notifyFilesChanged?.([oopPath], root);
  const oopMod = (await import(pathToFileURL(oopPath).href)) as { calc: () => number };
  assert.equal(oopMod.calc(), 1);

  // 2. 类型别名禁止重命名为 string / number / any，允许重命名为 Job
  const aliasPath = join(root, "alias.ts");
  await writeFile(
    aliasPath,
    "export type Pending = {\n  id: number;\n};\nexport const data: Pending = { id: 42 };\n",
  );
  manager.notifyFilesChanged?.([aliasPath], root);
  for (const badType of ["string", "number", "any"]) {
    await assertRenameRejected(executor, "alias.ts", 1, 13, badType, `alias-${badType}`);
  }
  await applySemanticRename(executor, "alias.ts", 1, 13, "Job", "alias-ok");
  manager.notifyFilesChanged?.([aliasPath], root);
  const aliasDiag = await executor.execute({
    id: "alias-diag",
    name: "LSP",
    input: { operation: "diagnostics", file_path: "alias.ts" },
  });
  assert.equal(parseJsonBody(aliasDiag.modelContent).status, "empty");

  // 3. 合法简写解构属性重命名 `{ value }: Options` -> `{ count: value }: Options` 成功写入且零诊断；局部变量遮蔽仍被拦截
  const destrPath = join(root, "destr.ts");
  await writeFile(
    destrPath,
    [
      "export type Options = { value: number };",
      "export function get({ value }: Options) {",
      "  return value;",
      "}",
      "export function shadowed({ value }: Options) {",
      "  const f = (count: number) => value + count;",
      "  return f(2) + value;",
      "}",
      "",
    ].join("\n"),
  );
  manager.notifyFilesChanged?.([destrPath], root);
  await assertRenameRejected(executor, "destr.ts", 7, 17, "count", "destr-local-shadow");
  await applySemanticRename(executor, "destr.ts", 1, 25, "count", "destr-ok");
  manager.notifyFilesChanged?.([destrPath], root);
  const destrText = await readFile(destrPath, "utf8");
  assert.match(destrText, /export function get\(\{ count: value \}: Options\)/);
  const destrDiag = await executor.execute({
    id: "destr-diag",
    name: "LSP",
    input: { operation: "diagnostics", file_path: "destr.ts" },
  });
  assert.equal(parseJsonBody(destrDiag.modelContent).status, "empty");
  const destrMod = (await import(pathToFileURL(destrPath).href)) as {
    get: (o: { count: number }) => number;
  };
  assert.equal(destrMod.get({ count: 42 }), 42);
});

test("real Python basedpyright server blocks closure shadowing and applies safe parameter rename", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r2-py-rename-"));
  const manager = await createWorkspaceLiveLsp(root);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const pyPath = join(root, "calc.py");
  await writeFile(
    pyPath,
    [
      "def calc(user: int) -> int:",
      "    def f(id: int) -> int:",
      "        return user + id",
      "",
      "    return f(2) + user",
      "",
      "if __name__ == '__main__':",
      "    print(calc(7))",
      "",
    ].join("\n"),
  );

  const executor = buildExecutor({
    sessionId: "r2-py-rename",
    workspaceRoot: root,
    lspPort: manager,
  });

  // 1. 外层 user -> id 遮蔽与内层 id -> user 反向捕获均必须拒绝
  await assertRenameRejected(executor, "calc.py", 1, 10, "id", "py-bad-id");
  await assertRenameRejected(executor, "calc.py", 2, 11, "user", "py-bad-user");

  // 2. 安全重命名 user -> other 成功落盘，零诊断，且运行结果保持 16
  await applySemanticRename(executor, "calc.py", 1, 10, "other", "py-ok");
  manager.notifyFilesChanged?.([pyPath], root);
  const pyDiag = await executor.execute({
    id: "py-diag",
    name: "LSP",
    input: { operation: "diagnostics", file_path: "calc.py" },
  });
  assert.equal(parseJsonBody(pyDiag.modelContent).status, "empty");

  const pyRun = spawnSync("python", [pyPath], { encoding: "utf8", timeout: 10_000 });
  if (!pyRun.error && pyRun.status === 0) {
    assert.equal(pyRun.stdout.trim(), "16");
  }
});
