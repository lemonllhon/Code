import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { FrameReader, type LanguageConnection } from "./connection.js";
import { queryDiagnostics } from "./diagnostics.js";
import { translateResult } from "./documents.js";
import { queryDocument } from "./query-document.js";

const signal = new AbortController().signal;
const span = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 1 } });

test("LSP protocol bounds headers and payloads and preserves split UTF-8 and coalesced frames", () => {
  const body = JSON.stringify({ message: "正文😀" });
  const frame = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  const reader = new FrameReader();
  const values: unknown[] = [];
  const collect = (value: unknown) => values.push(value);
  for (const byte of frame) reader.push(Buffer.from([byte]), collect);
  reader.push(Buffer.concat([frame, frame]), collect);
  assert.deepEqual(values, Array(3).fill(JSON.parse(body)));
  for (const header of [
    "Content-Length: 16000001",
    "Content-Length: 0",
    "Content-Length: 1\r\nContent-Length: 1",
    "A".repeat(8192),
  ]) {
    assert.throws(() => new FrameReader().push(Buffer.from(`${header}\r\n\r\n`), collect), {
      code: "protocol_error",
    });
  }
});

test("navigation sorts before truncation, deduplicates, counts only readable results and rejects malformed spans", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "结果.ts");
  await writeFile(file, "x\n".repeat(101));
  const uri = pathToFileURL(file).href;
  const items = Array.from({ length: 101 }, (_, index) => ({ uri, range: span(100 - index) }));
  const hidden = { uri: "https://example.invalid/hidden", range: span(0) };
  const result = await translateResult(
    "findReferences",
    [hidden, ...items, items[0]],
    root,
    signal,
  );
  assert.equal(result.locations?.length, 100);
  assert.equal(result.locations?.[0]?.range?.start.line, 1);
  assert.equal(result.locations?.at(-1)?.range?.start.line, 100);
  assert.equal(result.omitted, 1);
  assert.deepEqual(result.reasons, ["scope_filtered", "location_limit"]);
  const filtered = await translateResult("goToDefinition", [hidden], root, signal);
  assert.equal(filtered.status, "partial");
  assert.equal(filtered.omitted, 0);
  assert.equal(filtered.truncated, false);
  assert.doesNotMatch(JSON.stringify(filtered), /hidden/);
  await assert.rejects(translateResult("goToDefinition", { uri, range: span(-1) }, root, signal), {
    code: "malformed_response",
  });
  await assert.rejects(translateResult("findReferences", items[0], root, signal), {
    code: "malformed_response",
  });
});

test("normalization stops at the raw scan limit even for duplicates and filtered entries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-scan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "service.ts");
  await writeFile(file, "x");
  const location = { uri: pathToFileURL(file).href, range: span(0) };
  const items = Array(2048).fill(location);
  const exact = await translateResult("findReferences", items, root, signal);
  assert.equal(exact.status, "ok");
  items[0] = { uri: "https://example.invalid/hidden", range: span(0) };
  Object.defineProperty(items, 2048, { get: () => assert.fail("scanned the tail") });
  const result = await translateResult("findReferences", items, root, signal);
  assert.equal(result.status, "partial");
  assert.equal(result.truncated, true);
  assert.equal(result.locations?.length, 1);
  assert.equal(result.omitted, 0);
  assert.deepEqual(new Set(result.reasons), new Set(["request_limit", "scope_filtered"]));
  const contents = Array(2048).fill("");
  Object.defineProperty(contents, 2048, { get: () => assert.fail("scanned hover tail") });
  const hover = await translateResult("hover", { contents }, root, signal);
  assert.equal(hover.status, "partial");
  assert.equal(hover.truncated, true);
  assert.deepEqual(hover.reasons, ["request_limit"]);
});

test("Python declaration filtering never materializes an oversized tail", async () => {
  const locations = Array(2048).fill({ uri: "file:///not-in-scope", range: span(0) });
  Object.defineProperty(locations, 2048, { get: () => assert.fail("unbounded Python scan") });
  const connection = {
    notify() {},
    async waitForAnalysis() {},
    async request(method: string) {
      return method === "textDocument/implementation" ? locations : [];
    },
  };
  const result = await queryDocument(
    connection as never,
    { implementationProvider: true },
    {
      id: "python",
      basedpyright: true,
      command: "test",
      args: [],
      extensions: { ".py": "python" },
    },
    {
      workspaceRoot: process.cwd(),
      operation: "goToImplementation",
      filePath: "a.py",
      position: { line: 0, character: 0 },
    },
    { root: process.cwd(), uri: "a.py", text: "" } as never,
    1,
    signal,
  );
  assert.equal(result.status, "partial");
  assert.ok(result.reasons?.includes("request_limit"));
});

