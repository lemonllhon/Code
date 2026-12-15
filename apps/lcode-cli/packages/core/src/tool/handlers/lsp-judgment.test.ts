import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import type { LspPort } from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { formatLspResult } from "./lsp-format.js";
import { lspToolEntry } from "./lsp.js";
import { formatReadModelContent } from "./read-model-content.js";
import { failureGuidance } from "./lsp-guidance.js";

test("framework evidence stays scoped to a complete authorized package manifest", () => {
  const read = (data: unknown, overrides = {}) =>
    String(
      formatReadModelContent({
        type: "text",
        filePath: "apps/admin/package.json",
        startLine: 1,
        numLines: 1,
        totalLines: 1,
        content: JSON.stringify(data),
        ...overrides,
      }),
    ).split("\n")[0]!;
  const vue = { dependencies: { vue: "3" }, overrides: { react: "18" } };
  assert.match(read(vue), /signals: Vue\./);
  const plugins = read({ dependencies: { pinia: "3", "vue-router": "4", nuxt: "3" } });
  assert.match(plugins, /storeToRefs/);
  assert.match(plugins, /addRoute/);
  assert.match(plugins, /\.nuxt/);
  assert.doesNotMatch(read(vue), /storeToRefs|addRoute/);
  assert.match(
    read({ devDependencies: { "@vitejs/plugin-vue": "1", next: "14", nuxt: "3", react: "18" } }),
    /Vue, Nuxt, React, Next/,
  );
  assert.match(read({ workspaces: ["apps/*"] }), /nearest package/);
  assert.doesNotMatch(read(vue, { totalLines: 2 }), /signals:/);
  assert.doesNotMatch(read(vue, { truncated: true }), /signals:/);
  assert.doesNotMatch(read(vue, { filePath: "package-lock.json" }), /signals:/);
  assert.doesNotMatch(read({ overrides: { react: "18" } }), /signals:/);
  assert.doesNotMatch(read(vue, { content: "{" }), /signals:/);
  assert.match(failureGuidance("goToDeclaration", "unsupported_operation"), /goToDefinition/);
  assert.match(failureGuidance("hover", "unavailable"), /trusted root/);
  const result = formatLspResult({
    ...base,
    operation: "impact",
    locations: [{ file_path: "src/App.vue", range }],
  });
  assert.match(JSON.parse(result).guidance, /v-model/);
  const batch = formatLspResult({
    ...base,
    operation: "hover",
    hover: { text: "component" },
    additionalResults: [
      {
        ...base,
        operation: "documentSymbol",
        locations: [{ name: "model.title", file_path: "Card.vue", range }],
      },
    ],
  });
  assert.match(JSON.parse(batch).guidance, /update:/);
  const reactive = formatLspResult({
    ...base,
    operation: "documentSymbol",
    locations: ["vue.computed", "pinia.storeToRefs", "router.onBeforeRouteLeave"].map((name) => ({
      name,
      kind: "function",
      file_path: "Panel.vue",
      range,
    })),
  });
  assert.match(JSON.parse(reactive).guidance, /unwrapping/);
  assert.match(JSON.parse(reactive).guidance, /storeToRefs/);
  assert.match(JSON.parse(reactive).guidance, /redirects/);
  const generated = formatLspResult({
    ...base,
    operation: "goToDefinition",
    locations: [
      { file_path: ".nuxt/types/imports.d.ts", range },
      { file_path: "app/composables/useTag.ts", range },
    ],
  });
  assert.match(JSON.parse(generated).guidance, /generated/);
});

const point = { line: 1, character: 1 };
const range = { start: point, end: point };
const base = { status: "ok", truncated: false, omitted: 0 };

