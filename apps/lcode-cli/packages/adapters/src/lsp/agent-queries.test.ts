import { pathToFileURL } from "node:url";
import { queryEditPreview, textPreview } from "./edit-preview.js";
import { probeVolumeCaseSensitive } from "./uri-key.js";
import { queryAgentLookup } from "./agent-lookup.js";
import type { LanguageConnection } from "./connection.js";
import assert from "node:assert/strict";
import test from "node:test";
import { LspInputSchema } from "@lcode/contracts";
import { lspOperations } from "@lcode/shared";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("member results separate upstream incompleteness from local clipping", async () => {
  const run = (count: number, isIncomplete: boolean) =>
    queryAgentLookup(
      {
        request: async () => ({
          isIncomplete,
          items: Array.from({ length: count }, (_, i) => ({ kind: 2, label: "f" + i })),
        }),
      } as unknown as LanguageConnection,
      { completionProvider: {} },
      {
        operation: "listMembers",
        workspaceRoot: process.cwd(),
        filePath: "a.ts",
        position: { line: 0, character: 0 },
      },
      "file:///a.ts",
      new AbortController().signal,
    );
  const server = await run(1, true);
  assert.equal(server.status, "partial");
  assert.equal(server.truncated, false);
  assert.equal(server.reasons, undefined);
  const local = await run(23, false);
  assert.equal(local.omitted, 3);
  assert.deepEqual(local.reasons, ["output_limit"]);
  assert.equal(local.truncated, true);
});
test("quick fix preview rejects commands, external edits, stale versions and overlapping ranges", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lsp-action-"));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const filePath = join(workspaceRoot, "a.ts");
  const uri = pathToFileURL(filePath).href;
  const position = { line: 0, character: 0 };
  const text = "bad();\r\n";
  await writeFile(filePath, text);
  const signal = new AbortController().signal;
  const request = {
    workspaceRoot,
    filePath,
    position,
    query: "1",
    operation: "codeActions" as const,
  };
  const change = { range: { start: position, end: { line: 0, character: 3 } }, newText: "fixed" };
  const edit = { changes: { [uri]: [change] } };
  const suggestions = await queryEditPreview(
    {
      request: async (method: string) =>
        method === "textDocument/diagnostic"
          ? { kind: "full", items: [{ range: change.range, message: "Unknown name" }] }
          : [
              { title: "Create method bad", edit },
              { title: "Change spelling to good", command: "fix" },
              { title: "Add pyright: ignore", edit },
            ],
    } as unknown as LanguageConnection,
    { diagnosticProvider: true, codeActionProvider: true },
    { ...request, query: undefined },
    uri,
    1,
    text,
    signal,
  );
  assert.match(
    suggestions.preview?.text ?? "",
    /1\. .*creation.*\n2\. .*correction.*command.*\n3\. .*suppression/,
  );
  const connection = {
    request: async (method: string) =>
      method === "textDocument/diagnostic"
        ? { kind: "full", items: [{ range: change.range, message: "Unknown name" }] }
        : [{ title: "Correct name", edit }],
  } as unknown as LanguageConnection;
  const result = await queryEditPreview(
    connection,
    { diagnosticProvider: true, codeActionProvider: true },
    request,
    uri,
    1,
    text,
    signal,
  );
  assert.match(result.preview!.patch!, /\+fixed\(\);/);
  if (process.platform === "win32") {
    const alternate = uri.replace(/^file:\/\/\/[a-z]:/i, (drive) =>
      drive === drive.toLowerCase()
        ? drive.slice(0, -2) + drive.slice(-2).toUpperCase()
        : drive.toLowerCase(),
    );
    assert.notEqual(uri, alternate);
    const changeFor = (target: string, version = 1) => ({
      textDocument: { uri: target, version },
      edits: [change],
    });
    const preview = (...documentChanges: ReturnType<typeof changeFor>[]) =>
      textPreview({ documentChanges }, request, signal, "fix", uri, 1);
    const caseSensitive = await probeVolumeCaseSensitive(filePath);
    assert.match((await preview(changeFor(alternate))).patch!, /\+fixed\(\);/);
    await assert.rejects(preview(changeFor(alternate, 2)));
    const upperAlias = alternate.replace("a.ts", "A.ts");
    if (caseSensitive) {
      await assert.rejects(preview(changeFor(upperAlias)));
    } else {
      assert.match((await preview(changeFor(upperAlias))).patch!, /\+fixed\(\);/);
      await assert.rejects(preview(changeFor(upperAlias, 2)));
      await assert.rejects(preview(changeFor(upperAlias), changeFor(uri)));
    }
    await assert.rejects(preview(changeFor(pathToFileURL(join(workspaceRoot, "other.ts")).href)));
    await assert.rejects(preview(changeFor(alternate), changeFor(uri)));
  }
  await assert.rejects(
    textPreview({ changes: { [uri]: [change, change] } }, request, signal, "fix"),
  );
  await assert.rejects(
    textPreview(
      { documentChanges: [{ textDocument: { uri, version: 2 }, edits: [change] }] },
      request,
      signal,
      "fix",
      uri,
      1,
    ),
  );
  await assert.rejects(
    textPreview(
      { changes: { [pathToFileURL(join(workspaceRoot, "..", "outside.ts")).href]: [change] } },
      request,
      signal,
      "fix",
    ),
  );
});
test("member prefixes match clangd filter text and skip plain text and snippets", async () => {
  const connection = {
    request: async () => [
      { kind: 2, label: " lookup(int x)", filterText: "lookup" },
      { kind: 5, label: " local", filterText: ".local" },
      { kind: 1, label: "log" },
      { kind: 2, label: "loop", insertTextFormat: 2 },
      { kind: 2, label: "other" },
    ],
  } as unknown as LanguageConnection;
  const result = await queryAgentLookup(
    connection,
    { completionProvider: {} },
    {
      operation: "listMembers",
      query: "lo",
      workspaceRoot: process.cwd(),
      filePath: "main.cpp",
      position: { line: 0, character: 2 },
    },
    "file:///main.cpp",
    new AbortController().signal,
  );
  assert.equal(result.hover?.text, "method lookup(int x)\nfield local");
});

