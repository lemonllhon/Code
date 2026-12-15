import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LspOperation } from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { toolCallRowToLegacyNode } from "@/features/conversation/timeline/toolCallRowAdapter.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import { LspToolCallBlock } from "./LspToolRenderer.js";

const location = {
  file_path: "src/服务.ts",
  range: { start: { line: 8, character: 3 }, end: { line: 8, character: 10 } },
};

function render(
  options: {
    operation?: LspOperation;
    result?: Record<string, unknown>;
    text?: string;
    locale?: "en-US" | "zh-CN";
    status?: ToolCallRow["status"];
    expanded?: boolean;
    additional?: LspOperation[];
    error?: string;
  } = {},
) {
  const operation = options.operation ?? "findReferences";
  const status = options.status ?? "success";
  const input = {
    operation,
    file_path: "src/use.ts",
    line: 12,
    character: 19,
    additional_queries: options.additional?.map((operation) => ({
      operation,
      line: 12,
      character: 19,
    })),
  };
  const result = { operation, status: "ok", omitted: 0, truncated: false, ...options.result };
  const row: ToolCallRow = {
    kind: "toolCall",
    rowId: 1,
    createdAt: 1,
    createdAtSeq: 1,
    turnId: "turn-lsp",
    toolCallId: "lsp-1",
    toolName: "LSP",
    inputText: JSON.stringify(input),
    status,
    output: { text: options.text ?? JSON.stringify(result) },
    ...(options.error ? { error: { code: "tool_execution_failed", message: options.error } } : {}),
  };
  const toolCallNode = toolCallRowToLegacyNode(row);
  const context: ToolCallBlockRenderContext = {
    toolCallNode,
    workspacePath: "/workspace",
    viewerSource: null,
    rawFileSummaries: [],
    displayModel: {
      inlinePreview: { type: "none" },
      planResult: null,
      viewerSource: null,
      viewerLabelId: "codeViewer.viewCode",
      showSummaryFileLink: false,
      showInput: false,
      showOutput: false,
      showKind: false,
    },
    isRunning: status === "running",
    statusLabel: status,
    errorText: options.error,
    childToolList: null,
    forceOpen: options.expanded ?? true,
  };
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale={options.locale ?? "zh-CN"}>
      <TooltipProvider>
        <LspToolCallBlock {...context} />
      </TooltipProvider>
    </LCodeIntlProvider>,
  );
}

test("LSP restored tool rows show the requested operation and one-based location", () => {
  for (const [operation, zh, en] of [
    ["goToDefinition", "查找定义", "Go to definition"],
    ["findReferences", "查找引用", "Find references"],
    ["goToImplementation", "查找实现", "Go to implementation"],
  ] as const) {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const html = render({ operation, result: { locations: [location] }, locale });
      assert.ok(html.includes(locale === "zh-CN" ? zh : en));
      assert.match(html, /use\.ts:12:19/);
      assert.match(html, /src\/服务\.ts:8:3/);
    }
  }
});

test("batch replay preserves per-operation failures and rejects unmatched results", () => {
  const result = {
    locations: [location],
    additionalResults: [
      {
        operation: "diagnostics",
        version: 1,
        diagnostics: [],
        status: "empty",
        omitted: 0,
        truncated: false,
      },
      { operation: "subtypes", error: "unsupported_operation" },
    ],
  };
  const html = render({ additional: ["diagnostics", "subtypes"], result });
  assert.match(html, /未报告诊断问题/);
  assert.match(html, /语言服务器不支持此操作/);
  assert.doesNotMatch(render({ additional: ["hover", "subtypes"], result }), /未报告诊断问题/);
});

test("semantic diagnostics and adjacent symbols survive replay as inert text", () => {
  const diagnostics = [
    { range: location.range, severity: 1, code: "TS2322", message: "Bad <img>" },
  ];
  const html = render({ operation: "diagnostics", result: { diagnostics, version: 3 } });
  assert.match(html, /诊断/);
  assert.match(html, /TS2322/);
  assert.match(html, /Bad &lt;img&gt;/);
  assert.match(
    render({
      operation: "incomingCalls",
      result: { locations: [{ ...location, name: "runTask", relation: "caller" }] },
    }),
    /runTask/,
  );
  assert.match(
    render({ operation: "impact", locale: "en-US", result: { locations: [location] } }),
    /Impact/,
  );
});

