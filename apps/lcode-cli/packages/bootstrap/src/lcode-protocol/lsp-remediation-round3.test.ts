import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter } from "@lcode/adapters";
import { createLiveUserLsp, type UserLspManager } from "@lcode/adapters/lsp";
import type { LspPort } from "@lcode/contracts";
import {
  PermissionService,
  createToolExecutor,
  createToolRegistry,
  registerBuiltInTools,
} from "@lcode/core";
import { decodeProjectNativeValue, encodeProjectNativeValue } from "@lcode/shared";
import { handleProjectNativeLspCall } from "./project-native-lsp.js";
import { ProjectNativeServer } from "./project-native-server.js";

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

async function createWorkspaceLiveLsp(
  t: test.TestContext,
  root: string,
  beforeClose?: () => Promise<void>,
): Promise<UserLspManager> {
  const configPath = join(root, ".lcode-lsp-settings.json");
  await writeFile(configPath, JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } }));
  const manager = createLiveUserLsp({ configPath });
  await manager.refresh?.();
  t.after(async () => {
    try {
      await beforeClose?.();
    } finally {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  return manager;
}

function assertBlockedRename(
  res: Awaited<ReturnType<ReturnType<typeof buildExecutor>["execute"]>>,
) {
  assert.equal(res.success, false, `expected rename rejection, got: ${JSON.stringify(res)}`);
  assert.notEqual(res.error?.type, "ZodError", `unexpected ZodError: ${JSON.stringify(res)}`);
  assert.match(
    String(res.error?.message ?? res.modelContent ?? ""),
    /unsupported_operation|Rename|Cannot|collides|overrides|shadow|rebind|scope/i,
  );
}

test("real TS server blocks large-project deep inheritance collisions and built-in prototype overrides", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r3-real-ts-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true } }),
  );
  const aCode = [
    "export class Base {",
    "  calcValue() {",
    "    return 1;",
    "  }",
    "}",
    "export function read(x: Base) {",
    "  return x.calcValue();",
    "}",
  ].join("\n");
  await writeFile(join(root, "a.ts"), aCode);
  for (let i = 0; i < 25; i++) {
    await writeFile(
      join(root, `extra_${String(i).padStart(2, "0")}.ts`),
      `export const v${i} = ${i};\n`,
    );
  }
  const deep = join(root, "l1", "l2", "l3", "l4", "l5");
  await mkdir(deep, { recursive: true });
  await writeFile(
    join(deep, "z.ts"),
    [
      'import { Base, read } from "../../../../../a";',
      "class Derived extends Base {",
      "  other() { return 2; }",
      "}",
      "export const out = read(new Derived());",
    ].join("\n"),
  );
  await writeFile(
    join(root, "builtins.ts"),
    [
      "class Arr extends Array<number> {",
      "  other() { return 99; }",
      "}",
      "const obj = { field: 1 };",
      "export const res = new Arr(1, 2).other() + obj.field;",
    ].join("\n"),
  );

  const executor = buildExecutor({ sessionId: "r3-ts", workspaceRoot: root, lspPort: manager });

  // 25+ 无关文件 + 深度 5 子类碰撞必须拒绝。
  assertBlockedRename(
    await executor.execute({
      id: "tc-ts-1",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "a.ts",
        line: 2,
        character: 3,
        new_name: "other",
      },
    }),
  );

  // 安全改名放行。
  const okInherit = await executor.execute({
    id: "tc-ts-2",
    name: "LSP",
    input: {
      operation: "previewRename",
      file_path: "a.ts",
      line: 2,
      character: 3,
      new_name: "safeCalc",
    },
  });
  assert.equal(okInherit.success, true, JSON.stringify(okInherit));

  // Array.prototype.pop 覆盖与对象字面量 __proto__ 必须拒绝。
  assertBlockedRename(
    await executor.execute({
      id: "tc-ts-3",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "builtins.ts",
        line: 2,
        character: 3,
        new_name: "pop",
      },
    }),
  );

  assertBlockedRename(
    await executor.execute({
      id: "tc-ts-4",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "builtins.ts",
        line: 4,
        character: 15,
        new_name: "__proto__",
      },
    }),
  );
});

test("real Vue server blocks v-for template shadowing and special script tag bypasses", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r3-real-vue-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  await writeFile(
    join(root, "VFor.vue"),
    [
      '<script setup lang="ts">',
      "const user = 7;",
      "</script>",
      "<template>",
      '  <div v-for="id in [2]" :key="id">{{ user + id }}</div>',
      "  <span>{{ user }}</span>",
      "</template>",
    ].join("\n"),
  );
  await writeFile(
    join(root, "SpecialTag.vue"),
    [
      '<script setup lang="ts" data-src="note">',
      "function calc(user: number) {",
      "  const f = (id: number) => user + id;",
      "  return f(2) + user;",
      "}",
      "export const out = calc(7);",
      "</script >",
    ].join("\n"),
  );

  const executor = buildExecutor({ sessionId: "r3-vue", workspaceRoot: root, lspPort: manager });

  assertBlockedRename(
    await executor.execute({
      id: "tc-vue-1",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "VFor.vue",
        line: 2,
        character: 7,
        new_name: "id",
      },
    }),
  );

  const okVFor = await executor.execute({
    id: "tc-vue-2",
    name: "LSP",
    input: {
      operation: "previewRename",
      file_path: "VFor.vue",
      line: 2,
      character: 7,
      new_name: "other",
    },
  });
  assert.equal(okVFor.success, true, JSON.stringify(okVFor));

  assertBlockedRename(
    await executor.execute({
      id: "tc-vue-3",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "SpecialTag.vue",
        line: 2,
        character: 15,
        new_name: "id",
      },
    }),
  );
});

