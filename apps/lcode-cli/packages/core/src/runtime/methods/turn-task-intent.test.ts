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

test("scoped changes cover natural word order, follow-ups and positive and negative controls", () => {
  const automatic = { name: "architecture-governance", source: "agents" } as SkillMetadata;
  const ui = { name: "ui-design-and-responsive", source: "agents" } as SkillMetadata;
  for (const request of [
    "把星河插件的 alpha-2.0-beta 模型给移除吧",
    "再过滤掉 alpha-2.0-beta-fast 模型，其他供应商以及星河的其他模型不受影响",
    "再帮我过滤掉 beta 模型，保留其他选项不变",
    "请把旧版登录按钮去掉",
    "从下拉列表里移除弃用的模型，其他模型保持不变",
    "把登录页面的图标换成新的",
    "菜单按钮的位置调整一下",
    "顺便处理一下路由配置",
    "调整一下客户端布局",
    "替换 API 的默认参数并补测试",
    "把模型列表里的旧选项隐藏起来",
    "Please remove the legacy model from the provider plugin",
    "Filter out the alpha model, leave other providers unchanged",
    "Replace the old UI button and run tests",
    "Rename the API parameter",
    "Change the default model",
    "把旧选项移除，不影响其他供应商",
    "顺便把旧按钮也去掉",
    "再顺便把旧选项去掉",
    "调整模型列表，保持其余配置不变",
    "过滤掉旧模型，其他插件的模型不受影响",
    "Remove the legacy model and keep all other models unchanged",
    "Please remove the beta model, leave everything else unchanged",
  ]) {
    const body = buildTaskGuidance(request, [automatic, ui]);
    assert.ok(body, request);
    assert.match(body, /unaffected/, request);
    assert.match(body, /Consider architecture-governance/);
    assert.match(body, /^[ -~]{1,256}$/);
    assert.doesNotMatch(body, /alpha|beta|星河/iu);
  }
  assert.match(
    buildTaskGuidance("把登录按钮去掉", [automatic, ui])!,
    /architecture-governance, ui-design-and-responsive/,
  );
  assert.doesNotMatch(
    buildTaskGuidance("把登录按钮去掉", [
      { ...automatic, policy: { allowImplicitInvocation: false } },
    ])!,
    /architecture-governance/,
  );
});

test("separate constraints and unrelated requests are never interpreted as a scoped change", () => {
  for (const query of [
    "模型被移除了",
    "这个模型已经被移除了",
    "我已把模型改为新版",
    "这类模型不该移除",
    "有没有把这个模型给移除",
    "能把这个模型移除么",
    "移除模型有何风险",
    "移除旧模型，其他模型也换成新模型并保持不变",
    "讨论把这个模型移除",
    "不把模型移除",
    "过滤模型会影响其他供应商么",
    "检查一下模型有没有被移除",
    "移除模型的风险",
    "移除模型要注意的事项",
    "移除模型后会发生啥",
    "过滤掉按钮的流程",
    "把模型改为新名称的步骤",
    "把插件移除吧，其他模型也要移除然后保持不变",
    "改动会不会影响登录接口",
    "Please explain this change to the API",
    "移除插件的风险有哪些",
    "请问移除模型会有什么影响",
    "模型移除了吗",
    "请解释怎么过滤掉一个模型",
    "移除旧模型前先等我同意",
    "再过滤掉旧模型，其他模型不受影响，但先不要改",
    "移除模型，其他接口也改成新版本",
    "去掉旧按钮并部署",
    "移除菜单和重构 API",
    "请勿移除模型",
    "先不移除模型",
    "暂时不要过滤掉模型",
    "先解释后修改模型",
    "帮我把电脑背景换成照片",
    "调整一下这段语气",
    "顺便处理一下",
    "把这句话翻译成英文：去掉按钮",
    "Review this plugin://other",
    "Remove the model if approved",
    "Remove the model, but do not edit anything",
    "Could you explain how to remove the plugin",
    "Tell me about replacing a model",
    "Remove this stain",
    "Filter the coffee",
    "Change the API and rewrite the email",
    "Replace the model and push it",
    "Update the model after my approval",
  ])
    assert.equal(buildTaskGuidance(query), undefined, query);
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