test("grade each delivered item and reserve A for verified comparisons", () => {
  const value = JSON.parse(
    formatLspResult({
      ...base,
      operation: "hover",
      hover: { text: "abc" },
      additionalResults: [
        {
          ...base,
          operation: "workspaceSymbol",
          locations: [{ file_path: "main.go", kind: "link.go", range }],
          status: "partial",
          reasons: ["workspace_incomplete"],
        },
        { operation: "hover", error: "busy" },
        { ...base, operation: "goToDefinition", locations: [{ file_path: "main.vue", range }] },
      ],
    }),
  );
  assert.deepEqual(
    value.evidence.map((e: { level: string }) => e.level),
    ["B", "D", "U", "C"],
  );
  const scan = JSON.parse(
    formatLspResult({
      ...base,
      operation: "workspaceDiagnostics",
      status: "empty",
      workspace: {
        scope: "files",
        files: ["a.ts"],
        items: [],
        comparison: { added: 0, resolved: 1, existing: 0 },
      },
    }),
  );
  assert.equal(scan.evidence[0].level, "A");
});
const issue = { severity: 1 as const, message: "Cannot find module 'pkg'", range };
test("repeat failures and conflicting lookups remain local to the remote session", async () => {
  const { observeLookup } = await import("./lsp-evidence.js");
  const ask = (remoteSessionId = "one") =>
    observeLookup(
      {
        sessionId: "test",
        workspaceRoot: "project",
        remoteSessionId,
      } as unknown as ToolExecutionContext,
      "a.ts",
      { operation: "goToDefinition" },
    );
  assert.equal(ask()("timeout"), undefined);
  assert.equal(ask("two")("timeout"), undefined);
  assert.match(ask()("timeout") ?? "", /Repeated/);
  const old = ask();
  const hit = {
    status: "ok",
    operation: "goToDefinition",
    locations: [{ file_path: "a.ts", range }],
    omitted: 0,
    truncated: false,
  } as const;
  assert.equal(ask()({ ...hit, locations: [...hit.locations] }), undefined);
  old("timeout");
  assert.match(ask()({ ...hit, status: "empty", locations: [] }) ?? "", /differ/);
});

test("framework evidence follows the current source across mixed workspaces", () => {
  const read = (filePath: string, content: string, truncated = false) => {
    const totalLines = content.split("\n").length;
    return String(
      formatReadModelContent({
        type: "text",
        filePath,
        content,
        startLine: 1,
        numLines: totalLines,
        totalLines,
        truncated,
      }),
    ).split("\n")[0]!;
  };
  assert.match(
    read("package.json", '{"workspaces":["apps/*"],"dependencies":{"react":"19"}}'),
    /workspace root/i,
  );
  const vue = 'import { defineComponent } from "vue";\nexport default defineComponent({})';
  for (const file of ["admin/src/Card.tsx", "admin/src/main.ts"]) {
    assert.match(read(file, vue), /signals: Vue\./);
    assert.match(
      read("site/index.jsx", 'import { useContext } from "react";'),
      /signals: React\..*Context/,
    );
    assert.match(read(file, vue), /signals: Vue\./);
  }
  assert.match(read("admin/App.vue", "<template />"), /Vue SFC/);
  assert.match(read("site/entry.cjs", "const React = require('react');"), /signals: React/);
  assert.match(read("admin/a.tsx", "import{ref}from'vue';"), /signals: Vue/);
  assert.match(
    read("a.ts", "import type { FC } from 'react'; import {ref} from 'vue'"),
    /signals: Vue\./,
  );
  assert.match(
    read(
      "vite.config.ts",
      'import v from "@vitejs/plugin-vue-jsx";\nimport r from "@vitejs/plugin-react"',
    ),
    /Vue, React/,
  );
  assert.match(read("shared/View.tsx", "export const el = <div />"), /unknown/i);
  assert.doesNotMatch(read("Card.tsx", vue, true), /signals:/);
  for (const text of [
    '/*\nimport React from "react"\n*/',
    'import type { FC } from "react"',
    'const fake = "react"',
  ])
    assert.doesNotMatch(read("shared/a.ts", text), /signals: React/);
});

