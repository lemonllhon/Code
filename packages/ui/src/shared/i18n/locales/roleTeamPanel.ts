export const roleTeamPanelZhCN: Record<string, string> = {
  "chat.statusPanel.roles": "角色",
  "chat.statusPanel.standbyRoles": "待命角色",
  "chat.statusPanel.autoDelegation": "自动分工",
  "chat.statusPanel.autoDelegationHintOn":
    "开启时，多模块可并行任务会自动委派给匹配的专业角色，默认继承当前模型与思考深度。",
  "chat.statusPanel.autoDelegationHintOff":
    "关闭时，默认由主智能体直接完成，除非你在对话中显式 @角色名 或要求多智能体协作。",
  "chat.statusPanel.roleReadOnly": "只读",
  "chat.statusPanel.roleActive": "运行中",
  "chat.statusPanel.activeRolesBadge": "{count} 活跃",
  "chat.statusPanel.roleDragHint": "点击 @点名，鼠标拖动可调整位置",
  "chat.statusPanel.roleDragPausedHint": "点击 @点名（运行中暂不调整顺序）",
  "chat.statusPanel.roleTooltipWithDescription": "@{name} · {description}（{hint}）",
  "chat.statusPanel.roleTooltip": "@{name} · {hint}",
  "chat.statusPanel.rolesReadyMini": "{count} 角色就绪",
  "chat.statusPanel.rolesReadyAutoMini": "{count} 角色 · 自动分工",
  "chat.statusPanel.rolesLoadingHint": "正在加载专业角色…",
  "chat.statusPanel.rolesLoadErrorHint": "加载角色列表失败",
  "chat.statusPanel.rolesRetry": "重试",
  "chat.statusPanel.rolesEmptyHint":
    "在设置中启用内置研发专业角色或新建自定义角色，即可开启自动分工与点名委派。",
  "chat.statusPanel.configureRoles": "配置专业角色",
  "chat.statusPanel.manageRoles": "管理角色",
  "chat.statusPanel.mentionRoleAria": "点名委派角色 {name}",
  "chat.statusPanel.showMoreRoles": "展开其余 {count} 个角色",
  "chat.statusPanel.showLessRoles": "收起角色列表",
  "chat.executionCard.todoSummary": "待办 {completed}/{total}",
  "settings.subagents.roleTeam.title": "多角色自动分工",
  "settings.subagents.roleTeam.description":
    "内置 10 个研发专业角色开箱即用；开启后，遇到可并行拆分的多模块任务会自动分工，默认继承当前会话的模型与推理强度。",
  "settings.subagents.roleTeam.autoDelegationToggle": "自动按专业角色分工",
  "settings.subagents.roleTeam.importRoles": "导入角色",
  "settings.subagents.roleTeam.exportRoles": "导出角色",
  "settings.subagents.roleTeam.customizeBuiltIn": "自定义副本（覆写内置）",
  "settings.subagents.roleTeam.overridesBuiltIn": "已覆写内置",
  "settings.subagents.roleTeam.willOverrideBuiltIn": "将覆写内置",
  "settings.subagents.roleTeam.restoreBuiltIn": "恢复内置默认",
  "settings.subagents.roleTeam.restoreBuiltInConfirmTitle": "恢复内置角色默认配置？",
  "settings.subagents.roleTeam.restoreBuiltInConfirmDescription":
    "将删除自定义副本「{name}」，并自动回落为 LCode 内置增强版角色配置。",
  "settings.subagents.roleTeam.exportDialogTitle": "导出 LCode 角色",
  "settings.subagents.roleTeam.exportDialogDescription":
    "可将内置或自定义的 LCode 角色导出为可移植的 JSON 文件，用于备份或在其他设备/项目中导入。",
  "settings.subagents.roleTeam.exportSelected": "导出所选（{count}）",
  "settings.subagents.roleTeam.exportSuccess": "已导出 {count} 个 LCode 角色。",
  "settings.subagents.roleTeam.importDialogTitle": "导入 LCode 角色",
  "settings.subagents.roleTeam.importDialogDescription":
    "选择要导入到当前作用域的 LCode 角色（支持 LCode 导出的 .json 角色包或 .md 角色文件）。",
  "settings.subagents.roleTeam.importOverwriteExisting": "覆盖当前作用域已存在的同名角色",
  "settings.subagents.roleTeam.importSelected": "导入所选（{count}）",
  "settings.subagents.roleTeam.importSuccess":
    "已导入 {imported} 个角色（跳过已存在 {skipped} 个）。",
  "settings.subagents.roleTeam.importAllSkipped": "所选角色均已存在，未覆盖现有配置。",
  "settings.subagents.roleTeam.importParseFailed":
    "无法解析角色文件，请选择有效的 LCode 角色 .json 或 .md 文件。",
  "settings.subagents.roleTeam.importFileTooLarge": "角色文件过大（上限 2 MB）。",
  "settings.subagents.roleTeam.selectAll": "全选",
  "settings.subagents.roleTeam.alreadyInstalled": "已存在",
  "settings.subagents.roleTeam.readOnlyBadge": "只读保护",
  "settings.subagents.nameValidationUnderscore":
    "名称需为 2–50 位字母、数字、连字符（-）或下划线（_）。",
  "settings.subagents.form.model.default": "继承默认",
  "settings.subagents.model.resetDefault": "恢复默认",
  "settings.subagents.form.readOnlyLabel": "只读保护（Plan 模式）",
  "settings.subagents.form.readOnlyDescription":
    "禁止 Edit/Write/NotebookEdit/ApplyPatch，并在引擎层拦截写盘与破坏性 Shell 命令。",
  "settings.subagents.form.maxTurnsLabel": "最大轮次预算（可选）",
  "settings.subagents.form.maxTurnsPlaceholder": "留空使用默认（如 10–18）",
  "settings.subagents.form.maxTurnsError": "最大轮次需为 1–200 的整数。",
  "settings.subagents.form.nameDuplicateError": "当前作用域已存在同名角色。",
  "settings.subagents.form.nameReservedError": "该名称为核心内置保留名，不可使用。",
  "settings.subagents.form.discardChangesTitle": "放弃未保存的角色修改？",
  "settings.subagents.form.discardChangesDescription": "当前表单有尚未保存的更改，关闭后将丢失。",
  "settings.subagents.form.discardChangesConfirm": "放弃更改",
  "settings.subagents.tab.builtIn": "内置角色",
  "settings.subagents.tab.custom": "自定义",
  "settings.subagents.tab.plugin": "插件角色",
  "settings.subagents.tab.workflow": "工作流职责角色",
  "settings.subagents.createRoleAction": "新建角色",
  "settings.subagents.createRoleTitle": "新建自定义角色",
  "settings.subagents.createRoleDescription":
    "创建自定义专业角色；保存后出现在「自定义」中，可在对话内 @点名 并参与自动分工。",
  "settings.subagents.editRoleTitle": "编辑自定义角色",
  "settings.subagents.editRoleDescription": "更新自定义角色的名称、模型、工具权限和系统提示词。",
  "settings.subagents.customizeRoleTitle": "自定义内置角色副本",
  "settings.subagents.customizeRoleDescription":
    "基于内置角色创建可编辑副本；保存后覆盖同名内置配置，删除副本即可恢复内置版。",
  "settings.subagents.builtInGroup.specialists": "内置专业研发角色",
  "settings.subagents.builtInGroup.core": "基础通用代理",
  "settings.subagents.customEmptyTitle": "暂无自定义角色",
  "settings.subagents.customEmptyDescription":
    "内置的 {builtInCount} 个角色已开箱就绪；你可以点击「新建角色」、在内置列表中自定义副本，或「导入角色」。",
  "settings.subagents.workspaceEmptyTitle": "当前项目暂无工作区专属角色",
  "settings.subagents.workspaceEmptyDescription":
    "全局用户角色与内置角色在当前项目仍会自动生效；如需项目级专用规则，可在此新建或导入角色。",
};

