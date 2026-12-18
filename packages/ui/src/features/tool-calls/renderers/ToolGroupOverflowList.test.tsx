import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import {
  partitionToolGroupSteps,
  summarizeToolGroupAutoApproveAudit,
  ToolGroupOverflowList,
} from "./ToolGroupOverflowList.js";

function makeChildNode(index: number, extra: Record<string, unknown> = {}) {
  return {
    toolCall: {
      toolId: `tool-${index}`,
      name: "Read",
      kind: "read",
      title: `Read file-${index}.ts`,
      status: "completed",
      input: { file_path: `file-${index}.ts` },
      ...extra,
    },
    childToolCalls: [],
  } as unknown as Parameters<typeof ToolGroupOverflowList>[0]["childToolCalls"][number];
}

test("X03 ToolGroupOverflowList folds >6 steps to 3 head + toggle + 2 tail and renders auto-approve audit line", () => {
  const nineSteps = Array.from({ length: 9 }, (_, i) =>
    makeChildNode(i + 1, i === 0 ? { autoApproved: true, approvalRule: "read-only" } : {}),
  );

  const folded = partitionToolGroupSteps(nineSteps, false);
  assert.equal(folded.head.length, 3);
  assert.equal(folded.hiddenCount, 4);
  assert.equal(folded.tail.length, 2);

  const audit = summarizeToolGroupAutoApproveAudit(nineSteps);
  assert.deepEqual(audit, { count: 1, reason: "read-only" });

  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <ToolGroupOverflowList
        childToolCalls={nineSteps}
        context={{ workspacePath: "/tmp/demo" } as never}
      />
    </LCodeIntlProvider>,
  );
  assert.ok(html.includes("展开中间 4 个步骤（共 9 步）"));
  assert.ok(html.includes("已自动批准 1 步（read-only）"));
});
