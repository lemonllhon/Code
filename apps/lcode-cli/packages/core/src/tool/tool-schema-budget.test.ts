import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITY_TOOL_GROUPS } from "./capability-groups.js";
import { builtInTools } from "./handlers/index.js";
import {
  DEFERRED_TOOL_MIN_COUNT,
  RESIDENT_TOOL_SCHEMA_MAX_SINGLE_TOOL_BYTES,
  RESIDENT_TOOL_SCHEMA_TOTAL_BYTE_CEILING,
  TOOL_SEARCH_SCHEMA_MAX_BYTES,
  computeResidentToolSchemaBudget,
} from "./tool-schema-budget.js";

test("U04 permanent resident tool schema byte-budget regression gate", () => {
  const report = computeResidentToolSchemaBudget(builtInTools);

  assert.ok(
    report.totalResidentBytes <= RESIDENT_TOOL_SCHEMA_TOTAL_BYTE_CEILING,
    `Resident tool schemas exceeded budget: ${report.totalResidentBytes} B > ${RESIDENT_TOOL_SCHEMA_TOTAL_BYTE_CEILING} B. Top offenders: ${report.residentTools
      .slice(0, 5)
      .map((item) => `${item.name}=${item.bytes}B`)
      .join(", ")}`,
  );

  for (const tool of report.residentTools) {
    assert.ok(
      tool.bytes <= RESIDENT_TOOL_SCHEMA_MAX_SINGLE_TOOL_BYTES,
      `Resident tool "${tool.name}" schema (${tool.bytes} B) exceeded single-tool ceiling (${RESIDENT_TOOL_SCHEMA_MAX_SINGLE_TOOL_BYTES} B).`,
    );
  }

  const toolSearch = report.residentTools.find((tool) => tool.name === "ToolSearch");
  assert.ok(toolSearch, "ToolSearch must remain resident");
  assert.ok(
    toolSearch.bytes <= TOOL_SEARCH_SCHEMA_MAX_BYTES,
    `ToolSearch schema (${toolSearch.bytes} B) exceeded compact budget (${TOOL_SEARCH_SCHEMA_MAX_BYTES} B).`,
  );

  assert.ok(
    report.deferredTools.length >= DEFERRED_TOOL_MIN_COUNT,
    `Expected at least ${DEFERRED_TOOL_MIN_COUNT} deferred tools behind ToolSearch, got ${report.deferredTools.length}.`,
  );

  // 确保 CAPABILITY_TOOL_GROUPS 声明的工具全部归入延迟组，未泄漏到常驻列表
  const residentNames = new Set(report.residentTools.map((tool) => tool.name));
  for (const [groupName, def] of Object.entries(CAPABILITY_TOOL_GROUPS)) {
    for (const toolName of def.names) {
      assert.equal(
        residentNames.has(toolName),
        false,
        `Deferred tool "${toolName}" (group "${groupName}") leaked into resident schema payload`,
      );
    }
  }
});
