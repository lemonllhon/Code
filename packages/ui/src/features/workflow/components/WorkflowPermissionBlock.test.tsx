import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readFile } from "node:fs/promises";
import { workflowScriptFingerprint } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { WorkflowOrchestrationAdvice } from "@/features/workflow/timeline/WorkflowOrchestrationAdvice.js";
import { TOOL_OPTIONS } from "@/features/settings/plugins-mcp/subagentOptions.js";
import { WorkflowRunActorOverridesField } from "@/features/workflow/timeline/WorkflowRunActorOverridesField.js";

const script = 'phase("Read");\nawait agent("Reader").ask("read");\nreturn "done";';
const advice = {
  scriptHash: workflowScriptFingerprint(script),
  items: [
    {
      code: "await-before-later-asks",
      line: 2,
      column: 1,
      waitingOn: [{ line: 2, column: 7 }],
      delayed: [{ line: 3, column: 1 }],
      message: "UNTRUSTED MESSAGE MUST NOT BE DISPLAYED",
    },
  ],
};
function render(raw: unknown, locale: "zh-CN" | "en-US" = "zh-CN") {
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale={locale}>
      <WorkflowOrchestrationAdvice raw={raw} />
    </LCodeIntlProvider>,
  );
}

test("permission block uses the same bounded advice presentation", async () => {
  const source = await readFile(new URL("./WorkflowPermissionBlock.tsx", import.meta.url), "utf8");
  assert.match(source, /<WorkflowOrchestrationAdvice raw=\{request\.raw\}/);
});

test("confirmation advice is nonblocking, localized and tied to the exact raw script", () => {
  for (const locale of ["zh-CN", "en-US"] as const) {
    const html = render({ script, orchestration_advice: advice }, locale);
    assert.match(html, /data-testid="workflow-orchestration-advice"/);
    assert.match(html, locale === "zh-CN" ? /不影响运行确认/ : /does not block confirmation/);
    assert.match(html, /2:1/);
    assert.match(html, /3:1/);
    assert.match(html, /FIFO/);
    assert.doesNotMatch(html, /UNTRUSTED MESSAGE|disabled=/);
  }
});

test("missing, mismatched or malformed advice never leaks into confirmation", () => {
  for (const raw of [
    { script },
    { script: `${script}\n// edited`, orchestration_advice: advice },
    { script, orchestration_advice: { ...advice, items: [{ ...advice.items[0], line: 0 }] } },
  ]) {
    assert.doesNotMatch(render(raw), /workflow-orchestration-advice/);
  }
});

test("subagent custom tool options include LSP and NotebookEdit, and run actor override notice renders cleanly", () => {
  assert.ok(TOOL_OPTIONS.includes("LSP"));
  assert.ok(TOOL_OPTIONS.includes("NotebookEdit"));

  const noticeHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <WorkflowRunActorOverridesField
        checked={false}
        count={2}
        showImpact
        disabled={false}
        onCheckedChange={() => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.match(noticeHtml, /2 个子代理存在单独模型覆盖/);
  assert.match(noticeHtml, /清除单独子代理模型覆盖/);
  assert.match(noticeHtml, /workflow-run-settings-actor-impact/);
});
