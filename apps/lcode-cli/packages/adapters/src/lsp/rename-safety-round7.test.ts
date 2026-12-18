import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

function findPythonCommand(): string | undefined {
  for (const cmd of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
    try {
      const args = cmd === "py" ? ["-3", "--version"] : ["--version"];
      execFileSync(cmd, args, { stdio: "ignore", windowsHide: true });
      return cmd;
    } catch {
      /* try next */
    }
  }
  return undefined;
}

function runPython(cmd: string, file: string, cwd: string): string {
  const args = cmd === "py" ? ["-3", file] : [file];
  return execFileSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

async function applyPreviewPatch(root: string, patchText: string): Promise<void> {
  const lines = patchText.split("\n");
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx++]!;
    if (!line.startsWith("*** Update File: ")) continue;
    const relPath = line.slice("*** Update File: ".length).trim();
    const target = join(root, relPath);
    const original = await readFile(target, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const trailingNl = original.endsWith("\n");
    const fileLines = original.replaceAll("\r\n", "\n").split("\n");
    if (trailingNl) fileLines.pop();
    while (idx < lines.length && !lines[idx]!.startsWith("*** ")) {
      if (!lines[idx]!.startsWith("@@")) {
        idx++;
        continue;
      }
      idx++;
      const oldBlock: string[] = [];
      const newBlock: string[] = [];
      while (
        idx < lines.length &&
        !lines[idx]!.startsWith("@@") &&
        !lines[idx]!.startsWith("*** ")
      ) {
        const row = lines[idx++]!;
        if (row.startsWith(" ")) {
          oldBlock.push(row.slice(1));
          newBlock.push(row.slice(1));
        } else if (row.startsWith("-")) oldBlock.push(row.slice(1));
        else if (row.startsWith("+")) newBlock.push(row.slice(1));
      }
      const pos = fileLines.findIndex(
        (_, start) =>
          start + oldBlock.length <= fileLines.length &&
          oldBlock.every((text, offset) => fileLines[start + offset] === text),
      );
      assert.ok(pos >= 0, `hunk mismatch in ${relPath}: ${JSON.stringify(oldBlock)}`);
      fileLines.splice(pos, oldBlock.length, ...newBlock);
    }
    await writeFile(target, fileLines.join(eol) + (trailingNl ? eol : ""));
  }
}

