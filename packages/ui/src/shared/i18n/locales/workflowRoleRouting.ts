export const workflowRoleRoutingZhCN: Record<string, string> = {
  "settings.subagents.group.workflowRoles": "工作流职责角色",
  "settings.subagents.workflowRoles.description":
    "为动态工作流（/workflow、/lemon）的 5 种职责角色指定全局默认模型；未指定时继承当前会话或运行级模型。",
  "settings.subagents.workflowRole.investigate.name": "调查（investigate）",
  "settings.subagents.workflowRole.investigate.description":
    "只读追踪调用链、数据流与状态所有者，收集精确文件行号证据。",
  "settings.subagents.workflowRole.plan.name": "规划（plan）",
  "settings.subagents.workflowRole.plan.description":
    "设计最小架构方案，划分单一状态所有者与互不重叠的并行写入范围。",
  "settings.subagents.workflowRole.implement.name": "实现（implement）",
  "settings.subagents.workflowRole.implement.description":
    "按最小根因改动原则编写代码并执行定向验证。",
  "settings.subagents.workflowRole.review.name": "审查（review）",
  "settings.subagents.workflowRole.review.description":
    "基于代码证据独立核查正确性、并发、边界与安全缺陷。",
  "settings.subagents.workflowRole.summarize.name": "总结（summarize）",
  "settings.subagents.workflowRole.summarize.description":
    "提炼面向最终交付的高信噪比结论，完整保留路径、命令与验证结果。",
  "chat.workflow.roleBadge.investigate": "调查",
  "chat.workflow.roleBadge.plan": "规划",
  "chat.workflow.roleBadge.implement": "实现",
  "chat.workflow.roleBadge.review": "审查",
  "chat.workflow.roleBadge.summarize": "总结",
  "chat.workflow.badge.readOnly": "只读",
  "chat.permission.workflow.actorModels.scriptBaseline": "脚本 · {model}",
  "chat.permission.workflow.actorModels.profileBaseline": "继承（{profile}）",
  "chat.toolCall.workflow.run.settings.actorOverrides.notice":
    "{count} 个子代理存在单独模型覆盖，优先级高于上方全局子代理模型。",
  "chat.toolCall.workflow.run.settings.actorOverrides.clear": "清除单独子代理模型覆盖",
  "workflows.hub.launch.subagentModel.label": "子代理模型",
  "workflows.hub.launch.subagentModel.inherit": "跟随项目会话默认模型",
  "workflows.hub.launch.error.model_unavailable": "所选子代理模型当前不可用，请更换模型后重试。",
};

export const workflowRoleRoutingEnUS: Record<string, string> = {
  "settings.subagents.group.workflowRoles": "Workflow roles",
  "settings.subagents.workflowRoles.description":
    "Assign global default models to the 5 dynamic-workflow roles (/workflow, /lemon). Unset roles inherit the run or session model.",
  "settings.subagents.workflowRole.investigate.name": "Investigate (investigate)",
  "settings.subagents.workflowRole.investigate.description":
    "Read-only tracing of call chains, data flow, and state ownership with exact file:line facts.",
  "settings.subagents.workflowRole.plan.name": "Plan (plan)",
  "settings.subagents.workflowRole.plan.description":
    "Design minimal architecture with single state owners and disjoint parallel writable paths.",
  "settings.subagents.workflowRole.implement.name": "Implement (implement)",
  "settings.subagents.workflowRole.implement.description":
    "Apply minimal root-cause code changes and run targeted verification checks.",
  "settings.subagents.workflowRole.review.name": "Review (review)",
  "settings.subagents.workflowRole.review.description":
    "Perform evidence-backed inspection for correctness, concurrency, boundary, and security defects.",
  "settings.subagents.workflowRole.summarize.name": "Summarize (summarize)",
  "settings.subagents.workflowRole.summarize.description":
    "Deliver concise, high-signal final summaries while preserving exact paths, commands, and caveats.",
  "chat.workflow.roleBadge.investigate": "Investigate",
  "chat.workflow.roleBadge.plan": "Plan",
  "chat.workflow.roleBadge.implement": "Implement",
  "chat.workflow.roleBadge.review": "Review",
  "chat.workflow.roleBadge.summarize": "Summarize",
  "chat.workflow.badge.readOnly": "Read-only",
  "chat.permission.workflow.actorModels.scriptBaseline": "Script · {model}",
  "chat.permission.workflow.actorModels.profileBaseline": "Inherit ({profile})",
  "chat.toolCall.workflow.run.settings.actorOverrides.notice":
    "{count, plural, one {# subagent has an individual model override} other {# subagents have individual model overrides}} that takes precedence over the run model.",
  "chat.toolCall.workflow.run.settings.actorOverrides.clear":
    "Clear individual subagent model overrides",
  "workflows.hub.launch.subagentModel.label": "Subagent model",
  "workflows.hub.launch.subagentModel.inherit": "Follow project session default",
  "workflows.hub.launch.error.model_unavailable":
    "The selected subagent model is unavailable. Choose another model and try again.",
};
