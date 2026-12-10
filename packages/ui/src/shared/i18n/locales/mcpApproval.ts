export const mcpApprovalZhCN: Record<string, string> = {
  "settings.mcp.policy.defaultApproval": "服务器默认审批",
  "settings.mcp.policy.defaultApprovalHint":
    "服务器默认审批作用于常规权限模式；开启「完全访问」时会自动放行。",
  "settings.mcp.policy.auto": "自动",
  "settings.mcp.policy.prompt": "每次询问",
  "settings.mcp.policy.writes": "仅写操作询问",
  "settings.mcp.policy.approve": "默认允许",
  "settings.mcp.policy.required": "启动要求",
  "settings.mcp.policy.optional": "可选",
  "settings.mcp.policy.requiredOption": "必须就绪",
  "settings.mcp.policy.readiness": "启动就绪方式",
  "settings.mcp.policy.connection": "实时连接",
  "settings.mcp.policy.catalog": "可复用工具目录",
  "settings.mcp.policy.parallel": "工具并发",
  "settings.mcp.policy.parallelOption": "并行",
  "settings.mcp.policy.serial": "串行",
  "settings.mcp.policy.bearerTokenEnvVar": "Bearer Token 环境变量",
  "settings.mcp.policy.envHttpHeadersJson": "HTTP 请求头环境变量（JSON）",
  "settings.mcp.policy.invalidCredentials":
    "请填写环境变量名，或填写将请求头名称映射到环境变量名的 JSON 对象。",
  "settings.mcp.approval.title": "逐工具审批",
  "settings.mcp.approval.overrideHint":
    "逐工具规则优先于服务器默认审批；显式设为「询问」或「拒绝」的工具在「完全访问」下仍生效。",
  "settings.mcp.approval.toolLabel": "{tool} 的审批",
  "settings.mcp.approval.inherit": "继承默认",
  "settings.mcp.approval.allow": "允许",
  "settings.mcp.approval.ask": "询问",
  "settings.mcp.approval.deny": "拒绝",
  "settings.mcp.approval.empty": "连接服务器后可编辑已发现的工具。",
  "settings.mcp.approval.workspaceHint":
    "工作区设置可要求询问或拒绝。免确认的「允许」请在用户设置中配置。",
};

export const mcpApprovalEnUS: Record<string, string> = {
  "settings.mcp.policy.defaultApproval": "Server approval default",
  "settings.mcp.policy.defaultApprovalHint":
    "Server approval defaults apply in standard permission modes and are bypassed in Full access.",
  "settings.mcp.policy.auto": "Automatic",
  "settings.mcp.policy.prompt": "Ask every time",
  "settings.mcp.policy.writes": "Ask for writes",
  "settings.mcp.policy.approve": "Approve by default",
  "settings.mcp.policy.required": "Startup requirement",
  "settings.mcp.policy.optional": "Optional",
  "settings.mcp.policy.requiredOption": "Required",
  "settings.mcp.policy.readiness": "Startup readiness",
  "settings.mcp.policy.connection": "Live connection",
  "settings.mcp.policy.catalog": "Reuse tool catalog",
  "settings.mcp.policy.parallel": "Tool concurrency",
  "settings.mcp.policy.parallelOption": "Parallel",
  "settings.mcp.policy.serial": "Serial",
  "settings.mcp.policy.bearerTokenEnvVar": "Bearer token environment variable",
  "settings.mcp.policy.envHttpHeadersJson": "HTTP header environment variables (JSON)",
  "settings.mcp.policy.invalidCredentials":
    "Enter environment variable names or a JSON map from header names to variable names.",
  "settings.mcp.approval.title": "Tool approvals",
  "settings.mcp.approval.overrideHint":
    "Per-tool rules override the server default; explicit Ask and Deny rules still apply in Full access.",
  "settings.mcp.approval.toolLabel": "Approval for {tool}",
  "settings.mcp.approval.inherit": "Inherit",
  "settings.mcp.approval.allow": "Allow",
  "settings.mcp.approval.ask": "Ask",
  "settings.mcp.approval.deny": "Deny",
  "settings.mcp.approval.empty": "Connect the server to discover its tools.",
  "settings.mcp.approval.workspaceHint":
    "Workspace settings can require approval or deny a tool. Set Allow in user settings.",
};