export const roleTeamPanelEnUS: Record<string, string> = {
  "chat.statusPanel.roles": "Roles",
  "chat.statusPanel.standbyRoles": "Standby roles",
  "chat.statusPanel.autoDelegation": "Auto delegate",
  "chat.statusPanel.autoDelegationHintOn":
    "When on, multi-part parallelizable tasks are automatically delegated to matching specialist roles, inheriting the current session model and reasoning level.",
  "chat.statusPanel.autoDelegationHintOff":
    "When off, the main agent handles tasks directly unless you explicitly @mention a role or request multi-agent collaboration.",
  "chat.statusPanel.roleReadOnly": "Read-only",
  "chat.statusPanel.roleActive": "Active",
  "chat.statusPanel.activeRolesBadge": "{count} active",
  "chat.statusPanel.roleDragHint": "Click to @mention, drag with mouse to reorder",
  "chat.statusPanel.roleDragPausedHint": "Click to @mention (reordering paused while active)",
  "chat.statusPanel.roleTooltipWithDescription": "@{name} · {description} ({hint})",
  "chat.statusPanel.roleTooltip": "@{name} · {hint}",
  "chat.statusPanel.rolesReadyMini": "{count} roles ready",
  "chat.statusPanel.rolesReadyAutoMini": "{count} roles · Auto",
  "chat.statusPanel.rolesLoadingHint": "Loading specialist roles…",
  "chat.statusPanel.rolesLoadErrorHint": "Failed to load roles",
  "chat.statusPanel.rolesRetry": "Retry",
  "chat.statusPanel.rolesEmptyHint":
    "Enable built-in engineering roles or create custom roles in Settings to use auto-delegation and @mentions.",
  "chat.statusPanel.configureRoles": "Set up specialist roles",
  "chat.statusPanel.manageRoles": "Manage roles",
  "chat.statusPanel.mentionRoleAria": "Mention role {name}",
  "chat.statusPanel.showMoreRoles": "Show {count} more roles",
  "chat.statusPanel.showLessRoles": "Show fewer roles",
  "chat.executionCard.todoSummary": "Todos {completed}/{total}",
  "settings.subagents.roleTeam.title": "Multi-role auto delegation",
  "settings.subagents.roleTeam.description":
    "10 enhanced engineering roles are built in and ready to use. When enabled, parallelizable multi-module work is delegated while inheriting the current session model and reasoning level.",
  "settings.subagents.roleTeam.autoDelegationToggle": "Auto-delegate to specialist roles",
  "settings.subagents.roleTeam.importRoles": "Import roles",
  "settings.subagents.roleTeam.exportRoles": "Export roles",
  "settings.subagents.roleTeam.customizeBuiltIn": "Customize copy (override built-in)",
  "settings.subagents.roleTeam.overridesBuiltIn": "Overrides built-in",
  "settings.subagents.roleTeam.willOverrideBuiltIn": "Overrides built-in",
  "settings.subagents.roleTeam.restoreBuiltIn": "Restore built-in default",
  "settings.subagents.roleTeam.restoreBuiltInConfirmTitle": "Restore built-in role default?",
  "settings.subagents.roleTeam.restoreBuiltInConfirmDescription":
    'This deletes your custom copy "{name}" and restores the built-in enhanced role.',
  "settings.subagents.roleTeam.exportDialogTitle": "Export LCode roles",
  "settings.subagents.roleTeam.exportDialogDescription":
    "Export built-in or custom LCode roles to a portable JSON file for backup or sharing across devices and workspaces.",
  "settings.subagents.roleTeam.exportSelected": "Export selected ({count})",
  "settings.subagents.roleTeam.exportSuccess": "Exported {count} LCode roles.",
  "settings.subagents.roleTeam.importDialogTitle": "Import LCode roles",
  "settings.subagents.roleTeam.importDialogDescription":
    "Select roles to import into the current scope (supports LCode .json bundles or .md role files).",
  "settings.subagents.roleTeam.importOverwriteExisting":
    "Overwrite existing roles with the same name",
  "settings.subagents.roleTeam.importSelected": "Import selected ({count})",
  "settings.subagents.roleTeam.importSuccess":
    "Imported {imported} roles ({skipped} existing skipped).",
  "settings.subagents.roleTeam.importAllSkipped":
    "All selected roles already exist; existing files were kept.",
  "settings.subagents.roleTeam.importParseFailed":
    "Unable to parse role file. Select a valid LCode .json bundle or .md role file.",
  "settings.subagents.roleTeam.importFileTooLarge": "Role file is too large (2 MB limit).",
  "settings.subagents.roleTeam.selectAll": "Select all",
  "settings.subagents.roleTeam.alreadyInstalled": "Exists",
  "settings.subagents.roleTeam.readOnlyBadge": "Read-only",
  "settings.subagents.nameValidationUnderscore":
    "Name must be 2–50 letters, numbers, hyphens (-), or underscores (_).",
  "settings.subagents.form.model.default": "Inherit default",
  "settings.subagents.model.resetDefault": "Reset to default",
  "settings.subagents.form.readOnlyLabel": "Read-only protection (Plan mode)",
  "settings.subagents.form.readOnlyDescription":
    "Disallows Edit/Write/NotebookEdit/ApplyPatch and blocks mutating or destructive shell commands in Plan mode.",
  "settings.subagents.form.maxTurnsLabel": "Max turn budget (optional)",
  "settings.subagents.form.maxTurnsPlaceholder": "Default if empty (e.g. 10–18)",
  "settings.subagents.form.maxTurnsError": "Max turns must be an integer between 1 and 200.",
  "settings.subagents.form.nameDuplicateError":
    "A role with this name already exists in this scope.",
  "settings.subagents.form.nameReservedError": "This name is reserved by a core built-in agent.",
  "settings.subagents.form.discardChangesTitle": "Discard unsaved role changes?",
  "settings.subagents.form.discardChangesDescription":
    "You have unsaved changes in this form. Closing will discard them.",
  "settings.subagents.form.discardChangesConfirm": "Discard",
  "settings.subagents.tab.builtIn": "Built-in",
  "settings.subagents.tab.custom": "Custom",
  "settings.subagents.tab.plugin": "Plugins",
  "settings.subagents.tab.workflow": "Workflow roles",
  "settings.subagents.createRoleAction": "New role",
  "settings.subagents.createRoleTitle": "New custom role",
  "settings.subagents.createRoleDescription":
    "Create a custom specialist role. Saved under Custom for @mentions and auto-delegation.",
  "settings.subagents.editRoleTitle": "Edit custom role",
  "settings.subagents.editRoleDescription":
    "Update the custom role's name, model, tool permissions, and system prompt.",
  "settings.subagents.customizeRoleTitle": "Customize built-in role",
  "settings.subagents.customizeRoleDescription":
    "Create an editable copy overriding the built-in role. Deleting the copy restores the built-in version.",
  "settings.subagents.builtInGroup.specialists": "Built-in engineering roles",
  "settings.subagents.builtInGroup.core": "Core general agents",
  "settings.subagents.customEmptyTitle": "No custom roles yet",
  "settings.subagents.customEmptyDescription":
    "{builtInCount} built-in roles are already ready to use. Click New role, customize a built-in role, or import roles.",
  "settings.subagents.workspaceEmptyTitle": "No workspace-only roles in this project",
  "settings.subagents.workspaceEmptyDescription":
    "User and built-in roles still apply automatically here. Create or import roles here for project-specific overrides.",
};