test("hover preserves signatures but never forwards source URIs from the target host", async () => {
  const text =
    "int Reader.read()\n\nSource: *[workspace_hash](file:///private/source/Reader.java#1)*\n[jar](jdt://contents/private/lib.jar)";
  const result = await translateResult(
    "hover",
    { contents: { kind: "markdown", value: text } },
    "",
    signal,
  );
  assert.equal(result.hover?.text, "int Reader.read()");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reasons, ["scope_filtered"]);
  assert.equal(result.truncated, false);

  const inlineSource = await translateResult(
    "hover",
    { contents: "int read() Source: *[workspace_hash](file:///private/Reader.java#1)*" },
    "",
    signal,
  );
  assert.equal(inlineSource.hover?.text, "int read()");
  assert.deepEqual(inlineSource.reasons, ["scope_filtered"]);

  // Ordinary Windows, POSIX, and UNC paths inside hover docs are redacted uniformly with scope_filtered
  const withPaths = await translateResult(
    "hover",
    {
      contents: {
        kind: "markdown",
        value:
          "function load(): void\n\nSee C:\\Users\\alice\\secret.ts, /home/alice/config.json and \\\\fileserver\\share\\doc.md",
      },
    },
    "",
    signal,
  );
  assert.equal(withPaths.status, "partial");
  assert.deepEqual(withPaths.reasons, ["scope_filtered"]);
  assert.doesNotMatch(withPaths.hover!.text, /alice|fileserver|secret|config\.json/iu);
  assert.match(withPaths.hover!.text, /\[path redacted\]/);

  const localized = await translateResult(
    "hover",
    { contents: "找不到/用户/项目/文件.ts，请检查输入/输出" },
    "",
    signal,
  );
  assert.equal(localized.status, "partial");
  assert.deepEqual(localized.reasons, ["scope_filtered"]);
  assert.equal(localized.hover!.text, "找不到[path redacted]，请检查输入/输出");

  // XML/JSX closing tags (e.g. C# doc comments) must not be mistaken for POSIX paths
  const xmlDoc = await translateResult(
    "hover",
    { contents: { kind: "markdown", value: "<summary>Reads value from @lcode/shared</summary>" } },
    "",
    signal,
  );
  assert.equal(xmlDoc.status, "ok");
  assert.equal(xmlDoc.hover!.text, "<summary>Reads value from @lcode/shared</summary>");
});

test("hover redacts inline source URIs without dropping deprecation advice or code", async () => {
  for (const uri of [
    "file:///private/src.ts",
    "jdt://contents/private/Reader.class",
    "jar:file:/private/lib.jar!/Reader.class",
    "vscode-remote://ssh-remote+example/private/src.ts",
    "jdt:/private/Reader.class",
    "jar:/private/lib.jar",
    "vscode-remote:/private/src.ts",
  ]) {
    const contents = `@deprecated ${uri} use newFn instead`;
    const result = await translateResult("hover", { contents }, "", signal);
    assert.equal(result.hover?.text, "@deprecated [path redacted] use newFn instead", uri);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.reasons, ["scope_filtered"]);
    assert.equal(result.truncated, false);
  }
  const code = { language: "typescript", value: 'const uri: "file:///private/code.ts"' };
  const mixed = await translateResult("hover", { contents: [code, "More docs"] }, "", signal);
  assert.equal(mixed.hover?.text, 'const uri: "[path redacted]"\n\nMore docs');
  assert.deepEqual(mixed.reasons, ["scope_filtered"]);
});

test("hover distinguishes URI-only content from genuinely empty code fences", async () => {
  for (const value of [
    "file:///private/src.ts",
    "<jdt://contents/private/Reader.class>",
    "```ts\nfile:///private/src.ts\n```",
    "Source: *[workspace_hash](file:///private/Reader.java#1)*",
    "file:///private/a.ts, file:///private/b.ts",
    "```ts\n\n```\n---\nfile:///private/src.ts",
  ]) {
    const contents = { kind: "markdown", value };
    const result = await translateResult("hover", { contents }, "", signal);
    assert.equal(result.hover, null, value);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.reasons, ["scope_filtered"]);
    assert.equal(result.truncated, false);
  }
  for (const value of ["```typescript\r\n  \r\n```", "~~~ts\n~~~"]) {
    const contents = { kind: "markdown", value };
    const result = await translateResult("hover", { contents }, "", signal);
    assert.equal(result.status, "empty");
    assert.equal(result.hover, null);
    assert.equal(result.reasons, undefined);
  }
});

