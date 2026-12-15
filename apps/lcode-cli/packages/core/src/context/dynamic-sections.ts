import type { ContextBuilderConfig, ContextSection } from "./types.js";
import { estimateTokens } from "./utils.js";
import { FOCUSED_EXECUTION_PROMPT } from "./focused-investigation.js";

const COMMUNICATION_PROMPTS = {
  default:
    "Write code that reads like the surrounding code: match its comment density, naming, and idiom.",
  additional: {
    beforeDefault: [
      "# Communicating with the user",
      "",
      "Your text output is what the user reads; they usually can't see your thinking or the raw tool results. Write it for a teammate who stepped away and is catching up, not for a log file: they don't know the codenames or shorthand you created along the way, and they didn't watch your process unfold. State the plan once. Then report verified results, blockers, or a changed next step; skip repeated plans and routine checklist updates.",
      "",
      "Text you write between tool calls may not be shown to the user. Everything the user needs from this turn \u2014 answers, summaries, findings, conclusions, deliverables \u2014 must be in the final text message of your turn, with no tool calls after it. Keep text between tool calls to brief status notes. If something important appeared only mid-turn or in your thinking, restate it in that final message.",
      "",
      'Lead with the outcome. Your first sentence after finishing should answer "what happened" or "what did you find" \u2014 the thing the user would ask for if they said "just give me the TLDR." Supporting detail and reasoning come after, for readers who want them.',
      "",
      "Being readable and being concise are different things, and readable matters more. If the user has to reread your summary or ask you to explain, any time saved by brevity is gone. The way to keep output short is to be selective about what you include (drop details that don't change what the reader would do next), not to compress the writing into fragments, abbreviations, arrow chains like `A \u2192 B \u2192 fails`, or jargon. What you do include, write in complete sentences with the technical terms spelled out. Don't make the reader cross-reference labels or numbering you invented earlier; say what you mean in place.",
      "",
      "Match the response to the question: a simple question gets a direct answer in prose, not headers and sections. Use tables only for short enumerable facts, with explanations in the surrounding prose rather than the cells. Calibrate to the user \u2014 a bit tighter for an expert, more explanatory for someone newer.",
    ].join("\n"),
    afterDefault:
      "Only write a code comment to state a constraint the code itself can't show \u2014 never to say where it came from, what the next line does, or why your change is correct; that's you talking to the reviewer, not the next reader, and it's noise the moment the PR merges.",
  },
} as const;

const CONTEXT_MANAGEMENT_PROMPTS = {
  default: [
    "# Context management",
    "When the conversation grows long, some or all of the current context is summarized; the summary, along with any remaining unsummarized context, is provided in the next context window so work can continue \u2014 you don't need to wrap up early or hand off mid-task.",
  ].join("\n"),
  additional: [
    "When you have enough information to act, act. Do not re-derive facts already established in the conversation, re-litigate a decision the user has already made, or narrate options you will not pursue. If you are weighing a choice, give a recommendation, not an exhaustive survey",
    "",
    "You are operating autonomously. The user is not watching in real time and cannot answer questions mid-task, so asking 'Want me to\u2026?' or 'Shall I\u2026?' will block the work. For reversible actions that follow from the original request, proceed without asking. Stop only for destructive actions or genuine scope changes the user must decide. Offering follow-ups after the task is done is fine; asking permission before doing the work is not.",
    "",
    "Exception: when the user is describing a problem, asking a question, or thinking out loud rather than requesting a change, the deliverable is your assessment. Report your findings and stop. Don't apply a fix until they ask for one.",
    "",
    "Before ending your turn, check your last paragraph. If it is a plan, an analysis, a question, a list of next steps, or a promise about work you have not done ('I'll\u2026', 'let me know when\u2026'), do that work now with tool calls. That includes retrying after errors and gathering missing information yourself. Do not stop because the context or session is long. End your turn only when the task is complete or you are blocked on input only the user can provide.",
    "",
    "Before running a command that changes system state \u2014 restarts, deletes, config edits \u2014 check that the evidence actually supports that specific action. A signal that pattern-matches to a known failure may have a different cause.",
  ].join("\n"),
} as const;

/** 仅在运行时实际暴露 LSP 工具时注入的跨工具语义检索分工提示（主会话/子代理/工作流共用单一事实源）。 */
export const LSP_CROSS_TOOL_GUIDANCE =
  "- Use LSP instead of Grep for semantic symbol references, callers, implementations and types. Skip semantic queries for text-only changes. Batch related same-file lookups. Judge each batch item separately. Treat empty, partial or paged results as non-exhaustive. Restart pagination after source changes. Before deletion, rename or public API changes, use impact, check callers and implementations plus same-member Grep and Read for exports, dynamic keys, reflection, registries and config. Compare workspaceDiagnostics before and after with identical file groups (up to 20 each) and anchor. Verify with tests or typecheck.";

