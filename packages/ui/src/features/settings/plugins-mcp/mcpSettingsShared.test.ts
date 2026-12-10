import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_FORM,
  formToConfig,
  formToJsonDraft,
  hasValidMcpStdioFields,
  hasValidMcpVersionProbeTimeout,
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

test("MCP probe timeout survives form, JSON and saved server round trips", () => {
  for (const type of ["stdio", "http", "sse"] as const) {
    const form = {
      ...EMPTY_FORM,
      type,
      name: "fixture",
      command: "fixture",
      url: "https://fixture.test/mcp",
      versionProbeTimeoutMs: "20000",
    };
    const config = formToConfig(form);
    assert.equal(config.versionProbeTimeoutMs, 20000);
    const reopened = serverToForm({ name: "fixture", config } as Parameters<
      typeof serverToForm
    >[0]);
    assert.equal(reopened.versionProbeTimeoutMs, "20000");
    assert.equal(jsonDraftToForm(formToJsonDraft(form), EMPTY_FORM).versionProbeTimeoutMs, "20000");
    assert.equal(
      formToConfig({ ...form, versionProbeTimeoutMs: "" }).versionProbeTimeoutMs,
      undefined,
    );
  }
});

test("MCP probe timeout rejects invalid form and JSON values without rounding", () => {
  for (const value of ["0", "-1", "1.5", "Infinity", "NaN", "1e100"]) {
    assert.equal(
      hasValidMcpVersionProbeTimeout({ ...EMPTY_FORM, versionProbeTimeoutMs: value }),
      false,
    );
    assert.throws(() => formToConfig({ ...EMPTY_FORM, versionProbeTimeoutMs: value }));
  }
  for (const value of [0, -1, 1.5, "20000", null, 1e100]) {
    assert.throws(() =>
      jsonDraftToForm(
        JSON.stringify({ fixture: { command: "fixture", versionProbeTimeoutMs: value } }),
        EMPTY_FORM,
      ),
    );
  }
  assert.equal(hasValidMcpVersionProbeTimeout(EMPTY_FORM), true);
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
