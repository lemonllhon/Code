export const roleTeamPanelZhCN: Record<string, string> = {
  "chat.statusPanel.roles": "角色",
  "chat.statusPanel.standbyRoles": "待命角色",
  "chat.statusPanel.autoDelegation": "自动分工",
  "chat.statusPanel.autoDelegationOn": "已开启自动分工",
  "chat.statusPanel.autoDelegationOff": "已关闭自动分工（单智能体）",
  "chat.statusPanel.autoDelegationHintOn":
    "开启时，多模块可并行任务会自动委派给匹配的专业角色，默认继承当前模型与思考深度。",
  "chat.statusPanel.autoDelegationHintOff":
    "关闭时，默认由主智能体直接完成，除非你在对话中显式 @角色名 或要求多智能体协作。",
  "chat.statusPanel.roleReadOnly": "只读",
  "chat.statusPanel.rolesReadyMini": "{count} 角色就绪",
  "chat.statusPanel.rolesReadyAutoMini": "{count} 角色 · 自动分工",
  "chat.statusPanel.rolesEmptyHint":
    "在设置中启用内置研发专业角色、创建自定义角色或从 Codex 导入，即可开启自动分工与点名委派。",
  "chat.statusPanel.configureRoles": "配置专业角色",
  "chat.statusPanel.manageRoles": "管理角色",
  "chat.statusPanel.mentionRoleAria": "点名委派角色 {name}",
  "chat.statusPanel.showMoreRoles": "展开其余 {count} 个角色",
  "chat.statusPanel.showLessRoles": "收起角色列表",
  "chat.executionCard.todoSummary": "待办 {completed}/{total}",
  "settings.subagents.roleTeam.title": "多角色自动分工",
  "settings.subagents.roleTeam.description":
    "开启后，遇到可并行拆分的多模块任务时，主智能体会按已启用的专业角色自动分工，默认继承当前会话的模型与推理强度。",
  "settings.subagents.roleTeam.autoDelegationToggle": "自动按专业角色分工",
  "settings.subagents.roleTeam.installPresets": "导出可编辑副本（10 角色）",
  "settings.subagents.roleTeam.installingPresets": "正在导出角色副本…",
  "settings.subagents.roleTeam.presetsInstalled":
    "已导出 {installed} 个可编辑专业角色副本（跳过已存在 {skipped} 个）。",
  "settings.subagents.roleTeam.presetsAllExist": "10 个专业角色副本均已存在，未覆盖现有配置。",
  "settings.subagents.roleTeam.importCodex": "从 Codex 导入角色",
  "settings.subagents.roleTeam.importingCodex": "正在从 Codex 导入…",
  "settings.subagents.roleTeam.codexFoundCount": "发现 Codex 角色 {count} 个",
  "settings.subagents.roleTeam.codexNotFound": "未在 ~/.codex/agents 目录发现可导入的角色 TOML。",
  "settings.subagents.roleTeam.codexImported":
    "已从 Codex 导入 {imported} 个角色（跳过已存在 {skipped} 个）。",
  "settings.subagents.roleTeam.codexAllExist": "Codex 角色均已存在于本地，未覆盖现有配置。",
  "settings.subagents.roleTeam.presetsDialogTitle": "导出内置专业角色为可编辑副本",
  "settings.subagents.roleTeam.presetsDialogDescription":
    "10 个增强版研发专业角色已内置开箱可用；导出到当前作用域后会生成独立 .md 文件并覆盖同名内置角色，方便按团队习惯自由改写提示词。",
  "settings.subagents.roleTeam.installSelected": "导出所选（{count}）",
  "settings.subagents.roleTeam.selectAll": "全选",
  "settings.subagents.roleTeam.alreadyInstalled": "已存在",
  "settings.subagents.roleTeam.readOnlyBadge": "只读保护",
  "settings.subagents.nameValidationUnderscore":
    "名称需为 2–50 位字母、数字、连字符（-）或下划线（_）。",
};

export const roleTeamPanelEnUS: Record<string, string> = {
  "chat.statusPanel.roles": "Roles",
  "chat.statusPanel.standbyRoles": "Standby roles",
  "chat.statusPanel.autoDelegation": "Auto delegate",
  "chat.statusPanel.autoDelegationOn": "Auto delegation enabled",
  "chat.statusPanel.autoDelegationOff": "Auto delegation off (single-agent)",
  "chat.statusPanel.autoDelegationHintOn":
    "When on, multi-part parallelizable tasks are automatically delegated to matching specialist roles, inheriting the current session model and reasoning level.",
  "chat.statusPanel.autoDelegationHintOff":
    "When off, the main agent handles tasks directly unless you explicitly @mention a role or request multi-agent collaboration.",
  "chat.statusPanel.roleReadOnly": "Read-only",
  "chat.statusPanel.rolesReadyMini": "{count} roles ready",
  "chat.statusPanel.rolesReadyAutoMini": "{count} roles · Auto",
  "chat.statusPanel.rolesEmptyHint":
    "Enable built-in engineering roles, create custom roles, or import from Codex to use auto-delegation and @mentions.",
  "chat.statusPanel.configureRoles": "Set up specialist roles",
  "chat.statusPanel.manageRoles": "Manage roles",
  "chat.statusPanel.mentionRoleAria": "Mention role {name}",
  "chat.statusPanel.showMoreRoles": "Show {count} more roles",
  "chat.statusPanel.showLessRoles": "Show fewer roles",
  "chat.executionCard.todoSummary": "Todos {completed}/{total}",
  "settings.subagents.roleTeam.title": "Multi-role auto delegation",
  "settings.subagents.roleTeam.description":
    "When enabled, the main agent splits parallelizable multi-module work across enabled specialist roles while inheriting the current session model and reasoning level.",
  "settings.subagents.roleTeam.autoDelegationToggle": "Auto-delegate to specialist roles",
  "settings.subagents.roleTeam.installPresets": "Export editable copies (10 roles)",
  "settings.subagents.roleTeam.installingPresets": "Exporting copies…",
  "settings.subagents.roleTeam.presetsInstalled":
    "Exported {installed} editable role copies ({skipped} existing skipped).",
  "settings.subagents.roleTeam.presetsAllExist":
    "All 10 role copies already exist; existing files were kept.",
  "settings.subagents.roleTeam.importCodex": "Import from Codex",
  "settings.subagents.roleTeam.importingCodex": "Importing from Codex…",
  "settings.subagents.roleTeam.codexFoundCount": "{count} Codex roles detected",
  "settings.subagents.roleTeam.codexNotFound":
    "No importable role TOML files found in ~/.codex/agents.",
  "settings.subagents.roleTeam.codexImported":
    "Imported {imported} roles from Codex ({skipped} existing skipped).",
  "settings.subagents.roleTeam.codexAllExist":
    "All Codex roles already exist locally; existing files were kept.",
  "settings.subagents.roleTeam.presetsDialogTitle":
    "Export built-in specialist roles for customization",
  "settings.subagents.roleTeam.presetsDialogDescription":
    "All 10 enhanced engineering roles are already built in. Exporting writes editable .md copies to the current scope that cleanly override the built-in defaults.",
  "settings.subagents.roleTeam.installSelected": "Export selected ({count})",
  "settings.subagents.roleTeam.selectAll": "Select all",
  "settings.subagents.roleTeam.alreadyInstalled": "Installed",
  "settings.subagents.roleTeam.readOnlyBadge": "Read-only",
  "settings.subagents.nameValidationUnderscore":
    "Name must be 2–50 letters, numbers, hyphens (-), or underscores (_).",
};
