import type { ToolSearchOutput } from "@lcode/contracts";

export type CapabilityGroup = ToolSearchOutput["matches"][number]["group"];
type BuiltinCapabilityGroup = Exclude<CapabilityGroup, "mcp">;
export const PRESELECT_QUERY_MAX_CHARACTERS = 8_192;

/** Explicitly bounded catalog: foundational, memory/history and unknown tools stay eligible. */
export const CAPABILITY_TOOL_GROUPS = {
  workflow: {
    names: [
      "CreateWorkflow",
      "AmendWorkflow",
      "SaveWorkflow",
      "EvalWorkflowSnippet",
      "ListWorkflowRuns",
      "GetWorkflowRun",
      "ResumeWorkflowRun",
      "ResolveWorkflowQuestion",
      "ListSavedWorkflows",
      "ListModels",
    ],
    terms: /workflow|工作流|编排/iu,
  },
  automation: {
    names: ["CronCreate", "CronList", "CronUpdate", "CronDelete"],
    terms: /cron|automation|schedule|remind|定时|提醒|周期任务|每天|每周|每月/iu,
  },
  collaboration: {
    names: ["Agent", "TaskOutput", "TaskStop", "SendMessage"],
    terms: /\bagents?\b|collaborat|delegat|subagent|parallel|协作|委派|子代理|并行|分工|后台任务/iu,
  },
  planning: {
    names: ["EnterPlanMode", "ExitPlanMode"],
    terms: /\bplan(?:ning)?\b|design|计划|方案|规划|设计/iu,
  },
  web: {
    names: ["WebFetch"],
    terms: /\bweb\b|fetch|https?:\/\/|网页|网站|链接/iu,
  },
  video: {
    names: ["VideoInspect"],
    terms: /video|视频|录像|录屏|\.(?:mp4|mov|webm|mkv)\b/iu,
  },
  repl: {
    names: ["mcp__node_repl__js"],
    terms: /repl|javascript|\bjs\b|browser|calculat|spreadsheet|浏览器|计算|统计|绘图|电子表格/iu,
  },
} as const satisfies Record<BuiltinCapabilityGroup, { names: readonly string[]; terms: RegExp }>;

const groups = Object.keys(CAPABILITY_TOOL_GROUPS) as BuiltinCapabilityGroup[];
const groupsByName = new Map<string, CapabilityGroup>(
  groups.flatMap((group) =>
    CAPABILITY_TOOL_GROUPS[group].names.map((name) => [name, group] as const),
  ),
);

export function capabilityGroupOf(
  name: string,
  mcp?: { serverName: string },
): CapabilityGroup | undefined {
  // 外部 MCP 过去作为未知工具常驻；只按注册来源进入发现，不能凭名称隐藏普通扩展。
  return groupsByName.get(name) ?? (mcp ? "mcp" : undefined);
}

export function preselectCapabilityGroups(
  query: string,
  contextTools: readonly string[],
): Set<CapabilityGroup> {
  const text = query.slice(0, PRESELECT_QUERY_MAX_CHARACTERS);
  const normalized = text.toLowerCase();
  const selected = new Set<CapabilityGroup>();
  for (const group of groups) {
    const definition = CAPABILITY_TOOL_GROUPS[group];
    if (
      definition.terms.test(text) ||
      definition.names.some((name) => normalized.includes(name.toLowerCase()))
    )
      selected.add(group);
  }
  for (const name of contextTools) {
    const group = capabilityGroupOf(name);
    if (group) selected.add(group);
  }
  return selected;
}
