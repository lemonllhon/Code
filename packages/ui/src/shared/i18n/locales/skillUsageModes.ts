export const skillUsageModesZhCN = {
  "settings.skills.reset.label": "默认",
  "settings.skills.reset.user":
    "恢复用户范围内全部技能的默认使用模式，包括筛选隐藏的技能。保留分类。",
  "settings.skills.reset.workspace":
    "恢复当前项目全部技能的默认使用模式，包括筛选隐藏的技能。保留分类。",
  "settings.skills.reset.done": "已恢复 {count} 项技能的默认使用模式。",
  "settings.skills.reset.unchanged": "全部技能已是默认使用模式。",
  "settings.skills.reset.unavailable": "插件列表加载失败。请刷新后重试。",
  "settings.skills.reset.stale": "技能列表或使用模式已变化。请刷新后重试。",
  "settings.skills.reset.override": "项目设置覆盖了部分技能的使用模式。请检查项目配置后重试。",
  "settings.skills.reset.invalid": "技能配置格式有误。请修正后重试。",
  "settings.skills.reset.failed": "未能恢复默认使用模式。请刷新后重试。",
  "settings.skills.mode.label": "使用模式：{name}",
  "settings.skills.mode.auto": "自动使用",
  "settings.skills.mode.on-demand": "按需使用",
  "settings.skills.mode.manual": "仅手动",
  "settings.skills.mode.disabled": "停用",
  "settings.skills.mode.hint.auto": "列入默认技能目录，AI 可直接匹配任务。",
  "settings.skills.mode.hint.on-demand": "AI 搜索后可加载，也可手动引用。",
  "settings.skills.mode.hint.manual": "用 / 或 $ 指定，不参与 AI 检索。",
  "settings.skills.mode.hint.disabled": "不允许加载，从手动引用菜单隐藏。",
  "settings.skills.mode.help":
    "按需使用让 AI 在需要时搜索并加载技能，无需将技能说明放入默认提示词。新建技能和模式更改从下一轮对话生效。",
  "chat.toolCall.skill.searching": "正在搜索技能",
  "chat.toolCall.skill.search": "搜索技能",
  "chat.toolCall.skill.query": "关键词",
};

export const skillUsageModesEnUS = {
  "settings.skills.reset.label": "Defaults",
  "settings.skills.reset.user":
    "Restore default modes for all user skills, including filtered results. Categories stay the same.",
  "settings.skills.reset.workspace":
    "Restore default modes for all skills in this project, including filtered results. Categories stay the same.",
  "settings.skills.reset.done": "Restored default modes. Skills updated: {count}.",
  "settings.skills.reset.unchanged": "All skills already use their defaults.",
  "settings.skills.reset.unavailable": "Couldn’t load plugins. Refresh and try again.",
  "settings.skills.reset.stale": "Skills or modes have changed. Refresh and try again.",
  "settings.skills.reset.override":
    "Project settings override some skill modes. Check the project configuration and try again.",
  "settings.skills.reset.invalid": "Fix the invalid skill configuration and try again.",
  "settings.skills.reset.failed": "Couldn’t restore default modes. Refresh and try again.",
  "settings.skills.mode.label": "Usage mode: {name}",
  "settings.skills.mode.auto": "Automatic",
  "settings.skills.mode.on-demand": "On demand",
  "settings.skills.mode.manual": "Manual only",
  "settings.skills.mode.disabled": "Disabled",
  "settings.skills.mode.hint.auto": "AI can match tasks directly from the default skill list.",
  "settings.skills.mode.hint.on-demand":
    "AI can search and load it. You can also select it manually.",
  "settings.skills.mode.hint.manual": "Select with / or $. Hidden from AI search.",
  "settings.skills.mode.hint.disabled": "AI can’t load it. It’s hidden from the manual picker.",
  "settings.skills.mode.help":
    "On-demand skills stay out of the default prompt. AI can search for and load them as needed. New skills and mode changes apply on the next turn.",
  "chat.toolCall.skill.searching": "Searching skills",
  "chat.toolCall.skill.search": "Search skills",
  "chat.toolCall.skill.query": "Search terms",
};
