import assert from "node:assert/strict";
import test from "node:test";
import type { SkillMetadata } from "@lcode/contracts";
import { buildTaskGuidance } from "./turn-task-guidance.js";
const marker = "same case fail before";

test("related steps share one check but do not authorize unrelated work", () => {
  for (const task of [
    "定位并解决 API 故障",
    "调查并解决接口异常",
    "调查和处理 API 报错",
    "定位及修正接口故障",
    "Investigate and resolve this API crash",
    "Debug and repair this API timeout",
    "Diagnose & patch this login bug",
    "Debug + patch this API",
    "调查并修复登录接口",
    "先修复崩溃，再验证页面",
    "帮我修复登录报错并补测试",
    "登录页一直转圈，帮我修一下",
    "Fix the login bug and add regression tests",
    "The app crashes on login. Please fix it.",
    "排查接口超时，修好后跑回归测试",
  ]) {
    assert.ok(buildTaskGuidance(task)?.includes(marker), task);
  }
  for (const [task, check] of [
    ["这个按钮点了没反应", "hypotheses"],
    ["登录页一直转圈", "hypotheses"],
    ["The app crashes on login", "hypotheses"],
    ["帮我看看这个问题", "missing context"],
    ["帮我优化页面性能", "baseline"],
    ["Speed up the API", "baseline"],
    ["不对，登录页面还是报错", "correction"],
    ["这次登录问题没有修好", "correction"],
    ["上次修错了，登录按钮还是没反应", "correction"],
    ["给设置页面增加一个按钮", "real entry point"],
    ["Please fix the API then verify the response", marker],
    ["修复登录接口\n再验证页面", marker],
  ] as const)
    assert.ok(buildTaskGuidance(task)?.includes(check), task);
  for (const q of [
    "请把登录页一直转圈翻译成英文",
    "介绍一下这个按钮点了没反应的原因",
    "按钮点了没反应怎么办",
    "登录页一直转圈，先解释一下",
    "修复登录再发布",
    "排查崩溃并删除文件",
    "修复登录报错并补测试，等我确认",
    "修复登录报错并部署到生产",
    "先修复功能，验证前先问我",
    "修复接口后先别跑测试",
    "The login button is broken, do not edit",
    "Investigate and fix this API if approved",
    "Example: fix the API and verify it",
    "登录页一直转圈，不要修改",
    "帮我看看这个问题是不是配置导致的",
    "修复登录问题并新增支付",
    "优化文案",
    "不对，先别改登录页",
    "我想知道登录一直转圈的原因",
    "修复登录错误，先说方案",
    "排查登录超时并把代码发给我",
  ])
    assert.equal(buildTaskGuidance(q), undefined, q);
});

test("browser and desktop honor the loaded mode and only suggest their own operation", () => {
  for (const [query, name, qualifiedName, keyword] of [
    ["打开浏览器访问网页", "control-browser", "browser-use:control-browser", "browser"],
    ["打开记事本", "computer-use", "computer-use:computer-use", "desktop"],
    ["测试桌面应用", "computer-use", "computer-use:computer-use", "desktop"],
    ["排查会话投影错位", "session-projection", undefined, "session projection"],
    ["检查一下导出引用", "dep-refs", undefined, "export references"],
    ["新增工具定义", "agent-experience", undefined, "agent experience"],
    ["优化 React 组件渲染性能", "vercel-react-best-practices", undefined, "react"],
    ["测试网页", "web-gui-tester", "browser-use:web-gui-tester", "web testing"],
    ["优化页面性能", "speed-up-perf", undefined, "performance"],
  ] as const) {
    const skill = {
      source: qualifiedName ? "plugin" : "agents",
      name,
      qualifiedName,
    } as SkillMetadata;
    const manual = { ...skill, policy: { allowImplicitInvocation: false } };
    const demand = { ...manual, policy: { ...manual.policy, onDemand: true } };
    assert.ok(
      buildTaskGuidance(query, [skill])?.includes("Consider " + (qualifiedName ?? name) + "."),
      query,
    );
    const plain = buildTaskGuidance(query);
    assert.equal(buildTaskGuidance(query, [manual]), plain);
    assert.equal(buildTaskGuidance(query, [demand, manual]), plain);
    const guided = buildTaskGuidance(query, [demand])!;
    assert.ok(guided.includes("Search Skill for " + keyword + "."), query);
    assert.ok(!guided.includes(name));
    assert.match(guided, /^[ -~]{1,256}$/);
  }
  for (const task of [
    "查看导出引用说明",
    "打开项目",
    "打开文档",
    "浏览代码",
    "测试一下",
    "Test the theory",
    "修复登录并发布",
    "测试这条消息",
  ])
    assert.equal(buildTaskGuidance(task), undefined, task);
});
