import { performance } from "node:perf_hooks";
import { createToolRegistry } from "../packages/core/src/tool/registry.ts";
import { registerBuiltInTools } from "../packages/core/src/tool/handlers/index.ts";
import { CapabilityExposure } from "../packages/core/src/tool/capability-exposure.ts";

const SAMPLE_COUNT = 1000;
const registry = createToolRegistry();
registerBuiltInTools(registry, {
  includeAgent: true,
  includeSkill: true,
  includeAutomation: true,
  includeDynamicWorkflow: true,
  includeToolSearch: true,
});
const tools = registry.toContracts();
const baseline = tools.filter((tool) => tool.name !== "ToolSearch");
const firstStarted = performance.now();
const first = new CapabilityExposure(registry).project(tools, "read README", "grouped");
const firstProjectionMs = performance.now() - firstStarted;
const durations = [];
for (let index = 0; index < SAMPLE_COUNT; index++) {
  const started = performance.now();
  new CapabilityExposure(registry).project(tools, "read README", "grouped");
  durations.push(performance.now() - started);
}
durations.sort((left, right) => left - right);
// 内部契约包含权限、输出 schema 等，不等同供应商 HTTP tools；只测本地投影，不调用模型。
console.log(
  JSON.stringify(
    {
      fixture: "current built-in internal contracts, no network or model calls",
      samples: SAMPLE_COUNT,
      baselineTools: baseline.length,
      projectedToolsIncludingSearch: first.tools.length,
      baselineInternalContractCharacters: JSON.stringify(baseline).length,
      projectedInternalContractCharacters: JSON.stringify(first.tools).length,
      firstProjectionMs,
      warmMedianMs: durations[Math.floor(SAMPLE_COUNT / 2)],
      warmP95Ms: durations[Math.floor(SAMPLE_COUNT * 0.95)],
    },
    null,
    2,
  ),
);
