import { createHash } from "node:crypto";
import {
  CapabilityDiscoveryHintSchema,
  TOOL_SEARCH_DEFAULT_LIMIT,
  TOOL_SEARCH_NAME,
  TOOL_SEARCH_SUMMARY_LENGTH,
  ToolSearchInputSchema,
  type CapabilityDiscoveryHint,
  type CapabilityDiscoveryPort,
  type CapabilityExposureMode,
  type ModelToolContract,
} from "@lcode/contracts";
import type { ToolRegistry } from "./registry.js";
import type { ToolEntry } from "./types.js";
import {
  CAPABILITY_TOOL_GROUPS,
  capabilityGroupOf,
  preselectCapabilityGroups,
} from "./capability-groups.js";
export type CapabilityAdmissionFailure = "not_exposed" | "not_registered" | "stale_registration";
export interface CapabilityRequestSnapshot {
  tools: ModelToolContract[];
  candidateCount: number;
  discovery?: CapabilityDiscoveryPort;
  admit(name: string): CapabilityAdmissionFailure | undefined;
}
const fingerprints = new WeakMap<ToolEntry, string>();

function fingerprint(entry: ToolEntry): string {
  let value = fingerprints.get(entry);
  if (!value) {
    value = createHash("sha256")
      .update(
        JSON.stringify({
          name: entry.metadata.name,
          description: entry.metadata.description,
          instructions: entry.metadata.modelInstructions,
          inputSchema: entry.inputSchema,
          outputSchema: entry.outputSchema,
          origin: entry.metadata.mcpPresentation ?? "builtin",
          providerNative: entry.providerNative,
        }),
      )
      .digest("hex");
    fingerprints.set(entry, value);
  }
  return value;
}
export function capabilityExposureApplicable(config: {
  systemPrompt?: string;
  parentSessionId?: unknown;
  taskType?: string;
  workflowActor?: unknown;
}): boolean {
  return (
    !config.systemPrompt?.trim() &&
    !config.parentSessionId &&
    !config.workflowActor &&
    (!config.taskType || config.taskType === "interactive" || config.taskType === "fork")
  );
}

/** Turn-owned derived state. It never changes the executable registry or permission policy. */
export class CapabilityExposure {
  private readonly expanded = new Map<string, string>();
  constructor(private readonly registry: ToolRegistry) {}

  commit(value: CapabilityDiscoveryHint): void {
    const parsed = CapabilityDiscoveryHintSchema.safeParse(value);
    if (!parsed.success) return;
    for (const ref of parsed.data.references) {
      const entry = this.registry.get(ref.name);
      if (entry && capabilityGroupOf(ref.name) && fingerprint(entry) === ref.fingerprint) {
        this.expanded.set(ref.name, ref.fingerprint);
      }
    }
  }

  project(
    eligible: ModelToolContract[],
    query: string,
    mode: CapabilityExposureMode,
    contextTools: readonly string[] = [],
  ): CapabilityRequestSnapshot {
    const groups = preselectCapabilityGroups(query, contextTools);
    const records = eligible.map((tool) => ({
      tool,
      entry: this.registry.get(tool.name),
      group: capabilityGroupOf(tool.name),
    }));
    for (const record of records) {
      if (record.entry && record.group && groups.has(record.group))
        this.expanded.set(record.tool.name, fingerprint(record.entry));
    }
    const selected = records.filter(
      ({ tool, entry, group }) =>
        !group ||
        groups.has(group) ||
        (entry && this.expanded.get(tool.name) === fingerprint(entry)),
    );
    // 缺少发现入口时不能隐藏能力；shadow 只计算数量，不改变请求和执行。
    if (mode !== "grouped" || !eligible.some((tool) => tool.name === TOOL_SEARCH_NAME)) {
      return { tools: eligible, candidateCount: selected.length, admit: () => undefined };
    }
    const tools = selected.map(({ tool }) => tool);
    const declared = new Map(selected.map(({ tool, entry }) => [tool.name, entry]));
    for (const { entry } of selected) {
      for (const alias of entry?.aliases ?? []) {
        if (this.registry.get(alias) === entry) declared.set(alias, entry);
      }
    }
    const revision = this.registry.revision;
    Object.freeze(tools);
    return {
      tools,
      candidateCount: tools.length,
      admit: (name) => {
        const entry = this.registry.get(name);
        // 只接受快照创建时已绑定到可见 canonical 工具的别名，不能展开未声明能力。
        if (!declared.has(name)) return entry ? "not_exposed" : "not_registered";
        if (!entry || declared.get(name) !== entry) return "stale_registration";
        return undefined;
      },
      discovery: {
        search: (raw) => {
          if (revision !== this.registry.revision)
            throw new Error("Capability catalog changed; search again in the next request.");
          const input = ToolSearchInputSchema.parse(raw);
          const normalized = input.query.toLowerCase();
          const words = normalized.split(/\s+/u).filter(Boolean);
          const hits = records
            .filter((record) => record.group && record.entry)
            .map((record) => {
              const name = record.tool.name.toLowerCase();
              const score =
                normalized === name
                  ? 100
                  : CAPABILITY_TOOL_GROUPS[record.group!].terms.test(input.query) ||
                      normalized === record.group
                    ? 50
                    : words.reduce(
                        (sum, word) =>
                          sum +
                          (name.includes(word)
                            ? 10
                            : (record.tool.description ?? "").toLowerCase().includes(word)
                              ? 1
                              : 0),
                        0,
                      );
              return { ...record, score };
            })
            .filter((hit) => hit.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, input.limit ?? TOOL_SEARCH_DEFAULT_LIMIT);
          const matchedGroups = new Set(hits.map((hit) => hit.group));
          const references = records
            .filter((record) => record.group && record.entry && matchedGroups.has(record.group))
            .map((record) => ({ name: record.tool.name, fingerprint: fingerprint(record.entry!) }));
          return {
            output: {
              matches: hits.map((hit) => ({
                name: hit.tool.name,
                summary: (hit.tool.description ?? "").slice(0, TOOL_SEARCH_SUMMARY_LENGTH),
                group: hit.group!,
                visible: declared.has(hit.tool.name),
              })),
              message: hits.length
                ? "Matched groups will be available after this result is committed, in the next model request. Use the original tool names and schemas; approval is still required where applicable."
                : "No matching currently available capability. Try a tool name or workflow, automation, collaboration, planning, web, video, repl.",
            },
            hint: { version: 1, references },
          };
        },
      },
    };
  }
}
