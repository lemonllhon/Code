import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createRef, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ControlHintTooltip } from "./ControlHintTooltip.js";

test("无内容的提示直接保留触发器，不依赖 TooltipProvider", () => {
  for (const title of [undefined, null, false, true, "", " \n\t"] satisfies ReactNode[]) {
    const markup = renderToStaticMarkup(
      <ControlHintTooltip title={title} triggerClassName="hint-trigger" triggerRef={createRef()}>
        <button className="original" type="button">
          新建任务
        </button>
      </ControlHintTooltip>,
    );
    assert.match(markup, /class="[^"]*original[^"]*hint-trigger/);
    assert.match(markup, />新建任务<\/button>/);
    assert.doesNotMatch(markup, /data-slot="tooltip|aria-describedby/);
  }
});

test("有效标题、描述或快捷键仍保留 Tooltip 触发器", () => {
  for (const props of [
    { title: "新建任务" },
    { title: <span>目录不可用</span> },
    { title: 0 },
    { title: undefined, description: "目录不可用" },
    { title: "", shortcut: "Ctrl+N" },
  ]) {
    const markup = renderToStaticMarkup(
      <ControlHintTooltip {...props} standalone>
        <button type="button">操作</button>
      </ControlHintTooltip>,
    );
    assert.match(markup, /data-slot="tooltip-trigger"/);
  }
});

test("Tooltip 文本子项声明 min-w-0 与 [overflow-wrap:anywhere] 且不被 break-words 覆盖，ToolSummaryRow 均允许收缩", () => {
  const tooltipSrc = readFileSync(resolve(import.meta.dirname, "ControlHintTooltip.tsx"), "utf8");
  assert.doesNotMatch(
    tooltipSrc,
    /className=[^\n]*\bbreak-words\b/u,
    "ControlHintTooltip 的 className 内不得使用 break-words 覆盖父级 [overflow-wrap:anywhere]，否则长无空格路径会冲出右边框",
  );
  assert.match(
    tooltipSrc,
    /className="min-w-0 whitespace-pre-line \[overflow-wrap:anywhere\]/u,
    "无描述分支标题必须允许 flex 收缩并按 anywhere 断行",
  );
  assert.match(
    tooltipSrc,
    /className="min-w-0 flex-1 \[overflow-wrap:anywhere\]/u,
    "有描述分支标题必须允许 flex 收缩并按 anywhere 断行",
  );
  assert.match(
    tooltipSrc,
    /className="w-full min-w-0 max-w-64 \[overflow-wrap:anywhere\]/u,
    "有描述分支正文必须允许 flex 收缩并按 anywhere 断行",
  );

  const toolLayoutSrc = readFileSync(
    resolve(import.meta.dirname, "../../features/tool-calls/core/ToolLayout.tsx"),
    "utf8",
  );
  assert.match(
    toolLayoutSrc,
    /line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap \[overflow-wrap:anywhere\]/u,
    "ToolLayout 失败态 Tooltip 必须使用 [overflow-wrap:anywhere] 防止长路径溢出",
  );

  const summaryRowSrc = readFileSync(
    resolve(import.meta.dirname, "../../features/tool-calls/core/ToolSummaryRow.tsx"),
    "utf8",
  );
  assert.match(
    summaryRowSrc,
    /group\/tool-summary cursor-default flex w-full min-w-0/u,
    "ToolSummaryRow 非折叠行必须声明 min-w-0",
  );
  assert.match(
    summaryRowSrc,
    /group\/tool-summary inline-flex max-w-full min-w-0/u,
    "ToolSummaryRow action 行必须声明 min-w-0",
  );
});
