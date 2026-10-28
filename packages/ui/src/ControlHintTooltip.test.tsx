import assert from "node:assert/strict";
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
