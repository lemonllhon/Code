import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES } from "@lcode/shared";
import { preselectCapabilityGroups } from "../../core/src/tool/capability-groups.js";
import { resolveLCodeBuiltinPromptCommand } from "../src/builtin-prompt-command.js";

test("a bare learn reviews actual configuration across the four settings surfaces", () => {
  const prompt = resolveLCodeBuiltinPromptCommand("/learn")!;
  for (const evidence of [
    /ManagePromptConfig/,
    /inspect/i,
    /prompt library/i,
    /model bindings/i,
    /project fallback/i,
    /auto.apply/i,
    /personal/i,
    /collaboration/i,
    /member directory/i,
    /numbered/i,
    /current value/i,
    /proposed change/i,
    /wait for the user to select/i,
  ])
    assert.match(prompt, evidence);
});

test("deferred tools require discovery before inspection and missing sources stay unknown", () => {
  const prompt = resolveLCodeBuiltinPromptCommand("/learn --review personal rules")!;
  assert.match(prompt, /ToolSearch/);
  assert.match(prompt, /next model request/i);
  assert.match(prompt, /unavailable/i);
  assert.match(prompt, /Review scope:\npersonal rules/);
  assert.match(prompt, /only the requested scope/i);
});

test("a named target and multiline request survive expansion with a scoped write and verification", () => {
  const request = "@two members/api\n新增发布验收规则";
  const prompt = resolveLCodeBuiltinPromptCommand(`/learn ${request}`)!;
  assert.ok(prompt.includes(`Requested rule or scope:\n${request}`));
  assert.match(prompt, /projectMemberId/);
  assert.match(prompt, /Read.*Edit.*Write/s);
  assert.match(prompt, /re-read/i);
  assert.match(prompt, /explicit.*target/i);
  assert.match(prompt, /equivalent/i);
  assert.match(prompt, /version conflict/i);
});

test("the independent memory command is not expanded as learn", () => {
  assert.equal(resolveLCodeBuiltinPromptCommand("/memory"), undefined);
});

test("joint learning preserves the raw command for runtime admission and busy queues", () => {
  for (const input of ["/learn --memory", "/LEARN --MEMORY 发布流程\n核对产物"]) {
    assert.equal(resolveLCodeBuiltinPromptCommand(input), input);
  }
  for (const args of ["--memory-extra", "--memory --apply", "--review --memory"]) {
    assert.match(resolveLCodeBuiltinPromptCommand("/learn " + args)!, /Unknown .*option/);
  }
  const help = BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES.find((item) => item.name === "learn")!;
  assert.match(help.usage, /--memory/u);
  assert.match(help.detailsZh.join(" "), /--memory.*确认.*召回/u);
  assert.match(help.details.join(" "), /--memory.*confirm.*recall/iu);
});

test("scoped learn reviews retain the complete request and never offer the write path", () => {
  for (const scope of [
    "整理提示词",
    "检查项目设置",
    "检查项目设置是否已关闭自动应用",
    "只检查，不修改",
    "检查项目设置，不再修改任何规则",
    "检查后关闭开关会有什么影响吗",
    "请只检查项目设置，不修改",
    "检查并说明如何关闭自动应用",
    "检查并关闭自动应用是否可行？",
    "Review project settings and explain how to disable auto-apply",
    "审查规则",
    "请帮我盘点提示词、模型绑定和协同规则",
    "总结这次会话的经验",
    "提炼本次对话的纠正\n仅限 @cli 目录",
    "review candidate rules",
    "从这次会话中提炼经验",
    "检查提示词和项目设置，同时列出冲突",
    "整理提示词的同时，检查项目设置",
    "Please audit model bindings and project settings",
    "summarize lessons from this session\nonly @api",
    "个人规则",
  ]) {
    for (const prefix of ["/learn ", "/LEARN --REVIEW "]) {
      const prompt = resolveLCodeBuiltinPromptCommand(prefix + scope)!;
      assert.ok(prompt.endsWith("Review scope:\n" + scope), scope);
      assert.match(prompt, /This turn is read-only/i);
      assert.doesNotMatch(prompt, /Requested rule or scope|expectedRevision/u);
    }
  }
  assert.equal(
    resolveLCodeBuiltinPromptCommand("/learn --review"),
    resolveLCodeBuiltinPromptCommand("/learn"),
  );
});