test("diagnostics and hover filter complete paths and preserve surrounding prose", async () => {
  const message =
    "找不到/库/例/样本.ts:3:12，读取/用户/乙/应用/文件.ts:10:2失败。Open /tmp/project name/file with spaces.ts in editor。检查输入/输出、@scope/pkg 和 ./relative.ts";
  const expected =
    "找不到[path redacted]，读取[path redacted]失败。Open [path redacted] in editor。检查输入/输出、@scope/pkg 和 ./relative.ts";
  const connection = {
    async request(method: string, _params: unknown, current: AbortSignal): Promise<unknown> {
      assert.equal(method, "textDocument/diagnostic");
      assert.equal(current, signal);
      return { kind: "full", items: [{ range: span(0), message }] };
    },
  } as LanguageConnection;
  const report = await queryDiagnostics(
    connection,
    { diagnosticProvider: true },
    "file:///test.ts",
    1,
    signal,
  );
  const hover = await translateResult("hover", { contents: message }, "", signal);
  assert.equal(report.diagnostics?.[0]?.message, expected);
  assert.equal(hover.hover?.text, expected);
  for (const result of [report, hover]) {
    assert.equal(result.status, "partial");
    assert.deepEqual(result.reasons, ["scope_filtered"]);
    assert.equal(result.truncated, false);
  }
});

test("hover bounds Unicode and JSON expansion, empty and malformed responses remain distinct", async () => {
  for (const text of ["始" + "🌏".repeat(16000), "\u0001".repeat(30000)]) {
    const result = await translateResult(
      "hover",
      { contents: { kind: "markdown", value: text } },
      "",
      signal,
    );
    assert.equal(result.status, "partial");
    assert.equal(result.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
    assert.doesNotMatch(result.hover!.text, /[\uD800-\uDBFF]$/u);
  }
  assert.equal((await translateResult("hover", { contents: [] }, "", signal)).status, "empty");
  const redactedOnly = await translateResult(
    "hover",
    { contents: { kind: "markdown", value: "[src](file:///private/Reader.java#1)" } },
    "",
    signal,
  );
  assert.equal(redactedOnly.status, "partial");
  assert.equal(redactedOnly.hover, null);
  assert.deepEqual(redactedOnly.reasons, ["scope_filtered"]);
  await assert.rejects(translateResult("hover", { contents: 42 }, "", signal), {
    code: "malformed_response",
  });
});

test("workspaceIncompleteOps degrades cross-file queries to partial while preserving single-file operations", async () => {
  const connection = {
    notify() {},
    async request(method: string) {
      if (method === "textDocument/hover") return { contents: "int fetch()" };
      if (method === "textDocument/references") return [];
      return null;
    },
  };
  const incompleteServer = {
    id: "jdtls",
    command: "test",
    args: [],
    extensions: { ".java": "java" },
    workspaceIncompleteOps: "cross_file" as const,
  };
  const refs = await queryDocument(
    connection as never,
    { referencesProvider: true, hoverProvider: true },
    incompleteServer,
    {
      workspaceRoot: process.cwd(),
      operation: "findReferences",
      filePath: "Main.java",
      position: { line: 0, character: 0 },
    },
    { root: process.cwd(), uri: "file:///Main.java", text: "class Main {}" } as never,
    1,
    signal,
  );
  assert.equal(refs.status, "partial");
  assert.deepEqual(refs.reasons, ["workspace_incomplete"]);

  const hover = await queryDocument(
    connection as never,
    { referencesProvider: true, hoverProvider: true },
    incompleteServer,
    {
      workspaceRoot: process.cwd(),
      operation: "hover",
      filePath: "Main.java",
      position: { line: 0, character: 0 },
    },
    { root: process.cwd(), uri: "file:///Main.java", text: "class Main {}" } as never,
    2,
    signal,
  );
  assert.equal(hover.status, "ok");
  assert.equal(hover.reasons, undefined);
});

test("a type definition server fault does not establish unsupported capability", async () => {
  const { LspError } = await import("./documents.js");
  await assert.rejects(
    queryDocument(
      {
        notify() {},
        async request() {
          throw new LspError("server_error", "fault");
        },
      } as never,
      { typeDefinitionProvider: true },
      { id: "example", command: "test", args: [], extensions: { ".java": "java" } },
      {
        workspaceRoot: process.cwd(),
        filePath: "Main.java",
        operation: "goToTypeDefinition",
        position: { line: 0, character: 0 },
      },
      { root: process.cwd(), uri: "file:///Main.java", text: "class Main {}" } as never,
      1,
      signal,
    ),
    { code: "server_error" },
  );
});