test(
  "Audit-6.6.32 #01: TS structural rename blocks unannotated array/nested element field hijack while allowing explicit types",
  { timeout: 30_000 },
  async (t) => {
    const tsServer = (await bundledServers(process.env)).find((s) => s.id === "typescript");
    if (!tsServer) return t.skip("bundled typescript server unavailable");

    // 1. 复现缺陷 01：未显式标注数组元素含旧/新两字段，将 Row.qty 改为 total 会使输出由 7 变 3，必须拒绝。
    const unsafeRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-01-unsafe-"));
    const manager = createLspManager([tsServer]);
    t.after(async () => {
      await manager.close();
      await rm(unsafeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    await Promise.all([
      writeFile(
        join(unsafeRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
          },
        }),
      ),
      writeFile(join(unsafeRoot, "model.ts"), "export interface Row {\n  qty: number;\n}\n"),
      writeFile(
        join(unsafeRoot, "app.ts"),
        [
          'import type { Row } from "./model.ts";',
          "const input = [{ qty: 7, total: 3 }];",
          "function read(rows: readonly Row[]) {",
          "  return rows[0]!.qty;",
          "}",
          "console.log(read(input));",
          "",
        ].join("\n"),
      ),
    ]);
    await assert.rejects(
      manager.query({
        workspaceRoot: unsafeRoot,
        filePath: "model.ts",
        operation: "previewRename",
        position: { line: 1, character: 2 },
        query: "total",
      }),
      { code: "unsupported_operation" },
    );

    // 2. 嵌套对象/Record 形态同样必须拦截。
    const nestedRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-01-nested-"));
    t.after(() => rm(nestedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    await Promise.all([
      writeFile(
        join(nestedRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
          },
        }),
      ),
      writeFile(join(nestedRoot, "model.ts"), "export interface Row {\n  qty: number;\n}\n"),
      writeFile(
        join(nestedRoot, "app.ts"),
        [
          'import type { Row } from "./model.ts";',
          "const bag = { first: { qty: 7, total: 3 } };",
          "function read(map: Record<string, Row>) {",
          "  return map.first!.qty;",
          "}",
          "console.log(read(bag));",
          "",
        ].join("\n"),
      ),
    ]);
    await assert.rejects(
      manager.query({
        workspaceRoot: nestedRoot,
        filePath: "model.ts",
        operation: "previewRename",
        position: { line: 1, character: 2 },
        query: "total",
      }),
      { code: "unsupported_operation" },
    );

    // 3. 安全对照：显式标注 `const input: Row[] = [{ qty: 7 }]` 必须成功，补丁写入后运行输出保持 7。
    const safeRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-01-safe-"));
    t.after(() => rm(safeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    await Promise.all([
      writeFile(
        join(safeRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
          },
        }),
      ),
      writeFile(join(safeRoot, "model.ts"), "export interface Row {\n  qty: number;\n}\n"),
      writeFile(
        join(safeRoot, "app.ts"),
        [
          'import type { Row } from "./model.ts";',
          "const input: Row[] = [{ qty: 7 }];",
          "function read(rows: readonly Row[]) {",
          "  return rows[0]!.qty;",
          "}",
          "console.log(read(input));",
          "",
        ].join("\n"),
      ),
    ]);
    const beforeOut = execFileSync(process.execPath, ["app.ts"], {
      cwd: safeRoot,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    assert.equal(beforeOut, "7");
    const preview = await manager.query({
      workspaceRoot: safeRoot,
      filePath: "model.ts",
      operation: "previewRename",
      position: { line: 1, character: 2 },
      query: "total",
    });
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch);
    await applyPreviewPatch(safeRoot, preview.preview!.patch!);
    const afterOut = execFileSync(process.execPath, ["app.ts"], {
      cwd: safeRoot,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    assert.equal(afterOut, "7");
  },
);

test(
  "Audit-6.6.32 #02: Python param rename blocks cross-file kwargs, duplicate args, and known-key dict unpacking",
  { timeout: 30_000 },
  async (t) => {
    const pyServer = (await bundledServers(process.env)).find((s) => s.id === "basedpyright");
    if (!pyServer) return t.skip("bundled basedpyright server unavailable");
    const pyCmd = findPythonCommand();
    const manager = createLspManager([pyServer]);
    const dirs: string[] = [];
    t.after(async () => {
      await manager.close();
      await Promise.all(
        dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
      );
    });

    const runScenario = async (mainSource: string, newName: string) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-audit32-02-"));
      dirs.push(root);
      await Promise.all([
        writeFile(
          join(root, "billing.py"),
          [
            "def total(base: int = 5, **options: int) -> tuple[int, dict[str, int]]:",
            "    return base, options",
            "",
          ].join("\n"),
        ),
        writeFile(join(root, "main.py"), mainSource),
      ]);
      return {
        root,
        query: () =>
          manager.query({
            workspaceRoot: root,
            filePath: "billing.py",
            operation: "previewRename",
            position: { line: 0, character: 10 },
            query: newName,
          }),
      };
    };

    // 1. 跨文件 total(tax=2) -> base 改 tax 必须拒绝
    const crossKw = await runScenario("from billing import total\nprint(total(tax=2))\n", "tax");
    await assert.rejects(crossKw.query(), { code: "unsupported_operation" });

    // 2. 跨文件 total(5, tax=2) -> 重复传值必须拒绝
    const crossDup = await runScenario(
      "from billing import total\nprint(total(5, tax=2))\n",
      "tax",
    );
    await assert.rejects(crossDup.query(), { code: "unsupported_operation" });

    // 3. 跨文件已知键字典展开 total(**{"tax": 2}) 与 **dict(tax=2) 均必须拒绝
    const crossUnpack = await runScenario(
      'from billing import total\nprint(total(**{"tax": 2}))\n',
      "tax",
    );
    await assert.rejects(crossUnpack.query(), { code: "unsupported_operation" });

    const crossDictCall = await runScenario(
      "from billing import total\nopts = dict(tax=2)\nprint(total(**opts))\n",
      "tax",
    );
    await assert.rejects(crossDictCall.query(), { code: "unsupported_operation" });

    // 4. 安全对照：改为无冲突名称 price 必须成功且运行结果保持不变
    const safe = await runScenario("from billing import total\nprint(total(tax=2))\n", "price");
    const beforeOut = pyCmd ? runPython(pyCmd, "main.py", safe.root) : undefined;
    const preview = await safe.query();
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch);
    await applyPreviewPatch(safe.root, preview.preview!.patch!);
    if (pyCmd) {
      assert.equal(runPython(pyCmd, "main.py", safe.root), beforeOut);
      assert.equal(beforeOut, "(5, {'tax': 2})");
    }
  },
);

test(
  "Audit-6.6.32 #03: Python positional-only param rename preserves kwarg dict key while normal param still updates call",
  { timeout: 30_000 },
  async (t) => {
    const pyServer = (await bundledServers(process.env)).find((s) => s.id === "basedpyright");
    if (!pyServer) return t.skip("bundled basedpyright server unavailable");
    const pyCmd = findPythonCommand();
    const manager = createLspManager([pyServer]);
    const dirs: string[] = [];
    t.after(async () => {
      await manager.close();
      await Promise.all(
        dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
      );
    });

    // 1. 仅限位置形参（`/` 之前）：只改声明与函数体，调用 fee(5, amount=2) 必须保持原样。
    const posOnlyRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-03-posonly-"));
    dirs.push(posOnlyRoot);
    const posOnlyCode = [
      "def fee(amount: int, /, **options: int) -> tuple[int, dict[str, int]]:",
      "    return amount, options",
      "",
      "print(fee(5, amount=2))",
      "",
    ].join("\n");
    await writeFile(join(posOnlyRoot, "app.py"), posOnlyCode);
    const posOnlyPreview = await manager.query({
      workspaceRoot: posOnlyRoot,
      filePath: "app.py",
      operation: "previewRename",
      position: { line: 0, character: 8 },
      query: "price",
    });
    assert.equal(posOnlyPreview.status, "ok", JSON.stringify(posOnlyPreview));
    assert.ok(posOnlyPreview.preview?.patch);
    await applyPreviewPatch(posOnlyRoot, posOnlyPreview.preview!.patch!);
    const posOnlyUpdated = await readFile(join(posOnlyRoot, "app.py"), "utf8");
    assert.match(posOnlyUpdated, /def fee\(price: int, \/, \*\*options: int\)/);
    assert.match(posOnlyUpdated, /return price, options/);
    assert.match(posOnlyUpdated, /print\(fee\(5, amount=2\)\)/);
    if (pyCmd) {
      assert.equal(runPython(pyCmd, "app.py", posOnlyRoot), "(5, {'amount': 2})");
    }

    // 2. 普通可按关键字传入形参：必须同步改写调用处的 amount=2 -> price=2。
    const normalRoot = await mkdtemp(join(tmpdir(), "lcode-audit32-03-normal-"));
    dirs.push(normalRoot);
    const normalCode = [
      "def fee(amount: int, **options: int) -> tuple[int, dict[str, int]]:",
      "    return amount, options",
      "",
      "print(fee(amount=5, tax=2))",
      "",
    ].join("\n");
    await writeFile(join(normalRoot, "app.py"), normalCode);
    const normalPreview = await manager.query({
      workspaceRoot: normalRoot,
      filePath: "app.py",
      operation: "previewRename",
      position: { line: 0, character: 8 },
      query: "price",
    });
    assert.equal(normalPreview.status, "ok", JSON.stringify(normalPreview));
    await applyPreviewPatch(normalRoot, normalPreview.preview!.patch!);
    const normalUpdated = await readFile(join(normalRoot, "app.py"), "utf8");
    assert.match(normalUpdated, /print\(fee\(price=5, tax=2\)\)/);
    if (pyCmd) {
      assert.equal(runPython(pyCmd, "app.py", normalRoot), "(5, {'tax': 2})");
    }
  },
);

test(
  "Audit-6.6.32 #05: Distinct NFC/NFD Unicode filenames allow two-file TS rename without false merge",
  { timeout: 30_000 },
  async (t) => {
    const tsServer = (await bundledServers(process.env)).find((s) => s.id === "typescript");
    if (!tsServer) return t.skip("bundled typescript server unavailable");
    const root = await mkdtemp(join(tmpdir(), "lcode-audit32-05-"));
    const manager = createLspManager([tsServer]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const nfcName = "caf\u00e9.ts";
    const nfdName = "cafe\u0301.ts";
    await writeFile(join(root, nfcName), "export function readFee() {\n  return 1;\n}\n");
    await writeFile(
      join(root, nfdName),
      `import { readFee } from "./caf\u00e9.ts";\nexport const v = readFee();\n`,
    );
    const [s1, s2] = await Promise.all([
      stat(join(root, nfcName), { bigint: true }),
      stat(join(root, nfdName), { bigint: true }),
    ]);
    if (s1.dev === s2.dev && s1.ino === s2.ino) {
      return t.skip("target filesystem normalizes NFC and NFD into the same file");
    }
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
        },
      }),
    );
    const preview = await manager.query({
      workspaceRoot: root,
      filePath: nfcName,
      operation: "previewRename",
      position: { line: 0, character: 16 },
      query: "loadFee",
    });
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.equal(preview.preview?.files.length, 2, JSON.stringify(preview.preview?.files));
    assert.notEqual(
      pathToFileURL(join(root, nfcName)).href,
      pathToFileURL(join(root, nfdName)).href,
    );
  },
);

