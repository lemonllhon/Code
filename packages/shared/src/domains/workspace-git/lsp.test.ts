import assert from "node:assert/strict";
import test from "node:test";
import {
  lspBatchQuerySchema,
  lspBatchResultSchema,
  lspCapabilitiesSchema,
  lspQuerySchema,
  lspResultSchema,
  redactLspDiagnosticText,
} from "./lsp.js";
import { projectNativeOperationSchema } from "./projectNative.js";

const point = { line: 1, character: 1 };
const range = { start: point, end: point };
const base = { status: "ok", omitted: 0, truncated: false };
test("Rust and generic workspace incompleteness require partial status and fixed reasons", () => {
  for (const reason of ["rust_workspace_incomplete", "workspace_incomplete"]) {
    const result = {
      ...base,
      operation: "impact",
      status: "partial",
      locations: [],
      reasons: [reason],
    };
    assert.ok(lspResultSchema.safeParse(result).success);
    assert.ok(!lspResultSchema.safeParse({ ...result, status: "empty" }).success);
    assert.ok(!lspResultSchema.safeParse({ ...result, message: "private" }).success);
    assert.ok(!lspResultSchema.safeParse({ ...result, reasons: ["warning"] }).success);
  }
});

test("diagnostics are bounded, distinct from navigation and versioned", () => {
  const item = { range, severity: 1, message: "type mismatch" };
  const result = { ...base, operation: "diagnostics", version: 2, diagnostics: [item] };
  assert.ok(lspResultSchema.safeParse(result).success);
  for (const invalid of [
    { version: -1 },
    { locations: [] },
    { operation: "hover", hover: null },
    { diagnostics: [] },
    { diagnostics: Array(51).fill(item) },
    { diagnostics: [{ ...item, severity: 9 }] },
    { diagnostics: [{ ...item, message: "x".repeat(1025) }] },
  ])
    assert.ok(!lspResultSchema.safeParse({ ...result, ...invalid }).success);
});

test("hierarchies cross the native boundary without opaque server data or foreign paths", () => {
  for (const operation of ["incomingCalls", "outgoingCalls", "supertypes", "subtypes", "impact"]) {
    const request = { filePath: "a.ts", position: point, operation };
    assert.ok(lspQuerySchema.safeParse(request).success);
    const item = { file_path: "a.ts", range, name: "work" };
    const result = { ...base, operation, locations: [item] };
    assert.ok(lspResultSchema.safeParse(result).success);
    for (const invalid of [{ file_path: "../b.ts" }, { data: {} }, { relation: "unknown" }])
      assert.ok(
        !lspResultSchema.safeParse({ ...result, locations: [{ ...item, ...invalid }] }).success,
      );
  }
});

test("LSP batch wire schemas and projectNativeOperationSchema enforce strict batch bounds", () => {
  assert.ok(lspCapabilitiesSchema.safeParse({ version: 1, extensions: [".ts"] }).success);
  assert.ok(
    lspCapabilitiesSchema.safeParse({
      version: 1,
      extensions: [".ts"],
      supportsBatch: true,
      supportsExplicitCharacter: true,
      futureCapabilityFlag: true,
    }).success,
  );
  assert.ok(
    projectNativeOperationSchema.safeParse({
      port: "lsp",
      method: "capabilities",
      args: [{ negotiate: true }],
    }).success,
  );
  assert.ok(
    !projectNativeOperationSchema.safeParse({
      port: "lsp",
      method: "capabilities",
      args: [{ unknown: true }],
    }).success,
  );
  const validBatch = {
    filePath: "src/app.ts",
    includeSourceHash: true,
    items: [
      { operation: "hover", position: { line: 0, character: 0 } },
      { operation: "findReferences", position: { line: 0, character: 0 }, symbolName: "foo" },
    ],
  };
  assert.ok(lspBatchQuerySchema.safeParse(validBatch).success);
  assert.ok(!lspBatchQuerySchema.safeParse({ ...validBatch, items: [] }).success);
  assert.ok(
    !lspBatchQuerySchema.safeParse({
      ...validBatch,
      items: Array.from({ length: 9 }, () => validBatch.items[0]),
    }).success,
  );
  assert.ok(!lspBatchQuerySchema.safeParse({ ...validBatch, workspaceRoot: "/injected" }).success);
  assert.ok(
    projectNativeOperationSchema.safeParse({
      port: "lsp",
      method: "queryBatch",
      args: [validBatch],
    }).success,
  );
  assert.ok(
    !projectNativeOperationSchema.safeParse({
      port: "filesystem",
      method: "queryBatch",
      args: [validBatch],
    }).success,
  );
  assert.ok(
    lspBatchResultSchema.safeParse([
      {
        ok: true,
        result: { ...base, operation: "hover", hover: { text: "number" } },
      },
      { ok: false, code: "unsupported_operation" },
    ]).success,
  );
  assert.ok(!lspBatchResultSchema.safeParse([{ ok: false, code: "unknown_code" }]).success);

  // Positionless workspaceSymbol locations may omit range, while other operations still require range
  assert.ok(
    lspResultSchema.safeParse({
      ...base,
      operation: "workspaceSymbol",
      locations: [{ file_path: "src/types.ts", name: "Alpha", kind: "function" }],
    }).success,
  );
  assert.ok(
    !lspResultSchema.safeParse({
      ...base,
      operation: "goToDefinition",
      locations: [{ file_path: "src/types.ts", name: "Alpha" }],
    }).success,
  );
  assert.ok(
    lspQuerySchema.safeParse({
      operation: "hover",
      filePath: "a.ts",
      position: { line: 1, character: 0 },
      symbolName: "nameX",
      explicitCharacter: false,
    }).success,
  );
});