test("real Python basedpyright server blocks raw f-string, list lambda, global builtin, and comprehension walrus renames", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r3-real-py-"));
  const manager = await createWorkspaceLiveLsp(t, root);

  await writeFile(
    join(root, "cases.py"),
    [
      "def rf_case(user: int) -> str:",
      "    def inner(value: int) -> str:",
      '        return rf"\\{user}:{value}"',
      '    return inner(7) + ":" + str(user)',
      "",
      "value = 7",
      "def lam_case(user: int):",
      "    return [user, lambda value: value, value][2]",
      "",
      "def walrus_case():",
      "    results = [(user := n) for n in [1, 2]]",
      "    return user, results",
    ].join("\n"),
  );

  const executor = buildExecutor({ sessionId: "r3-py", workspaceRoot: root, lspPort: manager });

  assertBlockedRename(
    await executor.execute({
      id: "tc-py-1",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "cases.py",
        line: 1,
        character: 13,
        new_name: "value",
      },
    }),
  );

  assertBlockedRename(
    await executor.execute({
      id: "tc-py-2",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "cases.py",
        line: 7,
        character: 14,
        new_name: "value",
      },
    }),
  );

  assertBlockedRename(
    await executor.execute({
      id: "tc-py-3",
      name: "LSP",
      input: {
        operation: "previewRename",
        file_path: "cases.py",
        line: 11,
        character: 17,
        new_name: "n",
      },
    }),
  );
});

test("real TS + JSON servers via handleProjectNativeLspCall & ProjectNativeServer reject stale cross-file mutation during final verify", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r3-real-native-"));
  const workspace = {
    workspacePath: root,
    workspaceIdentity: `ws:${root}`,
    workspaceKey: `ws:${root}`,
  };
  const signal = new AbortController().signal;
  let nativeServer: ProjectNativeServer | undefined;
  const manager = await createWorkspaceLiveLsp(t, root, async () => {
    await handleProjectNativeLspCall({
      method: "releaseScanLease",
      payload: { scanLeaseIds: ["lease-a", "lease-b"] },
      workspace,
      manager,
      signal,
    }).catch((_cleanupErr) => {
      // 测试收尾释放可能已被提前释放的扫描租约，无需向上抛错。
    });
    await nativeServer?.close();
  });
  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.json");
  await writeFile(aPath, "export const count: number = 1;\n");
  await writeFile(bPath, '{ "ok": true }\n');

  const caps = decodeProjectNativeValue(
    await handleProjectNativeLspCall({
      method: "capabilities",
      payload: { negotiate: true, acceptScanLease: true },
      workspace,
      manager,
      signal,
    }),
  ) as { supportsScanLease?: boolean };
  assert.equal(caps.supportsScanLease, true);

  const envA = decodeProjectNativeValue(
    await handleProjectNativeLspCall({
      method: "query",
      payload: {
        operation: "diagnostics",
        filePath: aPath,
        position: { line: 0, character: 0 },
        includeSourceHash: true,
        scanLeaseId: "lease-a",
      },
      workspace,
      manager,
      signal,
    }),
  ) as {
    $lspDelivery: true;
    result: { status: string };
    meta?: { serverId: string };
    hasLease: boolean;
  };
  assert.equal(envA.$lspDelivery, true);
  assert.equal(envA.result.status, "empty");
  assert.ok(envA.meta?.serverId);
  assert.equal(envA.hasLease, true);

  const envB = decodeProjectNativeValue(
    await handleProjectNativeLspCall({
      method: "query",
      payload: {
        operation: "diagnostics",
        filePath: bPath,
        position: { line: 0, character: 0 },
        includeSourceHash: true,
        scanLeaseId: "lease-b",
      },
      workspace,
      manager,
      signal,
    }),
  ) as {
    $lspDelivery: true;
    result: { status: string };
    meta?: { serverId: string };
    hasLease: boolean;
  };
  assert.equal(envB.result.status, "empty");
  assert.ok(envB.meta?.serverId);
  assert.equal(envB.hasLease, true);

  // 在终态核验前改写 a.ts 注入 TS2322，目标端原子 verifyScanLease 必须报 source_changed！
  await writeFile(aPath, 'export const count: number = "broken";\n');
  await assert.rejects(
    handleProjectNativeLspCall({
      method: "verifyScanLease",
      payload: { scanLeaseIds: ["lease-a", "lease-b"] },
      workspace,
      manager,
      signal,
    }),
    { code: "source_changed" },
  );

  nativeServer = new ProjectNativeServer(undefined, async () => manager);
  const realRes = decodeProjectNativeValue(
    await nativeServer.call({
      request: {
        ownerId: "owner-r3",
        callId: "call-rp-1",
        routeToken: "tok",
        operation: {
          port: "filesystem",
          method: "realpath",
          args: [encodeProjectNativeValue({ path: aPath })],
        },
      },
      workspace,
    }),
  ) as { path: string };
  assert.equal((await readFile(realRes.path, "utf8")).includes('"broken"'), true);
});
