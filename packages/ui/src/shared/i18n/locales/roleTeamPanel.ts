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
    "安装 10 个研发专业角色或从 Codex 导入，即可自动分工与点名委派。",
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
  "settings.subagents.roleTeam.installPresets": "安装 10 个专业角色预设",
  "settings.subagents.roleTeam.installingPresets": "正在安装预设…",
  "settings.subagents.roleTeam.presetsInstalled":
    "已安装 {installed} 个专业角色（跳过已存在 {skipped} 个）。",
  "settings.subagents.roleTeam.presetsAllExist": "10 个专业角色均已存在，未覆盖现有配置。",
  "settings.subagents.roleTeam.importCodex": "从 Codex 导入角色",
  "settings.subagents.roleTeam.importingCodex": "正在从 Codex 导入…",
  "settings.subagents.roleTeam.codexFoundCount": "发现 Codex 角色 {count} 个",
  "settings.subagents.roleTeam.codexNotFound": "未在 ~/.codex/agents 目录发现可导入的角色 TOML。",
  "settings.subagents.roleTeam.codexImported":
    "已从 Codex 导入 {imported} 个角色（跳过已存在 {skipped} 个）。",
  "settings.subagents.roleTeam.codexAllExist": "Codex 角色均已存在于本地，未覆盖现有配置。",
  "settings.subagents.roleTeam.presetsDialogTitle": "选择要安装的研发专业角色",
  "settings.subagents.roleTeam.presetsDialogDescription":
    "默认动态继承当前会话模型与思考深度，不修改现有模型提示词绑定；分析与审查类角色自动启用只读保护。",
  "settings.subagents.roleTeam.installSelected": "安装所选（{count}）",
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
    "Install the 10 engineering role presets or import from Codex to enable auto-delegation and @mentions.",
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
  "settings.subagents.roleTeam.installPresets": "Install 10 engineering role presets",
  "settings.subagents.roleTeam.installingPresets": "Installing presets…",
  "settings.subagents.roleTeam.presetsInstalled":
    "Installed {installed} specialist roles ({skipped} existing skipped).",
  "settings.subagents.roleTeam.presetsAllExist":
    "All 10 specialist roles already exist; existing files were kept.",
  "settings.subagents.roleTeam.importCodex": "Import from Codex",
  "settings.subagents.roleTeam.importingCodex": "Importing from Codex…",
  "settings.subagents.roleTeam.codexFoundCount": "{count} Codex roles detected",
  "settings.subagents.roleTeam.codexNotFound":
    "No importable role TOML files found in ~/.codex/agents.",
  "settings.subagents.roleTeam.codexImported":
    "Imported {imported} roles from Codex ({skipped} existing skipped).",
  "settings.subagents.roleTeam.codexAllExist":
    "All Codex roles already exist locally; existing files were kept.",
  "settings.subagents.roleTeam.presetsDialogTitle": "Select engineering role presets to install",
  "settings.subagents.roleTeam.presetsDialogDescription":
    "Roles inherit the current session model and reasoning level without changing model prompts. Analysis and review roles enable read-only tool protection by default.",
  "settings.subagents.roleTeam.installSelected": "Install selected ({count})",
  "settings.subagents.roleTeam.selectAll": "Select all",
  "settings.subagents.roleTeam.alreadyInstalled": "Installed",
  "settings.subagents.roleTeam.readOnlyBadge": "Read-only",
  "settings.subagents.nameValidationUnderscore":
    "Name must be 2–50 letters, numbers, hyphens (-), or underscores (_).",
};
