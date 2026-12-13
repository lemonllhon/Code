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
  ["stop", /停止|终止|取消任务/],
  ["output", /输出|结果/],
  ["message", /消息|续聊|继续对话/],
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
  "prompt-config": {
    names: ["ManagePromptConfig"],
    // 覆盖自然语言下的提示词、模型绑定、项目设置、协同/组合规则与个人规则请求，避免多绕一轮 ToolSearch。
    terms:
      /\/learn\b|\bprompt[- ]?(?:config(?:uration)?|library|settings?|fallback|bindings?)\b|\bproject[- ]?(?:fallback|settings?)\b|\bmodel[- ]?bindings?\b|\b(?:combination|collaboration|personal)[- ]?rules?\b|\bauto[- ]?apply\b|提示词(?:配置|库|设置|绑定|分组|回退)?|项目设置|模型绑定|自动应用|回退提示词|协同规则|组合规则|个人规则/iu,
  },
  automation: {
    names: ["CronCreate", "CronList", "CronUpdate", "CronDelete"],
    // 收紧词边界，避免 ToolScheduler / scheduleTools / system-reminder 误激活定时任务组。
    terms:
      /\bcron\b|\bautomation\b|\bschedule\b|(?<![\w-])remind(?:er)?\b|定时|提醒|周期任务|每天|每周|每月/iu,
  },
  collaboration: {
    // 根因：Agent 归入延迟组后，普通复杂任务不含“协作/并行”等关键词时模型根本看不到 Agent 及其子代理目录。
    // 修复：Agent 回归常驻基础入口，collaboration 仅延迟后台任务与续聊后续控制工具。
    names: ["TaskOutput", "TaskStop", "SendMessage"],
    terms:
      /\bagents?\b|\bcollaborat\w*\b|\bdelegat\w*\b|\bsubagents?\b|\bparallel\b|\btask\s*(?:output|stop)\b|\bsend\s*message\b|协作|委派|子代理|子智能体|并行|分工|后台任务|任务输出|停止任务/iu,
  },
  planning: {
    names: ["EnterPlanMode", "ExitPlanMode"],
    terms: /\bplan(?:ning)?\b|(?<![/\\-])\bdesign\b(?![/\\-])|计划|方案|规划|设计/iu,
  },
  web: {
    names: ["WebFetch"],
    // 排除 packages/web 等路径段与 prefetch/fetchUser 等标识符，仅匹配显式网页/抓取意图与 URL。
    terms: /(?<![/\\-])\bweb\b(?![/\\-])|(?<![\w-])\bfetch\b(?![\w-])|https?:\/\/|网页|网站|链接/iu,
  },
  video: {
    names: ["VideoInspect"],
    terms: /(?<![/\\-])\bvideos?\b(?![/\\-])|视频|录像|录屏|\.(?:mp4|mov|webm|mkv)\b/iu,
  },
  repl: {
    names: ["mcp__node_repl__js", "js"],
    terms:
      /\brepl\b|\bjavascript\b|\bjs\b|(?<![/\\-])\bbrowsers?\b(?![/\\-])|\bcalculat\w*\b|\bspreadsheets?\b|浏览器|计算|统计|绘图|电子表格/iu,
  },
} as const satisfies Record<BuiltinCapabilityGroup, { names: readonly string[]; terms: RegExp }>;

const groups = Object.keys(CAPABILITY_TOOL_GROUPS) as BuiltinCapabilityGroup[];
const groupsByName = new Map<string, CapabilityGroup>(
  groups.flatMap((group) =>
    CAPABILITY_TOOL_GROUPS[group].names.map((name) => [name, group] as const),
  ),
);

// Agent 已提升为常驻基础入口，不再出现在延迟组 names 中；但同步/异步 Agent（及兼容别名 Task）
// 执行成功后会提示用 SendMessage 续聊或用 TaskOutput/TaskStop 控制，因此按成功上下文自动激活 collaboration 组。
const FOLLOW_UP_GROUPS_BY_TOOL: Readonly<Record<string, CapabilityGroup>> = {
  Agent: "collaboration",
  Task: "collaboration",
};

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
    const group = capabilityGroupOf(name) ?? FOLLOW_UP_GROUPS_BY_TOOL[name];
    if (group) selected.add(group);
  }
  return selected;
}