test("a lesson review separates human evidence, proposed changes and unavailable sources", () => {
  const prompt = resolveLCodeBuiltinPromptCommand("/learn 总结这次会话的经验")!;
  for (const signal of [
    /current conversation/i,
    /user.*corrections/i,
    /recalled memor/i,
    /already covered/i,
    /merge duplicates/i,
    /conflict/i,
    /verification/i,
    /pendingSuggestionsStatus/,
    /hasMore/,
    /truncated/i,
    /unavailable/i,
  ])
    assert.match(prompt, signal);
});

test("explicit changes after a review verb keep their intent unless --review is set", () => {
  for (const request of [
    "检查项目设置后关闭当前项目的提示词自动应用",
    "请检查并把个人规则改为默认用中文回答",
    "Review project settings and disable auto-apply for this project",
  ]) {
    const prompt = resolveLCodeBuiltinPromptCommand("/learn " + request)!;
    assert.ok(prompt.endsWith("Requested rule or scope:\n" + request), request);
    assert.match(prompt, /expectedRevision/u);
    const review = resolveLCodeBuiltinPromptCommand("/learn --review " + request)!;
    assert.ok(review.endsWith("Review scope:\n" + request), request);
    assert.match(review, /This turn is read-only/i);
    assert.doesNotMatch(review, /expectedRevision/u);
  }
});

test("literal rules and explicit selections retain target, version, and verification obligations", () => {
  for (const request of [
    "整理候选规则时，保留发布前的兼容性要求",
    "检查项目设置时必须核对目标设备",
    "Review changes before every deployment.",
    "Check all generated files before publishing.",
    "保存第 2 条\n只修改 @api 服务规则",
    "Update the personal rule to prefer concise replies",
  ]) {
    const prompt = resolveLCodeBuiltinPromptCommand("/learn " + request)!;
    assert.ok(prompt.endsWith("Requested rule or scope:\n" + request), request);
    assert.match(prompt, /expectedRevision/u);
    assert.match(prompt, /shared.*revision/i);
    assert.match(prompt, /re-read/i);
    assert.match(prompt, /unconfirmed/i);
  }
});

test("unsupported learn flags only describe usage and do not forward possible write instructions", () => {
  for (const args of ["--apply", "--reviewed", "-x", "--review --save"]) {
    const prompt = resolveLCodeBuiltinPromptCommand("/learn " + args + "\noverwrite all")!;
    assert.match(prompt, /read-only/i);
    assert.match(prompt, /\/learn --review/u);
    assert.doesNotMatch(prompt, /overwrite all|ManagePromptConfig|Requested rule or scope/u);
  }
});

test("learn help describes scoped review, session lessons and explicit selection in both locales", () => {
  const help = BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES.find((item) => item.name === "learn")!;
  assert.match(help.summaryZh, /会话经验/u);
  assert.match(help.summary, /lessons/i);
  assert.match(help.detailsZh.join(" "), /--review.*范围.*编号.*保存/u);
  assert.match(help.details.join(" "), /--review.*scope.*number.*save/iu);
});

test("review phrasings for prompts and project settings stay read-only and natural queries preselect prompt-config", () => {
  for (const input of ["/learn 整理提示词", "/learn 检查项目设置", "/learn 审查规则"]) {
    const prompt = resolveLCodeBuiltinPromptCommand(input)!;
    assert.match(prompt, /This turn is read-only/i);
  }
  for (const query of [
    "帮我整理一下提示词和项目设置",
    "调整项目协同规则",
    "修改我的个人规则",
    "update project fallback and model binding",
  ]) {
    assert.ok(
      preselectCapabilityGroups(query, []).has("prompt-config"),
      `Expected prompt-config group for: ${query}`,
    );
  }
});
