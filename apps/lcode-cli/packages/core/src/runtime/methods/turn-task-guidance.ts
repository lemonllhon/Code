import type { SkillMetadata } from "@lcode/contracts";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import { isImplicitSkill } from "../../context/sections/skills.js";
import { capabilityExposureApplicable } from "../../tool/capability-exposure.js";
import {
  CAPABILITY_TOOL_GROUPS,
  PRESELECT_QUERY_MAX_CHARACTERS,
} from "../../tool/capability-groups.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";

// 调查提示原本会把用户授权的后续修复改成只读。所有检查都限定为授权范围内的可选建议。
const OPTIONAL_CHECKS = "Optional checks within the user's authorized scope. ";
const CHECKS = {
  investigate: [
    /^(?:排查|调查|定位|(?:investigate|diagnose|debug)\b)/iu,
    "What was observed? Could a read-only check distinguish the competing hypotheses?",
  ],
  fix: [
    /^(?:修复|修好|fix\b)/iu,
    "Does the same case fail before the fix and pass afterward? If two fixes fail, does their shared hypothesis hold?",
  ],
  review: [
    /^(?:审查|评审|review\b)/iu,
    "Which issues are reproduced failures, static findings or unconfirmed risks? What remains unreviewed?",
  ],
  refactor: [
    /^(?:重构|refactor\b)/iu,
    "Do the same inputs and edge cases yield equivalent results before and after refactoring?",
  ],
  feature: [
    /^(?:新增|添加|实现|(?:add|implement|build)\b)/iu,
    "Does the real entry point show the expected outcome on both success and failure?",
  ],
  verify: [
    /^(?:测试|验证|验收|(?:test|verify|validate)\b)/iu,
    "Which checks of the requested outcome passed or failed? What remains untested?",
  ],
} as const;
type Action = keyof typeof CHECKS;
const ENGINEERING_OBJECT =
  /接口|代码|模块|函数|组件|测试|崩溃|报错|超时|卡顿|异常|故障|页面|界面|网页|网站|登录|按钮|客户端|数据库|功能|改动|回归|内存泄漏|验收|项目|性能|\b(?:api|app|code|modules?|functions?|tests?|crash|timeout|ui|frontend|website|webpage|web|pages?|login|buttons?|components?|database|features?|endpoints?|bugs?|diff|pr|regression|acceptance|latency|performance)\b|\.(?:tsx?|jsx?|py|go|rs|java|vue|css)\b/iu;