test("redaction distinguishes file locations and spaced leaf names from surrounding prose", () => {
  const cases = [
    ["找不到/库/例/样本.ts:3:12", "找不到[path redacted]"],
    ["读取/用户/乙/应用/文件.ts:10:2失败", "读取[path redacted]失败"],
    ["检查/甲/乙.ts:7，请重试", "检查[path redacted]，请重试"],
    ["找不到/库/例/样本.ts:3:12: error", "找不到[path redacted]: error"],
    ['"/tmp/file with spaces.ts:3:12 is missing"', '"[path redacted] is missing"'],
    ["Open /tmp/project name/file with spaces.ts.", "Open [path redacted]."],
    ["/tmp/dir with node:fs/promises", "[path redacted] with node:fs/promises"],
    ["Open /tmp/project name/file with spaces.ts in editor", "Open [path redacted] in editor"],
    ["查看/tmp/file with spaces.ts:4:2失败", "查看[path redacted]失败"],
    [
      "/tmp/project with @scope/pkg or ./relative.ts",
      "[path redacted] with @scope/pkg or ./relative.ts",
    ],
    ["/tmp/project is missing helper.ts", "[path redacted] is missing helper.ts"],
  ] as const;
  for (const [input, text] of cases) {
    assert.deepEqual(redactLspDiagnosticText(input), { text, redacted: true }, input);
  }
  const prose = "输入/输出与读/写/执行，使用 ./relative.ts:3:12、@scope/pkg 和 node:fs/promises";
  assert.deepEqual(redactLspDiagnosticText(prose), { text: prose, redacted: false });
});

