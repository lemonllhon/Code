import type { ToolSearchOutput } from "@lcode/contracts";

export type CapabilityGroup = ToolSearchOutput["matches"][number]["group"];
type BuiltinCapabilityGroup = Exclude<CapabilityGroup, "mcp">;
export const PRESELECT_QUERY_MAX_CHARACTERS = 8_192;

// 只用于已命中内置组时的本地排序，不增加发送给模型的工具定义。
const DISCOVERY_ACTIONS = [
  ["resume", /恢复|续跑|继续/],
  ["create", /创建|新建/],
  ["amend", /修改|修订/],
  ["saved", /已保存/],
  ["save", /保存/],
  ["list", /列出|列表/],
  ["get", /查看|详情/],
  ["resolve", /回答|解决/],
  ["enter", /进入|开启/],
  ["exit", /退出|离开/],
] as const;

export function discoveryActionTerms(query: string): string[] {
  return DISCOVERY_ACTIONS.filter(([, pattern]) => pattern.test(query)).map(([term]) => term);
}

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
    terms:
      /\brepl\b|javascript|\bjs\b|browser|calculat|spreadsheet|浏览器|计算|统计|绘图|电子表格/iu,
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
  // 文件名和更长的标识符曾把 AGENTS.md、AgentFactory 等普通代码阅读误判为协作意图；
  // 此处只选首发能力。URL 和视频后缀仍从原文识别，显式 ToolSearch 仍可检索全部目录。
  const intent = text.replace(/\b[\w-]+(?:\.[\w-]+)+/gu, " ");
  const names = new Set(intent.toLowerCase().match(/[a-z0-9_-]+/gu));
  const selected = new Set<CapabilityGroup>();
  if (/https?:\/\//iu.test(text)) selected.add("web");
  if (/\.(?:mp4|mov|webm|mkv)\b/iu.test(text)) selected.add("video");
  for (const group of groups) {
    const definition = CAPABILITY_TOOL_GROUPS[group];
    if (
      definition.terms.test(intent) ||
      definition.names.some((name) => names.has(name.toLowerCase()))
    )
      selected.add(group);
  }
  for (const name of contextTools) {
    const group = capabilityGroupOf(name);
    if (group) selected.add(group);
  }
  return selected;
}
