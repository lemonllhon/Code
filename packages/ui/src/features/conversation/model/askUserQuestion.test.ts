import assert from "node:assert/strict";
import test from "node:test";
import {
  getAskUserQuestionAnswerText,
  normalizeAskUserQuestionInput,
  readAskUserQuestionAnswers,
} from "./askUserQuestion.js";

test("parses real CLI plain-text AskUserQuestion output from sess_01a2c6d6", () => {
  const question =
    "preflight 退出码 3：tool-index 已过期（8 天前生成）。是否批准运行刷新命令？（另：reqable-mcp 未安装，但本任务用 curl 即可，不需要 bootstrap 安装它）";
  const input = { questions: [{ question, options: [{ label: "批准刷新 tool-index" }] }] };
  const output = `User has answered your questions: "${question}"="批准刷新 tool-index". You can now continue with the user's answers in mind.`;

  const answers = readAskUserQuestionAnswers({ input, output });
  assert.deepEqual(answers, { [question]: "批准刷新 tool-index" });

  const normalized = normalizeAskUserQuestionInput(input);
  assert.equal(
    getAskUserQuestionAnswerText(normalized.questions[0]!, answers, "未提供回答"),
    "批准刷新 tool-index",
  );
});

test("parses questions containing unescaped double quotes", () => {
  const question = '"office 激活" 具体想做什么？不同方向处理方式完全不同，我需要先确认。';
  const input = { questions: [{ question, options: [{ label: "逆向分析激活机制" }] }] };
  const output = `User has answered your questions: "${question}"="逆向分析激活机制". You can now continue with the user's answers in mind.`;

  assert.deepEqual(readAskUserQuestionAnswers({ input, output }), {
    [question]: "逆向分析激活机制",
  });
});

test("parses multi-question output even when answers contain commas, quotes, or separator-like text", () => {
  const q1 = "目标环境？";
  const q2 = "补充说明？";
  const a1 = `staging, "${q2}"="not-the-separator"`;
  const a2 = '保持 "兼容" 模式，不要删旧字段';
  const input = {
    questions: [
      { question: q1, options: [{ label: "staging" }] },
      { question: q2, options: [{ label: "保持兼容" }] },
    ],
  };
  const output = `User has answered your questions: "${q1}"="${a1}", "${q2}"="${a2}". You can now continue with the user's answers in mind.`;

  assert.deepEqual(readAskUserQuestionAnswers({ input, output }), {
    [q1]: a1,
    [q2]: a2,
  });
});

test("parses partial skip output and keeps skipped questions unanswered", () => {
  const q1 = "要刷新索引吗？";
  const q2 = "要安装 MCP 吗？";
  const input = {
    questions: [
      { question: q1, options: [{ label: "是" }] },
      { question: q2, options: [{ label: "否" }] },
    ],
  };
  const output = `The user answered some questions and skipped 1. Provided answers: "${q1}"="是". Continue with the provided answers and use your best judgment for the unanswered questions; do not invent user preferences.`;

  const answers = readAskUserQuestionAnswers({ input, output });
  assert.deepEqual(answers, { [q1]: "是" });

  const normalized = normalizeAskUserQuestionInput(input);
  assert.equal(getAskUserQuestionAnswerText(normalized.questions[0]!, answers, "未提供回答"), "是");
  assert.equal(
    getAskUserQuestionAnswerText(normalized.questions[1]!, answers, "未提供回答"),
    "未提供回答",
  );
});

test("returns empty record for auto-continued unanswered output", () => {
  const question = "是否继续？";
  const input = { questions: [{ question, options: [{ label: "继续" }] }] };
  const output =
    "The user did not provide answers to these questions. Continue using your best judgment; do not treat this as a rejection or invent a user preference.";

  assert.deepEqual(readAskUserQuestionAnswers({ input, output }), {});
  assert.deepEqual(readAskUserQuestionAnswers({ output }), {});
});

test("strips optional selected preview and user notes annotations", () => {
  const q1 = "选择布局方案";
  const q2 = "选择主题";
  const input = {
    questions: [
      { question: q1, options: [{ label: "方案 A" }] },
      { question: q2, options: [{ label: "浅色" }] },
    ],
  };
  const output = `User has answered your questions: "${q1}"="方案 A" selected preview:\n+---+\n| A |\n+---+ user notes: 顶部留白紧凑一些, "${q2}"="浅色" user notes: 跟随系统 "auto". You can now continue with the user's answers in mind.`;

  assert.deepEqual(readAskUserQuestionAnswers({ input, output }), {
    [q1]: "方案 A",
    [q2]: "浅色",
  });
});

test("supports formatted text nested in raw.output, raw.rawOutput, and content blocks", () => {
  const question = "确认继续？";
  const input = { questions: [{ question, options: [{ label: "确认" }] }] };
  const text = `User has answered your questions: "${question}"="确认". You can now continue with the user's answers in mind.`;

  assert.deepEqual(
    readAskUserQuestionAnswers({ input, output: { content: [{ type: "text", text }] } }),
    {
      [question]: "确认",
    },
  );
  assert.deepEqual(readAskUserQuestionAnswers({ input, raw: { rawOutput: text } }), {
    [question]: "确认",
  });
  assert.deepEqual(readAskUserQuestionAnswers({ input, raw: { output: text } }), {
    [question]: "确认",
  });
  assert.deepEqual(readAskUserQuestionAnswers({ input, raw: { content: [{ text }] } }), {
    [question]: "确认",
  });
});

test("preserves existing JSON answer formats and rejects bare legacy ACP text", () => {
  const input = { question: "Choose", options: [{ label: "One" }, { label: "Two" }] };

  assert.deepEqual(
    readAskUserQuestionAnswers({ input, output: { type: "answered", selected: "One" } }),
    { Choose: "One" },
  );
  assert.deepEqual(
    readAskUserQuestionAnswers({ input, output: { type: "answered_custom", text: "Custom" } }),
    { Choose: "Custom" },
  );
  assert.deepEqual(readAskUserQuestionAnswers({ input, output: { answers: { Choose: "Two" } } }), {
    Choose: "Two",
  });
  assert.equal(readAskUserQuestionAnswers({ input, output: '"Choose"="One"' }), undefined);
  assert.equal(
    readAskUserQuestionAnswers({
      input,
      raw: { output: { content: [{ text: '"Choose"="One"' }] } },
    }),
    undefined,
  );
});