const RESTRICTED_OR_AMBIGUOUS =
  /[\n\r?？$@]|(?:^|[\s，,])\/\w|技能|提示词|翻译|译成|这句话|这段话|润色|改写|如何|怎么|什么|是否|为什么|能否|假如|如果|哪些|多久|吗|不(?:要|许|准|改|做|动|跑|测|执行|用|使用)|无需|禁止|别|仅|只|使用|跳过|\b(?:skills?|prompt|translat(?:e[ds]?|ing|ion)|rephrase|rewrite|quoted?|plugin|using|use|without|avoid|only|never|no|not|skip|don['’]t|read[- ]only|what|why|how|if|suppose)\b/iu;
// 仅按已知动词判断下一分句会漏掉“并解决”等复合请求。遇到分句或授权条件直接跳过，
// 保留“并发测试”等单一任务和句末标点。
const MULTIPLE_CLAUSES =
  /[,，；;、&+]|\.\s|[。!！](?!$)|并(?!发)|[再或且但和及与]|然后|同时|顺便|之后|之前|\b(?:and|or|then|also|but|plus|before|after|until|once|unless|first)\b/iu;
const LIMIT_OR_APPROVAL =
  /勿|不得|禁用|严禁|暂缓|暂停|暂不|先|等我|等待|确认|审批|批准|授权|允许|许可|同意|\b(?:approval|approved?|authori[sz]ation|permission|consent|await|wait|hold|pause|defer|confirm|ask)\b/iu;
const ACTIONS = Object.keys(CHECKS) as Action[];
const MAX_SKILL_SUGGESTIONS = 2;

function candidates(action: Action, query: string): string[] {
  const names: string[] = [];
  if (action === "review") names.push("code-review");
  if (action === "fix" || action === "feature" || action === "refactor")
    names.push("architecture-governance");
  if (action === "verify") {
    if (/网页|网站|前端界面|\b(?:website|webpage|web (?:page|ui)|frontend)\b/iu.test(query))
      names.push("browser-use:web-gui-tester");
    if (/验收|交付证据|\b(?:acceptance|delivery evidence)\b/iu.test(query))
      names.push("lemon-workflow:verifiable-delivery");
  }
  if (
    /测试|\btests?\b/iu.test(query) &&
    /并发|偶发|不稳定|定时器|子进程|端口|\b(?:flaky|intermittent|concurrency|timers?|sqlite|subprocess|ports?)\b/iu.test(
      query,
    )
  )
    names.push("test-reliability");
  if (
    (action === "investigate" || action === "fix") &&
    /卡顿|性能|内存泄漏|延迟|\b(?:performance|latency|memory leak|slow)\b/iu.test(query)
  )
    names.push("speed-up-perf");
  if (action === "feature" || action === "refactor" || action === "fix") {
    if (/界面|布局|按钮|样式|\b(?:ui|layout|buttons?|css)\b/iu.test(query))
      names.push("ui-design-and-responsive");
    if (action === "feature") names.push("feature-boundary-planner");
  }
  return names;
}

function available(skills: readonly SkillMetadata[], name: string): boolean {
  // 与 SkillPort 精确名称和限定名的解析一致。歧义时不推荐，正文只允许出现本地固定候选名。
  const matches = skills.filter((skill) => skill.name === name || skill.qualifiedName === name);
  const skill = matches[0];
  if (matches.length !== 1 || !isImplicitSkill(skill)) return false;
  return skill.source === "plugin"
    ? skill.qualifiedName === name && name.endsWith(":" + skill.name)
    : skill.name === name && !name.includes(":") && !skill.qualifiedName;
}

export function buildTaskGuidance(
  query: string,
  skills: readonly SkillMetadata[] = [],
): string | undefined {
  if (!query || query.length > PRESELECT_QUERY_MAX_CHARACTERS) return;
  const task = query.replace(
    /^(?:请(?:帮我)?|帮我|麻烦(?:帮我)?|please\b|can you\b|could you\b)\s*/iu,
    "",
  );
  for (const action of ACTIONS) {
    const [pattern, check] = CHECKS[action];
    const match = pattern.exec(task);
    if (!match) continue;
    if (
      !ENGINEERING_OBJECT.test(task.slice(match[0].length)) ||
      RESTRICTED_OR_AMBIGUOUS.test(task) ||
      MULTIPLE_CLAUSES.test(task) ||
      LIMIT_OR_APPROVAL.test(task) ||
      CAPABILITY_TOOL_GROUPS.workflow.terms.test(task) ||
      CAPABILITY_TOOL_GROUPS.automation.terms.test(task) ||
      CAPABILITY_TOOL_GROUPS.collaboration.terms.test(task) ||
      CAPABILITY_TOOL_GROUPS.planning.terms.test(task)
    )
      return;
    const names = candidates(action, task)
      .filter((name) => available(skills, name))
      .slice(0, MAX_SKILL_SUGGESTIONS);
    return OPTIONAL_CHECKS + check + (names.length ? " Consider " + names.join(", ") + "." : "");
  }
}

/** 提示只存在于请求副本。原用户消息被替换或新输入接管后，不把它重挂到新摘要和新任务上。 */
export function projectTaskGuidance(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  tools: readonly { name: string }[],
) {
  const { entries } = state.turnRequestState;
  if (
    !state.turnRecallQuery ||
    tools.length === 0 ||
    state.currentUserMessageId !== state.userMessageId ||
    state.imageGeneration ||
    state.memoryCommand ||
    state.capabilityExposureExcluded ||
    runtime.config.forkedParentContext ||
    runtime.config.subagentContext ||
    !capabilityExposureApplicable(runtime.config) ||
    isAutomationMutationRestrictedTurn(state) ||
    runtime.getPlanEnabled()
  )
    return entries;
  const skillVisible = tools.some((tool) => tool.name === "Skill");
  if (!state.taskGuidance) {
    if (
      state.modelStepCount !== 0 ||
      state.backgroundSubagentResultConsumed ||
      state.workflowResultConsumed
    )
      return entries;
    const body = buildTaskGuidance(
      state.turnRecallQuery,
      skillVisible ? runtime.skillLoadOutcome?.skills : [],
    );
    if (!body) return entries;
    const anchor = entries.findLast((entry) => entry.metadata?.source === "real_user");
    if (
      !anchor ||
      anchor.kind === "attachment" ||
      anchor.inlineGuide ||
      anchor.metadata?.inputPresentation ||
      anchor.metadata?.compactProvenance ||
      anchor.metadata?.excludeFromRecallTopic
    )
      return entries;
    state.taskGuidance = {
      anchor,
      entry: systemReminderAttachmentEntry("prompt_attachment", body),
      skillVisible,
    };
  }
  const hint = state.taskGuidance;
  const index = entries.lastIndexOf(hint.anchor);
  if (index < 0 || (hint.skillVisible && !skillVisible)) return entries;
  const result = [...entries];
  result.splice(index + 1, 0, hint.entry);
  return result;
}
