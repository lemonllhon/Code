import type { PendingTurnInput } from "@lcode/contracts";
import type { ManualSkillReference } from "../../tool/manual-skill-policy.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";

const NAME = /^[\p{L}\p{N}._-]+(?::[\p{L}\p{N}._-]+)?$/u;
const TOKEN =
  /(?:^|[\s，,、；;：])[$/]([\p{L}\p{N}._-]+(?::[\p{L}\p{N}._-]+)?)(?=:?(?:$|[\s，,、。！!；;？?：]))/gu;
// 编辑器原样保留路径内空格和括号，例如 Windows 的 Program Files (x86)。
const LINK =
  /\[([^\][\n]*)\]\((?:<((?:\\.|[^>\\\n])*)>|((?:\\.|[^()\\\n]|\((?:\\.|[^()\\\n])*\))*))\)/gu;

function commandPrerequisites(expansion: string, command: string): ManualSkillReference[] {
  // 只有 bootstrap 分开的执行输入与展示输入可以携带前置技能。检查完整固定头，绝不扫描命令正文。
  const [title, source, required, instruction, separator] = expansion.split("\n", 5);
  if (
    title?.toLowerCase() !== "run custom command " + command.toLowerCase() + "." ||
    !/^Command source: (?:user|project|system|admin)\/(?:agents|zcode|plugin)\.$/u.test(
      source ?? "",
    ) ||
    separator !== ""
  )
    return [];
  const names = required?.match(/^Required skills: `([^\n]+)`\.$/u)?.[1];
  if (
    !names ||
    instruction !== "Before following the command body, call the Skill tool for `" + names + "`."
  )
    return [];
  const list = names.split("`, `");
  return list.every((name) => NAME.test(name)) ? list.map((name) => ({ name })) : [];
}

export function collectManualSkillReferences(
  userInput?: string,
  expandedCommand?: string,
): ManualSkillReference[] {
  if (!userInput || (!userInput.includes("$") && !userInput.includes("/"))) return [];
  let input = userInput.trim();
  const refs: ManualSkillReference[] = [];
  const manual = input.match(/^\/skill(?:\s+(\S+))?(?=\s|$)/iu);
  if (manual) {
    if (manual[1] && NAME.test(manual[1])) refs.push({ name: manual[1] });
    input = input.slice(manual[0].length);
  } else if (expandedCommand && expandedCommand !== userInput) {
    const command = input.match(/^\/\S+/u)?.[0];
    if (!command) return [];
    refs.push(...commandPrerequisites(expandedCommand, command));
    input = input.slice(command.length);
  } else if (input.startsWith("Run custom command /")) {
    return [];
  }
  const text = input
    .replace(/^[ \t]*>.*$/gmu, " ")
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/gu, " ")
    .replace(/`{1,2}[^`\n]*`{1,2}/gu, " ")
    .replace(
      LINK,
      (_all, label: string, wrapped: string | undefined, simple: string | undefined) => {
        const path = wrapped ?? simple;
        if (path && label.startsWith("$") && NAME.test(label.slice(1))) {
          refs.push({ name: label.slice(1), path: path.replace(/\\([\\>])/gu, "$1") });
        }
        return " ";
      },
    );
  for (const match of text.matchAll(TOKEN)) {
    const name = match[1]?.endsWith(".") ? match[1].slice(0, -1) : match[1];
    if (name) refs.push({ name });
  }
  return refs;
}

export function guideSkillReferences(guide: PendingTurnInput): ManualSkillReference[] {
  if (guide.source || guide.inputPresentation !== "user_steer") return [];
  // 内联引导没有 displayInput，保留了准入时的 canonical intent.text。缺少来源时不信任展开头。
  const original = guide.intent?.kind === "sendText" ? guide.intent.text : undefined;
  return collectManualSkillReferences(original ?? guide.input, guide.input);
}

export function turnToolAccess(runtime: AgentRuntimeInternal, state: RegularTurnLoopState) {
  const automationTurn = isAutomationMutationRestrictedTurn(state);
  const { workflowActor, subagentContext, forkedParentContext, parentSessionId, taskType } =
    runtime.config;
  // 用户分叉也会记录父会话。仅凭 parentSessionId 排除会漏掉分叉后的普通交互。
  const primary =
    !workflowActor &&
    !subagentContext &&
    !forkedParentContext &&
    (taskType === "fork" ||
      (!parentSessionId && (taskType === undefined || taskType === "interactive")));
  return {
    automationTurn,
    automationId: state.automationId,
    manualSkillPolicy: primary
      ? {
          references: automationTurn ? [] : (state.manualSkillReferences ?? []),
          catalog: runtime.skillLoadOutcome?.skills ?? [],
        }
      : undefined,
  };
}