test(
  "Audit-6.6.32 #06: codeActions returns identical TS2304 quickfixes at diagnostic position #1, #50, and #51",
  { timeout: 30_000 },
  async (t) => {
    const tsServer = (await bundledServers(process.env)).find((s) => s.id === "typescript");
    if (!tsServer) return t.skip("bundled typescript server unavailable");
    const root = await mkdtemp(join(tmpdir(), "lcode-audit32-06-"));
    const manager = createLspManager([tsServer]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    await Promise.all([
      writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "ESNext" },
        }),
      ),
      writeFile(join(root, "helper.ts"), "export function readValue(): number { return 42; }\n"),
    ]);

    const queryAtIndex = async (beforeErrors: number) => {
      const lines = Array.from(
        { length: beforeErrors },
        (_, i) => `const bad${i}: number = "err${i}";`,
      );
      const targetLine = lines.length;
      lines.push("export const answer = readValue();");
      const fileName = `case_${beforeErrors}.ts`;
      await writeFile(join(root, fileName), lines.join("\n") + "\n");
      const res = await manager.query({
        workspaceRoot: root,
        filePath: fileName,
        operation: "codeActions",
        position: { line: targetLine, character: 23 },
      });
      return res;
    };

    const at1 = await queryAtIndex(0);
    const at50 = await queryAtIndex(49);
    const at51 = await queryAtIndex(50);

    assert.equal(at1.status, "ok", JSON.stringify(at1));
    assert.equal(at50.status, "ok", JSON.stringify(at50));
    assert.equal(at51.status, "ok", JSON.stringify(at51));
    assert.ok((at1.preview?.text ?? "").length > 0);
    assert.equal(at50.preview?.text, at1.preview?.text);
    assert.equal(at51.preview?.text, at1.preview?.text);
  },
);
