import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_FORM,
  formToConfig,
  formToJsonDraft,
  hasValidMcpStdioFields,
  jsonDraftToForm,
  serverToForm,
} from "./mcpSettingsShared.js";

test("MCP settings preserve both budgets and an explicit empty allow list", () => {
  const config = formToConfig({
    ...EMPTY_FORM,
    command: "fixture",
    startupTimeoutMs: "11000",
    timeoutMs: "90000",
    enabledTools: "[]",
    disabledTools: "build_project",
  });
  assert.equal(config.startupTimeoutMs, 11000);
  assert.equal(config.timeoutMs, 90000);
  assert.deepEqual(config.enabledTools, []);
  assert.deepEqual(config.disabledTools, ["build_project"]);
  assert.equal(
    serverToForm({ name: "fixture", config } as Parameters<typeof serverToForm>[0]).enabledTools,
    "[]",
  );
});

test("stdio editor round trips argument boundaries and empty environment values", () => {
  const initial = {
    type: "stdio",
    command: "fixture",
    args: ["--path", "C:/Program Files/IDE", "", "  padded  "],
    env: { EMPTY: "", FEATURE: "value with spaces" },
  };
  const form = serverToForm({
    id: "fixture",
    name: "fixture",
    source: "zcodeagentmcp",
    scope: "user",
    enabled: true,
    config: initial,
  });
  const reloaded = jsonDraftToForm(formToJsonDraft(form), EMPTY_FORM);
  assert.deepEqual(formToConfig(reloaded), initial);
  assert.equal(
    hasValidMcpStdioFields({
      ...form,
      env: [...form.env, { id: 99, name: "EMPTY", value: "dup" }],
    }),
    false,
  );
});

test("MCP approvals save all modes for user scope and only restrictions for workspace", () => {
  const form = {
    ...EMPTY_FORM,
    command: "idea",
    toolApprovals: { list: "allow", build: "ask", edit: "deny" } as const,
  };
  assert.deepEqual(formToConfig(form, true).toolApprovals, form.toolApprovals);
  assert.deepEqual(formToConfig(form, false).toolApprovals, { build: "ask", edit: "deny" });
});
