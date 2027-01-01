import type { SkillMetadata } from "@lcode/contracts";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import { isImplicitSkill } from "../../context/sections/skills.js";
import { capabilityExposureApplicable } from "../../tool/capability-exposure.js";
import {
  taskIntent,
  desktopRequest,
  specialtyFor,
  type TaskIntent as Action,
} from "./turn-task-intent.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";

// 调查提示原本会把用户授权的后续修复改成只读。所有检查都限定为授权范围内的可选建议。
const OPTIONAL_CHECKS = "Optional checks within the user's authorized scope. ";
const CHECKS: Record<Action, string> = {
  investigate: "What was observed? Could a read-only check distinguish the competing hypotheses?",
  fix: "Does the same case fail before the fix and pass afterward? After two failed fixes, recheck the shared premise.",
  review:
    "Which issues are reproduced failures, static findings or unconfirmed risks? What remains unreviewed?",
  change:
    "Compare the target before and after the change. Verify that related cases outside the requested scope are unaffected.",
  refactor:
    "Do the same inputs and edge cases yield equivalent results before and after refactoring?",
  feature: "Does the real entry point show the expected outcome on both success and failure?",
  verify: "Which checks of the requested outcome passed or failed? What remains untested?",
  optimize:
    "Measure a baseline and compare the same workload. Check for regressions and separate estimates from measurements.",
  browser:
    "Identify the intended surface, observe its current state and verify the visible result. Respect tool permissions.",
  correct:
    "Check the correction against the original goal and evidence. What assumption failed? Can a regression check prevent a repeat?",
  clarify:
    "Check available evidence for the intended result and constraints. Ask about missing context before assuming a fix.",
};
const TOPICS = new Map([
  ["browser-use:control-browser", "browser"],
  ["computer-use:computer-use", "desktop"],
  ["browser-use:web-gui-tester", "web testing"],
  ["speed-up-perf", "performance"],
  ["session-projection", "session projection"],
  ["dep-refs", "export references"],
  ["agent-experience", "agent experience"],
  ["vercel-react-best-practices", "react"],
  ["lemon-workflow:verifiable-delivery", "acceptance"],
  ["test-reliability", "flaky tests"],
  ["code-review", "code review"],
]);
const MAX_SKILL_SUGGESTIONS = 2;

function candidates(action: Action, query: string): string[] {
  if (action === "clarify" || action === "correct") return [];
  if (action === "browser")
    return [desktopRequest(query) ? "computer-use:computer-use" : "browser-use:control-browser"];
  const names: string[] = [];
  if (action === "review") names.push("code-review");
  const editsCode =
    action === "change" || action === "fix" || action === "feature" || action === "refactor";
  if (editsCode) names.push("architecture-governance");
  const specialty = specialtyFor(query);
  if (specialty) names.push(specialty);
  if (action === "verify") {
    if (desktopRequest(query)) names.push("computer-use:computer-use");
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
    action === "optimize" ||
    ((action === "investigate" || action === "fix") &&
      /卡顿|性能|内存泄漏|延迟|\b(?:performance|latency|memory leak|slow)\b/iu.test(query))
  )
    names.push("speed-up-perf");
  if (editsCode) {
    if (/界面|布局|按钮|样式|\b(?:ui|layout|buttons?|css)\b/iu.test(query))
      names.push("ui-design-and-responsive");
    if (action === "feature") names.push("feature-boundary-planner");
  }
  return names;
}

function candidateSkill(skills: readonly SkillMetadata[], name: string): SkillMetadata | undefined {
  // 与 SkillPort 精确名称和限定名的解析一致。歧义时不推荐，正文只允许出现本地固定候选名。
  const matches = skills.filter((skill) => skill.name === name || skill.qualifiedName === name);
  const skill = matches[0];
  if (matches.length !== 1) return;
  const valid =
    skill.source === "plugin"
      ? skill.qualifiedName === name && name.endsWith(":" + skill.name)
      : skill.name === name && !name.includes(":") && !skill.qualifiedName;
  return valid ? skill : undefined;
}

export function buildTaskGuidance(
  query: string,
  skills: readonly SkillMetadata[] = [],
): string | undefined {
  const action = taskIntent(query);
  if (!action || action === "observe") return;
  return renderGuidance(query, action, skills);
}

function renderGuidance(query: string, action: Action, skills: readonly SkillMetadata[]) {
  const names: string[] = [];
  let topic: string | undefined;
  for (const name of candidates(action, query)) {
    const skill = candidateSkill(skills, name);
    if (!skill) continue;
    if (isImplicitSkill(skill)) names.push(name);
    else if (skill.policy?.onDemand) topic ??= TOPICS.get(name);
    if (names.length + Number(Boolean(topic)) >= MAX_SKILL_SUGGESTIONS) break;
  }
  const body =
    OPTIONAL_CHECKS + CHECKS[action] + (names.length ? " Consider " + names.join(", ") + "." : "");
  const search = topic ? " Search Skill for " + topic + "." : "";
  return body.length + search.length <= 256 ? body + search : body;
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
    // 保留已发送的任务提示前缀，否则有状态工具续接仍会因历史不匹配而重建。
    (state.todoReview?.checkpoint === "active" &&
      !state.model?.properties.requiresStableToolCatalog) ||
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
    const action = taskIntent(state.turnRecallQuery);
    if (!action) return entries;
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
    // 首步未识别表达不等于禁止后续核验。只绑定已准入的真实用户，等执行器确认写入后再提醒。
    if (action === "observe") {
      state.taskGuidance = { anchor, skillVisible: false };
      return entries;
    }
    const body = renderGuidance(
      state.turnRecallQuery,
      action,
      skillVisible ? (runtime.skillLoadOutcome?.skills ?? []) : [],
    );
    state.taskGuidance = {
      anchor,
      entry: systemReminderAttachmentEntry("prompt_attachment", body),
      skillVisible,
    };
  }
  const hint = state.taskGuidance;
  if (!hint.entry && !hint.feedback) return entries;
  const index = entries.lastIndexOf(hint.anchor);
  if (index < 0 || (hint.skillVisible && !skillVisible)) return entries;
  const result = [...entries];
  // 锚定整组工具回执之后，避免插入并行调用与回执之间，压缩丢掉的回执也不再携带提醒。
  if (hint.feedback) {
    for (let i = result.length - 1; i > index; i--) {
      const note = hint.feedback.byResult.get(result[i]);
      if (note) result.splice(i + 1, 0, note);
    }
  }
  if (hint.entry) result.splice(index + 1, 0, hint.entry);
  return result;
}