test("Rust and workspace_incomplete partials retain positions and never imply a clean or empty workspace", () => {
  const partial = { status: "partial", reasons: ["rust_workspace_incomplete"] };
  for (const locale of ["zh-CN", "en-US"] as const) {
    const html = render({ locale, result: { ...partial, locations: [location] } });
    assert.match(html, /Cargo/);
    assert.match(html, /src\/服务\.ts:8:3/);
    const empty = render({
      locale,
      operation: "diagnostics",
      result: { ...partial, diagnostics: [], version: 1 },
    });
    assert.match(empty, /Cargo/);
    assert.doesNotMatch(empty, /未报告诊断问题|未找到匹配结果|No matches found/);

    const generic = render({
      locale,
      result: { status: "partial", reasons: ["workspace_incomplete"], locations: [] },
    });
    assert.match(generic, /Grep\/Read/);
    assert.doesNotMatch(generic, /未找到匹配结果|No matches found/);
  }
});

test("LSP replays inert semantic suggestions and scope", () => {
  const html = render({
    operation: "codeActions",
    result: { preview: { text: "<img> import", files: [] } },
  });
  assert.match(html, /&lt;img&gt; import/);
  assert.match(
    render({
      operation: "workspaceDiagnostics",
      result: { workspace: { scope: "files", files: ["a.ts"], items: [] }, status: "empty" },
    }),
    /a.ts/,
  );
});

test("LSP hover is inert plain text and never creates links or loads resources", () => {
  const hover = { text: 'User<T> <img src="https://example.test"> [run](command:test)' };
  const html = render({ operation: "hover", result: { hover } });
  assert.match(html, /悬停信息/);
  assert.match(html, /User&lt;T&gt;/);
  assert.doesNotMatch(html, /<img|<a\s/);
});

test("LSP distinguishes no match, filtering, clipping, and invalid replay payloads", () => {
  assert.match(render({ result: { locations: [], status: "empty" } }), /未找到匹配结果/);
  const filtered = render({
    result: { locations: [], status: "partial", reasons: ["scope_filtered"] },
  });
  assert.match(filtered, /已过滤/);
  assert.doesNotMatch(filtered, /未找到匹配结果/);
  for (const expanded of [true, false]) {
    const clipped = render({
      result: { locations: [location], status: "partial", truncated: true, omitted: 4 },
      expanded,
    });
    assert.match(clipped, /已省略 4 个位置/);
    assert.equal(clipped.includes("src/服务.ts:8:3"), expanded);
  }
  for (const text of ["{", '{"locations":[]}', "not a result"]) {
    const html = render({ text });
    assert.doesNotMatch(html, /未找到匹配结果|not a result/);
    assert.match(html, /无法显示查询结果/);
  }
});

test("LSP error, cancellation and streaming input take precedence over stale output", () => {
  for (const status of ["error", "cancelled", "running"] as const) {
    const html = render({
      status,
      result: { locations: [location] },
      error: status === "error" ? "timeout" : undefined,
    });
    assert.doesNotMatch(html, /未找到匹配结果|src\/服务\.ts/);
    if (status === "error") assert.match(html, /timeout|超时/);
    if (status === "cancelled") assert.match(html, /cancelled/);
  }
});

test("LSP replay rejects mismatched operations and out-of-scope result paths", () => {
  for (const file_path of [
    "/outside/private.ts",
    "../private.ts",
    "C:\\private.ts",
    "file:///private.ts",
  ]) {
    const html = render({ result: { locations: [{ ...location, file_path }] } });
    assert.doesNotMatch(html, /private\.ts/);
    assert.match(html, /无法显示查询结果/);
  }
  const mismatch = render({ result: { operation: "hover", hover: { text: "inconsistent" } } });
  assert.doesNotMatch(mismatch, /inconsistent/);
  assert.match(mismatch, /无法显示查询结果/);
});

test("LSP failure codes remain distinct from successful empty results", () => {
  for (const [code, label] of [
    ["timeout", "语言服务器响应超时"],
    ["permission_denied", "无权查询目标文件"],
    ["unavailable", "此工作区没有可用的语言服务器"],
    ["unsupported_operation", "语言服务器不支持此操作"],
  ] as const) {
    const html = render({ status: "error", error: `LSP ${code}.` });
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /未找到匹配结果/);
  }
});

test("LSP renders positionless workspaceSymbol locations cleanly without fabricating 1:1", () => {
  const html = render({
    operation: "workspaceSymbol",
    result: {
      locations: [
        { file_path: "src/types.ts", name: "Alpha", kind: "function" },
        { file_path: "src/types.ts", name: "Beta", kind: "class" },
      ],
    },
  });
  assert.match(html, /Alpha · src\/types\.ts · function/);
  assert.match(html, /Beta · src\/types\.ts · class/);
  assert.doesNotMatch(html, /src\/types\.ts:1:1/);
});