test("native empty reports are checked against authorized files before recording a delta", async () => {
  let files = ["a.ts", "b.ts"];
  let items = [{ ...issue, file_path: "b.ts" }];
  let denied = false;
  const calls: string[] = [];
  const port: LspPort = {
    async query(req, options) {
      options?.onMeta?.({ serverId: "test", reused: true });
      if (req.operation === "workspaceDiagnostics")
        return {
          ...base,
          operation: req.operation,
          status: items.length ? "ok" : "empty",
          workspace: { scope: "workspace", files, items },
        };
      calls.push(req.filePath);
      const diagnostics = req.filePath.endsWith("b.ts") ? [issue] : [];
      return {
        ...base,
        operation: "diagnostics",
        version: 1,
        diagnostics,
        status: diagnostics.length ? "ok" : "empty",
      };
    },
  };
  const context = {
    workspaceRoot: resolve("."),
    workingDirectory: resolve("."),
    sessionId: "native-probe",
    lspPort: port,
    allowLspRead: async (path: string) => !denied || !path.endsWith("a.ts"),
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;
  const run = async () =>
    JSON.parse(
      formatLspResult(
        await lspToolEntry.handler(
          { operation: "workspaceDiagnostics", file_path: "a.ts" },
          context,
        ),
      ),
    );
  assert.equal((await run()).status, "ok");
  items = [];
  const conflict = await run();
  assert.equal(conflict.status, "partial");
  assert.equal(conflict.workspace.items[0].file_path, "b.ts");
  assert.equal(conflict.workspace.comparison, undefined);
  assert.match(conflict.guidance, /explicit files/);
  files = ["b.ts"];
  const missing = await run();
  assert.equal(missing.status, "partial");
  assert.ok(missing.workspace.files.includes("a.ts"));
  denied = true;
  calls.length = 0;
  const filtered = await run();
  assert.ok(!filtered.workspace.files.includes("a.ts"));
  assert.equal(calls.length, 0);
});

test("empty declarations and mixed actions guide separate verification", () => {
  const guidance = (data: object) => JSON.parse(formatLspResult({ ...base, ...data })).guidance;
  assert.match(
    guidance({ operation: "goToDeclaration", status: "empty", locations: [] }),
    /goToDefinition/,
  );
  const advice = guidance({
    operation: "codeActions",
    preview: { files: [], text: "1. Change spelling\n2. Create method\n3. pyright: ignore" },
  });
  assert.match(advice, /spelling/);
  assert.match(advice, /suppress/i);
});

test("native probes reject changed snapshots, mismatched services and revoked paths", async () => {
  let service = "ts";
  let hash = "b";
  let checks = 0;
  const port: LspPort = {
    async query(req, options) {
      if (req.operation === "workspaceDiagnostics") {
        options?.onMeta?.({ serverId: "ts", reused: true });
        return {
          ...base,
          operation: req.operation,
          status: "empty",
          sourceHash: "a".repeat(64),
          workspace: { scope: "workspace", files: ["a.ts"], items: [] },
        };
      }
      options?.onMeta?.({ serverId: service, reused: true });
      return {
        ...base,
        operation: "diagnostics",
        version: 1,
        diagnostics: [],
        status: "empty",
        sourceHash: hash.repeat(64),
      };
    },
  };
  const context = {
    workspaceRoot: resolve("."),
    workingDirectory: resolve("."),
    sessionId: "probe-revoke",
    lspPort: port,
    allowLspRead: async () => true,
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;
  const run = async () =>
    JSON.parse(
      formatLspResult(
        await lspToolEntry.handler(
          { operation: "workspaceDiagnostics", file_path: "a.ts" },
          context,
        ),
      ),
    );
  await assert.rejects(run(), /source_changed/);
  hash = "a";
  service = "another";
  assert.equal((await run()).status, "partial");
  service = "ts";
  assert.equal((await run()).workspace.comparison, undefined);
  assert.deepEqual((await run()).workspace.comparison, { added: 0, existing: 0, resolved: 0 });
  context.allowLspRead = async () => ++checks < 3;
  const revoked = await run();
  assert.deepEqual(revoked.workspace.files, []);
  assert.equal(revoked.workspace.comparison, undefined);
});

test("language-specific diagnostics and unsupported lookups point to evidence", () => {
  const styles = JSON.parse(
    formatLspResult({
      ...base,
      operation: "findReferences",
      status: "partial",
      locations: [{ file_path: "shared.scss", range }],
      reasons: ["workspace_incomplete"],
    }),
  );
  assert.match(styles.guidance, /class prefixes and runtime values/);
  const backend = JSON.parse(
    formatLspResult({
      ...base,
      operation: "diagnostics",
      version: 1,
      diagnostics: ["E0599", "BrokenImport"].map((code) => ({ ...issue, code })),
    }),
  );
  assert.match(backend.guidance, /trait/);
  assert.match(backend.guidance, /vendor/);
  assert.match(
    JSON.parse(
      formatLspResult({
        ...base,
        operation: "goToDeclaration",
        status: "partial",
        locations: [],
        reasons: ["workspace_incomplete"],
      }),
    ).guidance,
    /goToDefinition/,
  );
  const report = JSON.parse(
    formatLspResult({
      ...base,
      operation: "diagnostics",
      version: 1,
      diagnostics: ["CS0246", "E0432", "reportMissingImports", "2307"].map((code) => ({
        ...issue,
        code,
      })),
    }),
  );
  for (const term of ["NuGet", "Cargo", "interpreter", "tsconfig"])
    assert.ok(report.guidance.includes(term), term);
  assert.match(failureGuidance("signatureHelp", "unsupported_operation"), /hover/);
  assert.match(failureGuidance("listMembers", "unsupported_operation"), /goToTypeDefinition/);
  assert.match(failureGuidance("incomingCalls", "unsupported_operation"), /findReferences/);
});

test("impact keeps references when implementation lookup is unavailable", () => {
  const { guidance } = JSON.parse(
    formatLspResult({
      ...base,
      operation: "impact",
      status: "partial",
      reasons: ["unsupported"],
      locations: [{ file_path: "worker.ts", range, relation: "reference" }],
    }),
  );
  assert.match(guidance, /references.*implementation/i);
  assert.doesNotMatch(guidance, /failed or unsupported/);
});

test("a clipped workspace with no visible rows is not a clean scan or a pageable zero", () => {
  const result = JSON.parse(
    formatLspResult({
      ...base,
      operation: "workspaceDiagnostics",
      workspace: {
        scope: "workspace",
        files: Array.from({ length: 40 }, (_, i) => i + "a".repeat(900)),
        items: [{ ...issue, file_path: "0" + "a".repeat(900) }],
      },
    }),
  );
  assert.equal(result.workspace.items.length, 0);
  assert.equal(result.omitted, 1);
  assert.match(result.guidance, /no visible diagnostics/i);
  assert.doesNotMatch(result.guidance, /No diagnostics returned|Pass offset/);
});

test("coverage and error recovery survive verbose Vue batches and late clipping", () => {
  const symbols = ["vue.computed", "pinia.storeToRefs", "router.push", "dynamic.component"];
  const text = formatLspResult({
    ...base,
    operation: "documentSymbol",
    locations: symbols.map((name) => ({ name, kind: "function", file_path: "Page.vue", range })),
    additionalResults: [
      { ...base, operation: "impact", locations: [{ file_path: "index.tsx", range }] },
      { operation: "incomingCalls", error: "unsupported_operation" },
      { operation: "hover", error: "timeout" },
      {
        ...base,
        operation: "findReferences",
        status: "partial",
        reasons: ["workspace_incomplete"],
        locations: Array(85).fill({ file_path: "shared.css", range }),
      },
    ],
  });
  const { guidance } = JSON.parse(text);
  assert.match(guidance, /#3 incomingCalls.*findReferences/);
  assert.match(guidance, /#4 hover.*timeout/);
  assert.match(guidance, /class prefixes and runtime values/);
  assert.match(guidance, /offset/);
  assert.ok(text.length <= 16000 && Buffer.byteLength(text) <= 20480);
});

test("model sees limits for each outcome including truncation introduced during delivery", () => {
  const text = formatLspResult({
    ...base,
    operation: "findReferences",
    locations: [{ file_path: "a.ts", range }],
    additionalResults: [
      { operation: "incomingCalls", error: "unsupported_operation" },
      { ...base, operation: "diagnostics", version: 1, diagnostics: [issue] },
      {
        ...base,
        operation: "impact",
        locations: Array(90).fill({ file_path: "字".repeat(150), range }),
      },
    ],
  });
  const { guidance, additionalResults } = JSON.parse(text);
  assert.match(guidance, /declaration/);
  assert.match(guidance, /incomingCalls/);
  assert.match(guidance, /dependencies/);
  assert.match(guidance, /offset/);
  assert.ok(additionalResults[2].truncated);
  assert.ok(text.length <= 16000 && Buffer.byteLength(text) <= 20480);
});

test("empty references, filtered results and unsupported implementations require a different check", async () => {
  const report = JSON.parse(
    formatLspResult({
      ...base,
      operation: "findReferences",
      status: "empty",
      locations: [],
      additionalResults: [
        {
          ...base,
          operation: "impact",
          status: "partial",
          locations: [],
          reasons: ["scope_filtered"],
        },
      ],
    }),
  );
  assert.match(report.guidance, /no hits/);
  assert.match(report.guidance, /filtered/);
  assert.match(report.guidance, /dynamic registrations/);
  let attempts = 0;
  const context = {
    workingDirectory: resolve("."),
    workspaceRoot: resolve("."),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query() {
        attempts++;
        if (attempts === 1) throw Object.assign(new Error(), { code: "unsupported_operation" });
        return {
          ...base,
          operation: "goToImplementation",
          locations: [{ file_path: "impl.py", range }],
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const query = () =>
    lspToolEntry.handler(
      { operation: "goToImplementation", file_path: "a.py", line: 1, character: 1 },
      context,
    );
  await assert.rejects(async () => query(), /findReferences.*Grep/);
  assert.match(formatLspResult(await query()), /impl.py/);
});

test("only the latest complete same-service scan within a session can establish a delta", async () => {
  let serverId = "ts";
  let rows = [issue];
  let hold: Promise<void> | undefined;
  const entered = Promise.withResolvers<void>();
  const port: LspPort = {
    async query(_, options) {
      options?.onMeta?.({ serverId, reused: true });
      const snapshot = rows;
      if (hold) {
        entered.resolve();
        await hold;
      }
      return {
        operation: "diagnostics",
        status: snapshot.length ? "ok" : "empty",
        version: 1,
        diagnostics: snapshot,
        truncated: false,
        omitted: 0,
      };
    },
  };
  const context = {
    workspaceRoot: resolve("."),
    workingDirectory: resolve("."),
    sessionId: "scan",
    remoteSessionId: "r",
    lspPort: port,
    allowLspRead: async () => true,
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;
  const run = async (extra = {}) => {
    const result = await lspToolEntry.handler(
      { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts"], ...extra },
      context,
    );
    return JSON.parse(formatLspResult(result)).workspace.comparison;
  };
  assert.equal(await run(), undefined);
  rows = [];
  assert.deepEqual(await run(), { added: 0, existing: 0, resolved: 1 });
  assert.equal(
    await run({ baseline: { files: ["a.ts"], items: [{ ...issue, file_path: "a.ts" }] } }),
    undefined,
  );
  serverId = "other";
  assert.equal(await run(), undefined);
  context.lspMemberId = "other";
  assert.equal(await run(), undefined);
  assert.equal(await run({ files: ["b.ts"] }), undefined);
  assert.deepEqual(await run(), { added: 0, existing: 0, resolved: 0 });
  rows = [issue];
  assert.deepEqual(await run({ files: ["b.ts"] }), { added: 1, existing: 0, resolved: 0 });
  rows = [];
  context.remoteSessionId = "other";
  assert.equal(await run(), undefined);
  assert.equal(await run({ offset: 1 }), undefined);
  assert.equal(await run(), undefined);
  rows = Array(20).fill({ ...issue, message: "中".repeat(900) });
  assert.equal(await run(), undefined);
  rows = [];
  assert.equal(await run(), undefined);
  const release = Promise.withResolvers<void>();
  hold = release.promise;
  rows = [issue];
  const late = run();
  await entered.promise;
  hold = undefined;
  rows = [];
  assert.equal(await run(), undefined);
  release.resolve();
  assert.equal(await late, undefined);
  assert.deepEqual(await run(), { added: 0, existing: 0, resolved: 0 });
});

test("impact counts visible files and gives bounded follow-up groups", () => {
  const locations = Array.from({ length: 21 }, (_, i) => ({ file_path: i + ".ts", range }));
  const report = JSON.parse(
    formatLspResult({ ...base, operation: "impact", locations: [...locations, locations[0]] }),
  );
  assert.match(report.guidance, /21 distinct files.*2 groups/);
});