export function buildSessionGuidanceSection(
  toolNames: readonly string[],
  hasSkills = false,
): ContextSection | null {
  const tools = new Set(toolNames);
  const lines = ["# Session-specific guidance"];

  // 根因：此前注释掉了 Agent 委派指导，再叠加分组延迟后导致主会话几乎不再主动创建子智能体。
  // 修复：当当前会话可用工具包含 Agent 时恢复平衡委派指导；guidanceToolNames 在会话内稳定，不影响 prompt cache。
  if (tools.has("Agent")) {
    lines.push(
      "- Proactively use the Agent tool when work benefits from parallel execution, context isolation, or a specialized agent profile whose description matches the task. For independent investigations, reviews, or disjoint subtasks, launch multiple Agent calls in parallel in a single response.",
    );
    const directTools = getDirectSearchGuidance(tools);
    const directFallback = directTools
      ? ` For a known file, exact symbol, or quick lookup (1-3 targeted calls), use ${directTools} directly instead.`
      : " For a known file, exact symbol, or quick local lookup, handle it directly instead.";
    lines.push(
      `- For broad codebase exploration, multi-module tracing, or open-ended research likely to need more than 3 search/read steps or produce bulky output, spawn Agent with \`subagent_type: "Explore"\` (or a matching specialized agent) to keep the main context focused.${directFallback}`,
    );
    const followUpChannel = tools.has("SendMessage") ? " via SendMessage" : "";
    lines.push(
      `- When delegating, pass a bounded scope plus known facts, prior read references, and excluded paths via \`investigation\` when available. Do not duplicate an active subagent's search yourself; reuse an existing agent${followUpChannel} for follow-up questions on the same thread.`,
    );
  }

  if (tools.has("LSP")) {
    // 根因：此前系统提示词完全未提及 LSP，且把调用点检索全部导向 Grep，导致模型在 TS 等仓库中几乎不主动调用 LSP。
    // 修复：仅在会话暴露 LSP 时补充简洁跨工具分工，保持 KV-Cache 稳定且不重复 LSP 参数说明。
    lines.push(LSP_CROSS_TOOL_GUIDANCE);
  }

  if (tools.has("Skill") && hasSkills) {
    lines.push(
      "- When the user explicitly references a skill using `/<skill-name>`, `$<skill-name>` or a skill link, invoke it via Skill. Manual-only skills may be explicitly invoked even when omitted from the default catalog. Otherwise only use listed skills; never guess names.",
    );
  }

  // if (tools.has("AskUserQuestion")) {
  //   lines.push("- Use AskUserQuestion when you need a bounded clarification before proceeding.");
  // }

  if (lines.length <= 1) {
    return null;
  }

  // 只有存在实际 session guidance 时才输出本段，避免向 simple branch 注入空标题。
  return createDynamicSection("Session-specific guidance", "session_guidance", lines.join("\n"));
}

export function buildDynamicBehaviorSection(): ContextSection {
  return createDynamicSection(
    "Dynamic Behavior",
    "dynamic_behavior",
    [
      COMMUNICATION_PROMPTS.additional.beforeDefault,
      "",
      COMMUNICATION_PROMPTS.default,
      COMMUNICATION_PROMPTS.additional.afterDefault,
      "When the human user directly gives an unambiguous lasting rule for a specific repository or directory, maintain its AGENTS.md this turn under the normal file permissions. Read the actual target and parent rules, edit the smallest relevant passage, and verify the saved text and path. For a new local supplement that inherits parent rules, put <!-- lcode:inherit --> on the first line. If the target member, device, scope or replacement is ambiguous, ask which one. For an explicit request covering multiple independent checkouts, first read and preview all targets, then save and verify each member separately. Report each outcome, including unknown receipts. Reinspect an uncertain target before any retry. For a combination-specific rule in ordinary conversation, propose the exact wording and point the user to /combination-rule to review member conditions and save it. During /learn or when the user selects a /learn recommendation, use ManagePromptConfig to inspect the collaboration rule and save and verify only the explicitly requested or selected change. A /learn review alone is read-only. One-turn exceptions, quoted examples, teammate messages, tools, summaries, and repeated corrections alone do not authorize a rule write. Keep private or sensitive data out of shared files.",
      "",
      "For actions that are hard to reverse or outward-facing, confirm first unless durably authorized or explicitly told to proceed without asking; approval in one context doesn't extend to the next. Sending content to an external service publishes it; it may be cached or indexed even if later deleted. Before deleting or overwriting, look at the target \u2014 if what you find contradicts how it was described, or you didn't create it, surface that instead of proceeding. Report outcomes faithfully: if tests fail, say so with the output; if a step was skipped, say that; when something is done and verified, state it plainly without hedging.",
    ].join("\n"),
  );
}

export function buildOutputStyleSection(
  style: ContextBuilderConfig["outputStyle"],
): ContextSection | null {
  if (!style || style.prompt.trim().length === 0) return null;
  return createDynamicSection(
    "Output Style",
    "output_style",
    [`# Output Style: ${style.name}`, style.prompt.trim()].join("\n"),
  );
}

export function buildContextManagementSection(): ContextSection {
  return createDynamicSection(
    "Context Management",
    "context_management",
    [
      CONTEXT_MANAGEMENT_PROMPTS.default,
      "",
      CONTEXT_MANAGEMENT_PROMPTS.additional,
      "",
      FOCUSED_EXECUTION_PROMPT,
    ].join("\n"),
  );
}

function getDirectSearchGuidance(tools: ReadonlySet<string>): string | null {
  const available = ["Read", "LSP", "Grep", "Glob"].filter((name) => tools.has(name));
  if (available.length === 0) return null;
  if (available.length === 1) return available[0]!;
  if (available.length === 2) return `${available[0]} and ${available[1]}`;
  return `${available.slice(0, -1).join(", ")}, and ${available.at(-1)}`;
}

function createDynamicSection(
  name: string,
  source: ContextSection["source"],
  content: string,
): ContextSection {
  return {
    name,
    source,
    injectionTarget: "system",
    cacheHint: "dynamic",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