test("agent lookups validate exact coordinates and independent edit requests", () => {
  assert.equal(lspOperations.length, 19);
  const input = { file_path: "a.ts", operation: "previewRename", line: 1, character: 1 };
  assert.throws(() => LspInputSchema.parse(input));
  LspInputSchema.parse({ ...input, new_name: "load" });
  assert.throws(() => LspInputSchema.parse({ ...input, new_name: "foo\nbar" }));
  assert.throws(() =>
    LspInputSchema.parse({
      ...input,
      operation: "signatureHelp",
      character: undefined,
      symbol_name: "foo",
    }),
  );
  LspInputSchema.parse({ operation: "workspaceDiagnostics", file_path: "a.ts", files: ["b.ts"] });
});
test("real TS: overload, members, rename excludes unrelated symbol, quick fix", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-agent-"));
  const manager = createLspManager(await bundledServers(process.env));
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  await writeFile(join(workspaceRoot, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
  await writeFile(
    join(workspaceRoot, "a.ts"),
    "export function read(value: string){return value;}\n",
  );
  await writeFile(
    join(workspaceRoot, "b.ts"),
    "import {read} from './a';\nread('a');\nconst obj={read:1};\nobj.read;\n",
  );
  await writeFile(join(workspaceRoot, "c.ts"), "export {};\nread('b');\n");
  const query = (
    operation: (typeof lspOperations)[number],
    filePath: string,
    line: number,
    character: number,
    query?: string,
  ) => manager.query({ operation, workspaceRoot, filePath, position: { line, character }, query });
  assert.match((await query("signatureHelp", "b.ts", 1, 5)).hover?.text ?? "", /value: string/);
  assert.match((await query("listMembers", "b.ts", 3, 4, "re")).hover?.text ?? "", /read/);
  const result = await query("previewRename", "a.ts", 0, 16, "load");
  assert.match(result.preview?.patch ?? "", /load\('a'\)/);
  assert.doesNotMatch(result.preview?.patch ?? "", /obj.load/);
  const actions = await query("codeActions", "c.ts", 1, 1);
  assert.match(actions.preview?.text ?? "", /import/i);
  t.diagnostic(actions.preview!.text);
  if (actions.preview!.text.split("\n")[0]!.includes("[command]")) {
    await assert.rejects(query("codeActions", "c.ts", 1, 1, "1"), {
      code: "unsupported_operation",
    });
    return;
  }
  const selected = await query("codeActions", "c.ts", 1, 1, "1");
  assert.match(selected.preview?.patch ?? "", /import/);
});

test("Audit-6.6.32 #06: codeActions receives diagnostic #51 at cursor and propagates partial coverage when cursor exceeds limit", async () => {
  const signal = new AbortController().signal;
  const uri = pathToFileURL(join(process.cwd(), "case51.ts")).href;
  const items = Array.from({ length: 55 }, (_, i) => ({
    range: { start: { line: i, character: 0 }, end: { line: i, character: 5 } },
    severity: 1,
    code: i === 50 ? 2304 : 2322,
    message: i === 50 ? "Cannot find name 'readValue'." : `Error ${i}`,
  }));
  let receivedDiagnostics: unknown[] = [];
  const connection = {
    request: async (method: string, params: { context?: { diagnostics?: unknown[] } }) => {
      if (method === "textDocument/diagnostic") return { kind: "full", items };
      receivedDiagnostics = params.context?.diagnostics ?? [];
      return receivedDiagnostics.length ? [{ title: "Add import from './helper'" }] : [];
    },
  } as unknown as LanguageConnection;

  const res = await queryEditPreview(
    connection,
    { diagnosticProvider: true, codeActionProvider: true },
    {
      operation: "codeActions",
      workspaceRoot: process.cwd(),
      filePath: "case51.ts",
      position: { line: 50, character: 2 },
    },
    uri,
    1,
    "readValue();\n",
    signal,
  );
  assert.equal(receivedDiagnostics.length, 1);
  assert.equal(res.status, "ok");
  assert.match(res.preview?.text ?? "", /Add import/);

  // 若光标自身重叠诊断超过 50 条上限，建议列表须明确标记 partial + location_limit。
  const crowded = Array.from({ length: 52 }, (_, i) => ({
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
    severity: 1,
    message: `Crowded ${i}`,
  }));
  const crowdedConn = {
    request: async (method: string) =>
      method === "textDocument/diagnostic"
        ? { kind: "full", items: crowded }
        : [{ title: "Fix crowded" }],
  } as unknown as LanguageConnection;
  const crowdedRes = await queryEditPreview(
    crowdedConn,
    { diagnosticProvider: true, codeActionProvider: true },
    {
      operation: "codeActions",
      workspaceRoot: process.cwd(),
      filePath: "case51.ts",
      position: { line: 0, character: 2 },
    },
    uri,
    1,
    "x;\n",
    signal,
  );
  assert.equal(crowdedRes.status, "partial");
  assert.ok(crowdedRes.reasons?.includes("location_limit"));
});
