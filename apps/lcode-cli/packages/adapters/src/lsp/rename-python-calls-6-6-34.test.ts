import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { applyPreviewPatch } from "./test-support/apply-preview-patch.js";

const run = promisify(execFile);

async function findPythonCommand(): Promise<string | undefined> {
  for (const cmd of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) {
    try {
      const args = cmd === "py" ? ["-3", "--version"] : ["--version"];
      await run(cmd, args, { windowsHide: true });
      return cmd;
    } catch {
      /* try next */
    }
  }
  return undefined;
}

async function runPython(cmd: string, file: string, cwd: string): Promise<string> {
  // 同一秒内等长改名可能命中旧 pyc，运行前后的程序必须都读取当前 .py。
  const args = cmd === "py" ? ["-3", "-B", file] : ["-B", file];
  const result = await run(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  return result.stdout.trim();
}

const BILLING_TOTAL = [
  "def total(base: int = 5, **options: int) -> tuple[int, dict[str, int]]:",
  "    return base, options",
  "",
].join("\n");

interface Scenario {
  root: string;
  preview: (
    filePath: string,
    position: { line: number; character: number },
    query: string,
  ) => ReturnType<ReturnType<typeof createLspManager>["query"]>;
}

async function makeScenario(
  t: { after: (fn: () => void | Promise<void>) => void },
  files: Record<string, string>,
): Promise<Scenario> {
  const manager = createLspManager([
    (await bundledServers(process.env)).find((s) => s.id === "basedpyright")!,
  ]);
  const root = await mkdtemp(join(tmpdir(), "lcode-py-calls-6-6-34-"));
  t.after(async () => {
    try {
      await manager.close();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(root, name), text);
  }
  return {
    root,
    preview: (filePath, position, query) =>
      manager.query({
        workspaceRoot: root,
        filePath,
        operation: "previewRename",
        position,
        query,
      }),
  };
}

async function assertDangerous(
  scenario: Scenario,
  filePath: string,
  position: { line: number; character: number },
  query: string,
): Promise<void> {
  await assert.rejects(scenario.preview(filePath, position, query), {
    code: "unsupported_operation",
  });
}

test(
  "6.6.34 P1-1: dict unpack using old param name must reject; unrelated key and explicit kwarg stay safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "basedpyright")) {
      return t.skip("bundled basedpyright server unavailable");
    }
    const pyCmd = await findPythonCommand();
    const defPos = { line: 0, character: 10 };

    // 危险：total(**{"base": 7}) 中 base→price，7 会退入 **options。
    const danger = await makeScenario(t, {
      "billing.py": BILLING_TOTAL,
      "main.py": 'from billing import total\nprint(total(**{"base": 7}))\n',
    });
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", danger.root), "(7, {})");
    await assertDangerous(danger, "billing.py", defPos, "price");

    // 安全对照：展开键与旧/新形参都无关，输出保持不变。
    const safeUnpack = await makeScenario(t, {
      "billing.py": BILLING_TOTAL,
      "main.py": 'from billing import total\nprint(total(**{"tax": 7}))\n',
    });
    const before = pyCmd ? await runPython(pyCmd, "main.py", safeUnpack.root) : undefined;
    const preview = await safeUnpack.preview("billing.py", defPos, "price");
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch, JSON.stringify(preview));
    await applyPreviewPatch(safeUnpack.root, preview.preview.patch);
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", safeUnpack.root), before);

    // 安全对照：显式关键字 total(base=7) 会同步改写，输出保持不变。
    const safeExplicit = await makeScenario(t, {
      "billing.py": BILLING_TOTAL,
      "main.py": "from billing import total\nprint(total(base=7))\n",
    });
    const preview2 = await safeExplicit.preview("billing.py", defPos, "price");
    assert.equal(preview2.status, "ok", JSON.stringify(preview2));
    assert.ok(preview2.preview?.patch, JSON.stringify(preview2));
    await applyPreviewPatch(safeExplicit.root, preview2.preview.patch);
    assert.match(await readFile(join(safeExplicit.root, "main.py"), "utf8"), /total\(price=7\)/u);
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", safeExplicit.root), "(7, {})");
  },
);

