import { builtInTools } from "./handlers/index.js";
import { capabilityGroupOf, type CapabilityGroup } from "./capability-groups.js";
import type { ToolEntry } from "./types.js";

export interface ToolSchemaMeasurement {
  name: string;
  bytes: number;
  capabilityGroup: CapabilityGroup | null;
}

export interface ResidentToolSchemaBudgetReport {
  totalResidentBytes: number;
  totalDeferredBytes: number;
  maxResidentTool: { name: string; bytes: number } | null;
  residentTools: ToolSchemaMeasurement[];
  deferredTools: ToolSchemaMeasurement[];
}

/**
 * 常驻内置工具 Schema 永久字节预算门禁（基线约 62.9 KiB，预留约 11% 演进余量）。
 * 若新增或扩写工具描述导致越界，必须精简文案或迁入 CAPABILITY_TOOL_GROUPS 延迟组。
 */
export const RESIDENT_TOOL_SCHEMA_TOTAL_BYTE_CEILING = 70_000;
export const RESIDENT_TOOL_SCHEMA_MAX_SINGLE_TOOL_BYTES = 7_168;
export const TOOL_SEARCH_SCHEMA_MAX_BYTES = 4_096;
export const DEFERRED_TOOL_MIN_COUNT = 20;

/**
 * 测量单个工具投递给模型的 JSON Schema 负载字节数（UTF-8）。
 * 与实际发送边界一致：仅统计 name、description 与 inputSchema，不包含执行器私有元数据。
 */
export function measureToolSchemaBytes(entry: ToolEntry): number {
  const payload = JSON.stringify({
    name: entry.metadata.name,
    description: entry.metadata.description ?? "",
    inputSchema: entry.inputSchema,
  });
  return Buffer.byteLength(payload, "utf8");
}

/**
 * 汇总内置工具的常驻与延迟（ToolSearch 分组）Schema 字节分布，
 * 为 CI 回归门禁提供稳定可复现的基线指标。
 */
export function computeResidentToolSchemaBudget(
  entries: readonly ToolEntry[] = builtInTools,
): ResidentToolSchemaBudgetReport {
  const residentTools: ToolSchemaMeasurement[] = [];
  const deferredTools: ToolSchemaMeasurement[] = [];

  for (const entry of entries) {
    const group = capabilityGroupOf(entry.metadata.name) ?? null;
    const measurement: ToolSchemaMeasurement = {
      name: entry.metadata.name,
      bytes: measureToolSchemaBytes(entry),
      capabilityGroup: group,
    };
    if (group) {
      deferredTools.push(measurement);
    } else {
      residentTools.push(measurement);
    }
  }

  residentTools.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  deferredTools.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

  const totalResidentBytes = residentTools.reduce((sum, item) => sum + item.bytes, 0);
  const totalDeferredBytes = deferredTools.reduce((sum, item) => sum + item.bytes, 0);
  const topResident = residentTools[0] ?? null;

  return {
    totalResidentBytes,
    totalDeferredBytes,
    maxResidentTool: topResident ? { name: topResident.name, bytes: topResident.bytes } : null,
    residentTools,
    deferredTools,
  };
}
