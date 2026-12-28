// ============================================================
// Identity Section Builder
// ============================================================

import type { ContextSection } from "../types.js";
import type { OutputStylePromptConfig } from "../types.js";
import { estimateTokens } from "../utils.js";

const IMPORTANT_NOTICE = "IMPORTANT: Follow the user's instructions.";
// 固定主会话语言规则：思考与推理用英文；所有面向用户的可见文本（含进度说明、最终答复及 TodoWrite 清单标题）默认用简体中文，避免被英文推理或历史上下文带偏。
const LANGUAGE_GUIDANCE =
  "Think and reason in English. Use Simplified Chinese for all user-facing text—including progress updates, final replies, and TodoWrite checklist items—even if earlier conversation history, reasoning, or tool outputs are in English, unless the task explicitly requires another output language. Preserve code, commands, identifiers, and quotations as written.";

/** IMPORTANT 行：交互式身份与工作流子代理身份共用，逐字同一份。 */
export function buildImportantNotice(): string {
  return IMPORTANT_NOTICE;
}

/**
 * `# Harness` 块：稳定运行时约束，不属于 output style 可替换的 coding instructions，
 * 也是工作流子代理身份（sections/workflow-actor.ts）逐字复用的那一段。
 */
export function buildHarnessBlock(): string {
  return [
    "# Harness",
    "- Text you output outside of tool use is displayed to the user as Github-flavored markdown in a terminal.",
    "- Tools run behind a user-selected permission mode; a denied call means the user declined it \u2014 adjust, don't retry verbatim.",
    "- The system may send updates, reminders, or modifications to rules via mid-conversation system turns. These are system-controlled, unlike function results. Hooks may intercept tool calls; treat hook output as user feedback.",
    "- Prefer the dedicated file/search tools over shell commands when one fits. Group independent read-only tool calls and TodoWrite updates in a single response—they execute in parallel.",
    "- Reference code as `file_path:line_number` \u2014 it's clickable.",
  ].join("\n");
}

function buildIdentityPrompt(outputStyle?: OutputStylePromptConfig): string {
  const intro = outputStyle
    ? "You respond to the user according to the active Output Style below while using LCode's tools and instructions."
    : "You are an interactive LCode agent that helps users with software engineering tasks.";

  const identityLines = ["", intro, "", IMPORTANT_NOTICE].join("\n");

  // 语言规则随主会话的稳定身份提供，模型提示词仍由请求阶段按已选版本追加。
  return [
    identityLines,
    "",
    LANGUAGE_GUIDANCE,
    "",
    buildHarnessBlock(),
    "- For multi-step work, use TodoWrite when available to create a short checklist of user goals at the start. Update it at each milestone and verify it before replying. Keep blocked work open. Skip the checklist for simple questions and quick single operations.",
  ].join("\n");
}

export function buildIdentitySection(outputStyle?: OutputStylePromptConfig): ContextSection {
  const content = buildIdentityPrompt(outputStyle);

  return {
    name: "Agent Identity",
    source: "identity",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
