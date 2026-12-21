import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { applyPreviewPatch } from "./test-support/apply-preview-patch.js";

const RENAME_POSITION = { line: 1, character: 2 };

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noEmit: true,
    module: "NodeNext",
    moduleResolution: "NodeNext",
    allowImportingTsExtensions: true,
  },
});

async function makeWorkspace(
  label: string,
  t: { after: (fn: () => void | Promise<void>) => void },
  appLines: string[],
): Promise<{ root: string; manager: ReturnType<typeof createLspManager> }> {
  const root = await mkdtemp(join(tmpdir(), `lcode-6-6-34-${label}-`));
  const manager = createLspManager([
    (await bundledServers(process.env)).find((s) => s.id === "typescript")!,
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await Promise.all([
    writeFile(join(root, "tsconfig.json"), TSCONFIG),
    writeFile(join(root, "model.ts"), "export interface Row {\n  qty: number;\n}\n"),
    writeFile(join(root, "app.ts"), [...appLines, ""].join("\n")),
  ]);
  return { root, manager };
}

const previewQuery = (workspaceRoot: string) => ({
  workspaceRoot,
  filePath: "model.ts",
  operation: "previewRename" as const,
  position: RENAME_POSITION,
  query: "total",
});

async function runApp(root: string) {
  const { stdout } = await promisify(execFile)(process.execPath, ["app.ts"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  return stdout.trim();
}

async function assertDangerous(
  label: string,
  t: { after: (fn: () => void | Promise<void>) => void },
  appLines: string[],
): Promise<void> {
  const { root, manager } = await makeWorkspace(label, t, appLines);
  assert.equal(await runApp(root), "7", "baseline program output must be 7");
  await assert.rejects(manager.query(previewQuery(root)), { code: "unsupported_operation" });
}

async function assertSafe(
  label: string,
  t: { after: (fn: () => void | Promise<void>) => void },
  appLines: string[],
): Promise<void> {
  const { root, manager } = await makeWorkspace(label, t, appLines);
  assert.equal(await runApp(root), "7", "baseline program output must be 7");
  const preview = await manager.query(previewQuery(root));
  assert.equal(preview.status, "ok", JSON.stringify(preview));
  assert.ok(preview.preview?.patch, JSON.stringify(preview));
  await applyPreviewPatch(root, preview.preview!.patch!);
  assert.equal(await runApp(root), "7", "safe rename must keep program output at 7");
}

test(
  "6.6.34 P1 #1: ReadonlyMap parameter fed by mutable Map with unannotated value must reject; annotated Map stays safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "typescript")) {
      return t.skip("bundled typescript server unavailable");
    }
    await assertDangerous("01-unsafe", t, [
      'import type { Row } from "./model.ts";',
      'const m = new Map([["a", { qty: 7, total: 3 }]]);',
      "function read(map: ReadonlyMap<string, Row>) {",
      '  return map.get("a")!.qty;',
      "}",
      "console.log(read(m));",
    ]);
    await assertSafe("01-safe", t, [
      'import type { Row } from "./model.ts";',
      'const m = new Map<string, Row>([["a", { qty: 7 }]]);',
      "function read(map: ReadonlyMap<string, Row>) {",
      '  return map.get("a")!.qty;',
      "}",
      "console.log(read(m));",
    ]);
  },
);

test(
  "6.6.34 P1 #2: spread argument into rest parameter must check element source; annotated array stays safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "typescript")) {
      return t.skip("bundled typescript server unavailable");
    }
    await assertDangerous("02-unsafe", t, [
      'import type { Row } from "./model.ts";',
      "const xs = [{ qty: 7, total: 3 }];",
      "function read(...rows: Row[]) {",
      "  return rows[0]!.qty;",
      "}",
      "console.log(read(...xs));",
    ]);
    await assertSafe("02-safe", t, [
      'import type { Row } from "./model.ts";',
      "const xs: Row[] = [{ qty: 7 }];",
      "function read(...rows: Row[]) {",
      "  return rows[0]!.qty;",
      "}",
      "console.log(read(...xs));",
    ]);
  },
);

test(
  "6.6.34 P1 #3: function passed as map callback must pair callback parameter types; annotated rows stay safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "typescript")) {
      return t.skip("bundled typescript server unavailable");
    }
    await assertDangerous("03-unsafe", t, [
      'import type { Row } from "./model.ts";',
      "const rows = [{ qty: 7, total: 3 }];",
      "function read(r: Row) {",
      "  return r.qty;",
      "}",
      "console.log(rows.map(read)[0]);",
    ]);
    await assertSafe("03-safe", t, [
      'import type { Row } from "./model.ts";',
      "const rows: Row[] = [{ qty: 7 }];",
      "function read(r: Row) {",
      "  return r.qty;",
      "}",
      "console.log(rows.map(read)[0]);",
    ]);
  },
);

test(
  "6.6.34 P1 #4: default parameter initializer object must be checked as source; annotated fallback stays safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "typescript")) {
      return t.skip("bundled typescript server unavailable");
    }
    await assertDangerous("04-unsafe", t, [
      'import type { Row } from "./model.ts";',
      "const fallback = { qty: 7, total: 3 };",
      "function read(r: Row = fallback) {",
      "  return r.qty;",
      "}",
      "console.log(read());",
    ]);
    await assertSafe("04-safe", t, [
      'import type { Row } from "./model.ts";',
      "const fallback: Row = { qty: 7 };",
      "function read(r: Row = fallback) {",
      "  return r.qty;",
      "}",
      "console.log(read());",
    ]);
  },
);