test(
  "6.6.34 P1-2: functools.partial pre-bound keyword must reject colliding rename; non-colliding stays safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "basedpyright")) {
      return t.skip("bundled basedpyright server unavailable");
    }
    const pyCmd = await findPythonCommand();
    const defPos = { line: 0, character: 10 };
    const partialMain = [
      "from billing import total",
      "from functools import partial",
      "charge = partial(total, tax=2)",
      "print(charge())",
      "",
    ].join("\n");

    // 危险：partial(total, tax=2) 中 base→tax，预绑定值被新形参接走。
    const danger = await makeScenario(t, {
      "billing.py": BILLING_TOTAL,
      "main.py": partialMain,
    });
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", danger.root), "(5, {'tax': 2})");
    await assertDangerous(danger, "billing.py", defPos, "tax");

    // 安全对照：改为无冲突名 price，输出不变。
    const safe = await makeScenario(t, {
      "billing.py": BILLING_TOTAL,
      "main.py": partialMain,
    });
    const before = pyCmd ? await runPython(pyCmd, "main.py", safe.root) : undefined;
    const preview = await safe.preview("billing.py", defPos, "price");
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch, JSON.stringify(preview));
    await applyPreviewPatch(safe.root, preview.preview.patch);
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", safe.root), before);
  },
);

test(
  "6.6.34 P1-3: cross-file constructor call must reject colliding __init__ param rename; safe name stays valid",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "basedpyright")) {
      return t.skip("bundled basedpyright server unavailable");
    }
    const pyCmd = await findPythonCommand();
    const defPos = { line: 1, character: 23 };
    const billing = [
      "class Invoice:",
      "    def __init__(self, base: int = 5, **options: int) -> None:",
      "        self.amount: int = base",
      "        self.options = options",
      "",
    ].join("\n");

    // 危险：Invoice(5, tax=2) 位置+关键字重复绑定。
    const dangerPos = await makeScenario(t, {
      "billing.py": billing,
      "main.py":
        "from billing import Invoice\nbill = Invoice(5, tax=2)\nprint(bill.amount, bill.options)\n",
    });
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", dangerPos.root), "5 {'tax': 2}");
    await assertDangerous(dangerPos, "billing.py", defPos, "tax");

    // 危险：Invoice(tax=2) 关键字被新形参接走。
    const dangerKw = await makeScenario(t, {
      "billing.py": billing,
      "main.py":
        "from billing import Invoice\nbill = Invoice(tax=2)\nprint(bill.amount, bill.options)\n",
    });
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", dangerKw.root), "5 {'tax': 2}");
    await assertDangerous(dangerKw, "billing.py", defPos, "tax");

    // 安全对照：改为无冲突名 price，双实参调用仍成功，输出不变。
    const safe = await makeScenario(t, {
      "billing.py": billing,
      "main.py":
        "from billing import Invoice\nbill = Invoice(5, tax=2)\nprint(bill.amount, bill.options)\n",
    });
    const before = pyCmd ? await runPython(pyCmd, "main.py", safe.root) : undefined;
    const preview = await safe.preview("billing.py", defPos, "price");
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch, JSON.stringify(preview));
    await applyPreviewPatch(safe.root, preview.preview.patch);
    if (pyCmd) assert.equal(await runPython(pyCmd, "main.py", safe.root), before);
  },
);

test(
  "6.6.34 P2-4: unrelated class method with same name must not block safe rename; real same-method collision still rejects",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "basedpyright")) {
      return t.skip("bundled basedpyright server unavailable");
    }
    const pyCmd = await findPythonCommand();
    const defPos = { line: 1, character: 19 };
    const model = [
      "class Invoice:",
      "    def read(self, base: int = 1) -> int:",
      "        return base",
      "class Receipt:",
      "    def read(self, *, tax: int) -> int:",
      "        return tax",
      "print(Invoice().read(7), Receipt().read(tax=3))",
      "",
    ].join("\n");

    // 安全：Invoice.read 的 base→tax 不应被无继承关系的 Receipt.read(tax=3) 误拒。
    const safe = await makeScenario(t, { "model.py": model });
    const before = pyCmd ? await runPython(pyCmd, "model.py", safe.root) : undefined;
    if (pyCmd) assert.equal(before, "7 3");
    const preview = await safe.preview("model.py", defPos, "tax");
    assert.equal(preview.status, "ok", JSON.stringify(preview));
    assert.ok(preview.preview?.patch, JSON.stringify(preview));
    await applyPreviewPatch(safe.root, preview.preview.patch);
    if (pyCmd) assert.equal(await runPython(pyCmd, "model.py", safe.root), before);

    // 真实碰撞对照：Invoice().read(tax=3) 与同一方法的关键字冲突仍须拒绝。
    const realCollision = await makeScenario(t, {
      "model.py": [
        "class Invoice:",
        "    def read(self, base: int = 1) -> int:",
        "        return base",
        "print(Invoice().read(tax=3))",
        "",
      ].join("\n"),
    });
    await assertDangerous(realCollision, "model.py", defPos, "tax");
  },
);