test("redactLspDiagnosticText redacts angle-bracketed and parenthesized absolute paths without swallowing trailing text", () => {
  assert.deepEqual(redactLspDiagnosticText("/opt/test/hello.ts"), {
    text: "[path redacted]",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("</opt/dir/file.ts>"), {
    text: "<[path redacted]>",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("<summary>ok</summary>"), {
    text: "<summary>ok</summary>",
    redacted: false,
  });
  assert.deepEqual(redactLspDiagnosticText("C:/Program Files (x86)/Example/App.dll"), {
    text: "[path redacted]",
    redacted: true,
  });
  assert.deepEqual(
    redactLspDiagnosticText("Error in (C:\\Program Files (x86)\\Vendor\\Tool.exe) now"),
    {
      text: "Error in ([path redacted]) now",
      redacted: true,
    },
  );
  assert.deepEqual(redactLspDiagnosticText("/home/team/name.ts uses @scope/pkg and ./relative"), {
    text: "[path redacted] uses @scope/pkg and ./relative",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("See file:///private/f.ts and \\\\host\\share\\a.ts."), {
    text: "See [path redacted] and [path redacted].",
    redacted: true,
  });
  // CJK-adjacent paths, multi-word spaced leaf filenames, and bracketed route directories
  assert.deepEqual(redactLspDiagnosticText("找不到/home/alice/project/a.ts"), {
    text: "找不到[path redacted]",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("文件位于C:/Users/Alice/Desktop/a.ts，请检查"), {
    text: "文件位于[path redacted]，请检查",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("读取/home/alice/a.ts的错误"), {
    text: "读取[path redacted]的错误",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("支持输入/输出与启用/禁用切换"), {
    text: "支持输入/输出与启用/禁用切换",
    redacted: false,
  });
  for (const path of ["/用户/项目/文件.ts", "/工作目录/示例代码/测试.ts", "/文档.ts"]) {
    assert.deepEqual(redactLspDiagnosticText(`找不到${path}，请检查`), {
      text: "找不到[path redacted]，请检查",
      redacted: true,
    });
  }
  assert.deepEqual(redactLspDiagnosticText("/tmp/my secret document.txt"), {
    text: "[path redacted]",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("Cannot open /tmp/my secret document.txt in editor"), {
    text: "Cannot open [path redacted] in editor",
    redacted: true,
  });
  assert.deepEqual(
    redactLspDiagnosticText("Open /tmp/Research and Development/data/thing.ts in editor"),
    { text: "Open [path redacted] in editor", redacted: true },
  );
  assert.deepEqual(redactLspDiagnosticText("/tmp/project and @scope/pkg or ./local"), {
    text: "[path redacted] and @scope/pkg or ./local",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("/home/demo/[group]/src/index.ts"), {
    text: "[path redacted]",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("See [/home/demo/[group]/src/index.ts] here"), {
    text: "See [[path redacted]] here",
    redacted: true,
  });

  // Special URIs (spaces, brackets, single-slash file:/, jar:file:/), compiler flags, tilde, Windows root-relative,
  // JSON-escaped paths, quoted extensionless paths, apostrophes/braces/commas/fullwidth parens, CJK extensionless dirs, and //comment preservation
  assert.deepEqual(
    redactLspDiagnosticText("See file:///C:/Program Files (x86)/O'Brien/{tenant}/app.ts now"),
    { text: "See [path redacted] now", redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText("jar:file:/Users/alice/my app.jar!/com/example/Main.class"),
    { text: "[path redacted]", redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText("clang -I/Users/alice/inc -IC:\\Users\\alice\\inc -isystem/opt/sys"),
    { text: "clang -I[path redacted] -I[path redacted] -isystem[path redacted]", redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText("Home ~/secret/a.ts and ~alice/proj/b.rs and ~\\AppData\\c.json"),
    {
      text: "Home [path redacted] and [path redacted] and [path redacted]",
      redacted: true,
    },
  );
  assert.deepEqual(
    redactLspDiagnosticText("Root-rel \\Users\\Alice\\My App\\index.ts and escape \\r\\n"),
    { text: "Root-rel [path redacted] and escape \\r\\n", redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText('JSON path "C:\\\\Users\\\\Alice\\\\My Secret Folder\\\\README" ok'),
    { text: 'JSON path "[path redacted]" ok', redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText(
      "See /Users/O'Brien/report (final, v2)/node.js projects/2026 - Alpha/a.ts",
    ),
    { text: "See [path redacted]", redacted: true },
  );
  assert.deepEqual(
    redactLspDiagnosticText("目录/Users/alice/项目（二期）/文档【终版】/main.go错误"),
    { text: "目录[path redacted]错误", redacted: true },
  );
  assert.deepEqual(redactLspDiagnosticText("找不到/用户/项目/秘密目录"), {
    text: "找不到[path redacted]",
    redacted: true,
  });
  assert.deepEqual(redactLspDiagnosticText("选择读/写/执行权限与增/删/改/查"), {
    text: "选择读/写/执行权限与增/删/改/查",
    redacted: false,
  });
  assert.deepEqual(redactLspDiagnosticText("//go:embed assets\n//comment about foo"), {
    text: "//go:embed assets\n//comment about foo",
    redacted: false,
  });
  assert.deepEqual(redactLspDiagnosticText('"/home/alice/a.ts is missing"'), {
    text: '"[path redacted] is missing"',
    redacted: true,
  });
});
