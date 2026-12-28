import { createHash } from "node:crypto";
import {
  type CoreErrorType,
  CapabilityDiscoveryHintSchema,
  TOOL_SEARCH_DEFAULT_LIMIT,
  TOOL_SEARCH_MAX_LIMIT,
  TOOL_SEARCH_NAME,
  TOOL_SEARCH_SUMMARY_LENGTH,
  ToolSearchInputSchema,
  type CapabilityDiscoveryHint,
  type CapabilityDiscoveryPort,
  type CapabilityExposureMode,
  type FileSystemPort,
  type TraceContext,
  type ModelToolContract,
} from "@lcode/contracts";
import type { ToolRegistry } from "./registry.js";
import type { ToolEntry } from "./types.js";
import {
  CAPABILITY_TOOL_GROUPS,
  PRESELECT_QUERY_MAX_CHARACTERS,
  capabilityGroupOf,
  discoveryActionTerms,
  preselectCapabilityGroups,
} from "./capability-groups.js";
export type CapabilityAdmissionFailure =
  | "not_exposed"
  | "not_registered"
  | "stale_registration"
  | typeof CoreErrorType.TodoReviewRequired;
export interface CapabilityRequestSnapshot {
  tools: ModelToolContract[];
  candidateCount: number;
  discovery?: CapabilityDiscoveryPort;
  /** 收窄本次请求的写权限，不修改共享注册表或后续轮次。 */
  requireUserApprovalForWrites?: boolean;
  /** 原生文件工具完成设备路由后，按目标设备的文件端口复核本轮路径边界。 */
  allowFile?(target: {
    name: string;
    input: unknown;
    workspaceRoot: string;
    workingDirectory: string;
    fs?: FileSystemPort;
    trace: TraceContext;
    signal?: AbortSignal;
  }): Promise<boolean>;
  admit(name: string, input?: unknown): CapabilityAdmissionFailure | undefined;
  /** 仅解释本轮 not_exposed 拒绝，返回可安全回传的范围提示，不回显原始输入。 */
  explainRejection?(name: string, input?: unknown): string;
}
const fingerprints = new WeakMap<ToolEntry, string>();
/** 小中型 MCP 服务器显式命中时的有界预选上限；超大服务器仍按需由 ToolSearch 分批展开。 */
const MCP_SERVER_PRESELECT_MAX_TOOLS = 24;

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