test(
  "6.6.34 P1 #5: nested structural budget exhaustion must fail closed; shallow annotated value stays safe",
  { timeout: 60_000 },
  async (t) => {
    if (!(await bundledServers(process.env)).some((s) => s.id === "typescript")) {
      return t.skip("bundled typescript server unavailable");
    }
    // 7 层：现有实现到达 depth=7 后直接 return，被误当作已验证安全。
    await assertDangerous("05-unsafe-7", t, [
      'import type { Row } from "./model.ts";',
      "const deep = { a: { a: { a: { a: { a: { a: { a: { qty: 7, total: 3 } } } } } } } };",
      "function read(x: { a: { a: { a: { a: { a: { a: { a: Row } } } } } } }) {",
      "  return x.a.a.a.a.a.a.a.qty;",
      "}",
      "console.log(read(deep));",
    ]);
    // 6 层：修复前已能拒绝，作为回归基线保留。
    await assertDangerous("05-unsafe-6", t, [
      'import type { Row } from "./model.ts";',
      "const deep = { a: { a: { a: { a: { a: { a: { qty: 7, total: 3 } } } } } } };",
      "function read(x: { a: { a: { a: { a: { a: { a: Row } } } } } }) {",
      "  return x.a.a.a.a.a.a.qty;",
      "}",
      "console.log(read(deep));",
    ]);
    await assertSafe("05-safe", t, [
      'import type { Row } from "./model.ts";',
      "const shallow: Row = { qty: 7 };",
      "function read(x: Row) {",
      "  return x.qty;",
      "}",
      "console.log(read(shallow));",
    ]);
  },
);

test("6.6.34 spreads bind arguments by tuple position, including trailing arguments", async (t) => {
  await assertDangerous("tuple", t, [
    'import type { Row } from "./model.ts";',
    'const pair = ["id", { qty: 7, total: 3 }] as const;',
    "function read(id: string, r: Row) { return r.qty; }",
    "console.log(read(...pair));",
  ]);
  await assertDangerous("trailing", t, [
    'import type { Row } from "./model.ts";',
    'const ids = ["a", "b"] as const;',
    "const item = { qty: 7, total: 3 };",
    "function read(a: string, b: string, r: Row) { return r.qty; }",
    "console.log(read(...ids, item));",
  ]);
});

test("6.6.34 callbacks do not consume extra arguments unless declared rest", async (t) => {
  await assertSafe("ignored", t, [
    'import type { Row } from "./model.ts";',
    "const item: Row = { qty: 7 };",
    "function visit(f: (a: Row, b: { qty: number; total: number }) => number) {",
    "  return f(item, { qty: 8, total: 3 });",
    "}",
    "function read(r: Row) { return r.qty; }",
    "console.log(visit(read));",
  ]);
  await assertDangerous("rest", t, [
    'import type { Row } from "./model.ts";',
    "const rows = [{ qty: 7, total: 3 }];",
    "function visit(f: (a: typeof rows[number]) => number) { return f(rows[0]!); }",
    "function read(...r: Row[]) { return r[0]!.qty; }",
    "console.log(visit(read));",
  ]);
});

test("6.6.34 callback rest tuples compare every supplied slot", async (t) => {
  const app = (item: string) => [
    'import type { Row } from "./model.ts";',
    item,
    "function visit(f: (...a: [number, typeof item]) => number) { return f(0, item); }",
    "function read(...a: [number, Row]) { return a[1].qty; }",
    "console.log(visit(read));",
  ];
  await assertDangerous("tuple-callback", t, app("const item = { qty: 7, total: 3 };"));
  await assertSafe("tuple-callback-safe", t, app("const item: Row = { qty: 7 };"));
  await assertSafe("tuple-ignored", t, [
    'import type { Row } from "./model.ts";',
    "const item: Row = { qty: 7 };",
    "function visit(f: (...a: [Row, { qty: number; total: number }]) => number) {",
    "  return f(item, { qty: 8, total: 3 });",
    "}",
    "function read(...a: [Row]) { return a[0].qty; }",
    "console.log(visit(read));",
  ]);
});

for (const container of ["Set", "ReadonlySet"]) {
  test(`6.6.34 spread ${container} compares yielded values with rest parameters`, async (t) => {
    const app = (item: string) => [
      'import type { Row } from "./model.ts";',
      item,
      ...(container === "ReadonlySet"
        ? ["const items: ReadonlySet<typeof item> = new Set([item]);"]
        : []),
      "function read(...rows: Row[]) { return rows[0]!.qty; }",
      container === "ReadonlySet"
        ? "console.log(read(...items));"
        : "console.log(read(...new Set([item])));",
    ];
    await assertDangerous(container, t, app("const item = { qty: 7, total: 3 };"));
    await assertSafe(container + "-safe", t, app("const item: Row = { qty: 7 };"));
  });
}

test("6.6.34 unrelated nested values do not block safe edits, exhausted checks reject", async (t) => {
  const nest = (n: number, inner: string) => "{ child: ".repeat(n) + inner + " }".repeat(n);
  await assertSafe("unrelated", t, [
    'import type { Row } from "./model.ts";',
    "const item: Row = { qty: 7 };",
    "const unrelated: " + nest(8, "number") + " = " + nest(8, "2") + ";",
    "console.log(item.qty);",
  ]);
  await assertDangerous("exhausted", t, [
    'import type { Row } from "./model.ts";',
    "const item = " + nest(70, "{ qty: 7, total: 3 }") + ";",
    "function read(r: " + nest(70, "Row") + ") { return r" + ".child".repeat(70) + ".qty; }",
    "console.log(read(item));",
  ]);
});
