import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_FORM, formToConfig, serverToForm } from "./mcpSettingsShared.js";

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

test("MCP approvals save all modes for user scope and only restrictions for workspace", () => {
  const form = {
    ...EMPTY_FORM,
    command: "idea",
    toolApprovals: { list: "allow", build: "ask", edit: "deny" } as const,
  };
  assert.deepEqual(formToConfig(form, true).toolApprovals, form.toolApprovals);
  assert.deepEqual(formToConfig(form, false).toolApprovals, { build: "ask", edit: "deny" });
});