export function capabilityDiscoveryApplicable(
  config: Parameters<typeof capabilityExposureApplicable>[0],
): boolean {
  return (
    capabilityExposureApplicable(config) ||
    ["subagent_child", "workflow_child", "nested_workflow_child"].includes(config.taskType ?? "")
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
      if (
        entry &&
        capabilityGroupOf(ref.name, entry.metadata.mcpPresentation) &&
        fingerprint(entry) === ref.fingerprint
      ) {
        this.expanded.set(ref.name, ref.fingerprint);
      }
    }
  }

  project(
    eligible: ModelToolContract[],
    query: string,
    mode: CapabilityExposureMode,
    contextTools: readonly string[] = [],
    scope: "all" | "mcp" = "all",
  ): CapabilityRequestSnapshot {
    const groups = preselectCapabilityGroups(query, contextTools);
    const boundedQueryLower = query.slice(0, PRESELECT_QUERY_MAX_CHARACTERS).toLowerCase();
    const namedTools = new Set(boundedQueryLower.match(/[a-z0-9_-]+/gu));
    const recentTools = new Set(contextTools);
    const records = eligible.map((tool) => {
      const entry = this.registry.get(tool.name);
      const group = capabilityGroupOf(tool.name, entry?.metadata.mcpPresentation);
      return { tool, entry, group: scope === "mcp" && group !== "mcp" ? undefined : group };
    });
    // 根因：多工具 MCP 仅按完整工具名预选时，模型往往需反复 ToolSearch 才会触达同服工具，
    // 进而多次触发 toolsGrew 重建有状态上游会话。
    // 修复依据：对工具数有界（<=24）的 MCP 服务器，在用户显式指明服务器名或近期已成功调用其工具时整服预选；
    // 超大 MCP 服务器保持按精确名/ToolSearch 展开，避免无关英文词膨胀上下文。
    const mcpServerCounts = new Map<string, number>();
    const preselectedMcpServers = new Set<string>();
    for (const record of records) {
      const serverName =
        record.group === "mcp" ? record.entry?.metadata.mcpPresentation?.serverName : undefined;
      if (serverName) {
        mcpServerCounts.set(serverName, (mcpServerCounts.get(serverName) ?? 0) + 1);
      }
    }
    const mentionsMcpCue = /\bmcp\b|插件|工具|服务/u.test(boundedQueryLower);
    for (const [serverName, count] of mcpServerCounts) {
      if (count > MCP_SERVER_PRESELECT_MAX_TOOLS) continue;
      const serverLower = serverName.toLowerCase();
      const explicitNamespace = boundedQueryLower.includes(`mcp__${serverLower}`);
      const compoundServerMention =
        (serverLower.includes("-") || serverLower.includes("_")) && namedTools.has(serverLower);
      const cuedServerMention = mentionsMcpCue && namedTools.has(serverLower);
      if (explicitNamespace || compoundServerMention || cuedServerMention) {
        preselectedMcpServers.add(serverName);
      }
    }
    for (const record of records) {
      const serverName =
        record.group === "mcp" ? record.entry?.metadata.mcpPresentation?.serverName : undefined;
      if (
        serverName &&
        recentTools.has(record.tool.name) &&
        (mcpServerCounts.get(serverName) ?? Infinity) <= MCP_SERVER_PRESELECT_MAX_TOOLS
      ) {
        preselectedMcpServers.add(serverName);
      }
    }
    for (const record of records) {
      const mcpServerName = record.entry?.metadata.mcpPresentation?.serverName;
      if (
        record.entry &&
        record.group &&
        (record.group === "mcp"
          ? namedTools.has(record.tool.name.toLowerCase()) ||
            recentTools.has(record.tool.name) ||
            (mcpServerName !== undefined && preselectedMcpServers.has(mcpServerName))
          : groups.has(record.group))
      )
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
          const words = [...new Set(normalized.split(/\s+/u).filter(Boolean))];
          const groupTerms = [
            ...(words.length > 1 ? words : []),
            ...discoveryActionTerms(normalized),
          ];
          // limit 是期望条数；在此限制命中集，让超额请求仍可继续，也约束后续 MCP 展开。
          const limit = Math.min(input.limit ?? TOOL_SEARCH_DEFAULT_LIMIT, TOOL_SEARCH_MAX_LIMIT);
          const hits = records
            .filter((record) => record.group && record.entry)
            .map((record) => {
              const name = record.tool.name.toLowerCase();
              const group = record.group!;
              const groupMatch =
                normalized === group ||
                (group !== "mcp" && CAPABILITY_TOOL_GROUPS[group].terms.test(input.query));
              // 组名曾覆盖动作词，使 resume workflow 在 limit=1 时总先显示创建。
              // 单独查询组时保留目录顺序，含动作时再比较名称及说明匹配。
              const terms = groupMatch && group !== "mcp" ? groupTerms : words;
              const description = [
                record.tool.description,
                record.entry?.metadata.mcpPresentation?.serverName,
                record.entry?.metadata.mcpPresentation?.toolName,
              ].map((value) => value?.toLowerCase());
              const score = terms.reduce(
                (sum, word) =>
                  sum +
                  (name.includes(word)
                    ? 10
                    : description.some((value) => value?.includes(word))
                      ? 1
                      : 0),
                0,
              );
              return { ...record, rank: normalized === name ? 2 : groupMatch ? 1 : 0, score };
            })
            .filter((hit) => hit.rank > 0 || hit.score > 0)
            .sort((a, b) => b.rank - a.rank || b.score - a.score)
            .slice(0, limit);
          // LSP 属于基础工具，仅在检索未命中时解释可见性，保留同名 MCP 的正常发现路径。
          if (!hits.length && /^(lsp|语言服务器|语言服务|language server)$/u.test(normalized)) {
            return {
              output: {
                matches: [],
                message: declared.has("LSP")
                  ? "LSP is already visible. Use the current tool schema."
                  : "Built-in LSP is unavailable in this session. Check target language service settings, exact trusted root, installed server and session policy. Use Read, Grep and Outline on this member. Do not launch bundled servers directly.",
              },
              hint: { version: 1, references: [] },
            };
          }
          // 固定内置组保持整组展开；MCP 只展开有界命中，避免一个结果加载整服 schema。
          const matchedGroups = new Set(
            hits.filter((hit) => hit.group !== "mcp").map((hit) => hit.group),
          );
          const matchedTools = new Set(hits.map((hit) => hit.tool.name));
          const references = records
            .filter(
              (record) =>
                record.group &&
                record.entry &&
                (record.group === "mcp"
                  ? matchedTools.has(record.tool.name)
                  : matchedGroups.has(record.group)),
            )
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
                ? "Matched MCP tools or built-in groups will be available after this result is committed, in the next model request. Use the original tool names and schemas; approval is still required where applicable."
                : "No matching currently available capability. Try a tool name, MCP server or description, or workflow, automation, collaboration, planning, web, video, repl.",
            },
            hint: { version: 1, references },
          };
        },
      },
    };
  }
}
