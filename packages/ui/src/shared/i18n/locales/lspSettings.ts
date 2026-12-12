export const lspZhCN = {
  "settings.lsp.title": "语言服务器",
  "settings.lsp.enabled": "启用语言服务器",
  "settings.lsp.scope": "适用于本机所有已授权的工作区。关闭后保留授权。",
  "settings.lsp.workspace": "当前工作区",
  "settings.lsp.warning": "授权后，语言服务器可在此目录运行并读取项目文件。请只授权可信目录。",
  "settings.lsp.authorize": "授权",
  "settings.lsp.revoke": "撤销授权",
  "settings.lsp.automatic": "自动发现",
  "settings.lsp.explicit": "自定义服务器（已替代自动发现）",
  "settings.lsp.summary": "可用表示已检测到依赖，服务按需启动。设置在下一轮对话生效。",
  "settings.lsp.available": "可用",
  "settings.lsp.missing": "缺少依赖",
  "settings.lsp.disabled": "已关闭",
  "settings.lsp.untrusted": "未授权",
  "settings.lsp.invalid": "配置无效",
  "settings.lsp.empty": "未配置语言服务器。",
  "settings.lsp.noTarget": "请先选择一个本地工作区。",
  "settings.lsp.remote":
    "此连接不支持授权。请在对应 Host 的用户配置 .lcode/cli/config.json 中设置 lsp。",
  "settings.lsp.unavailable": "无法检测语言服务器，请检查本机 CLI 后刷新。",
  "settings.lsp.error":
    "无法确认设置。请检查工作区路径及用户配置 .lcode/cli/config.json，然后刷新。",
};

export const lspEnUS: Record<keyof typeof lspZhCN, string> = {
  "settings.lsp.title": "Language servers",
  "settings.lsp.enabled": "Enable language servers",
  "settings.lsp.scope":
    "Applies to all authorized workspaces on this device. Turning this off keeps authorizations.",
  "settings.lsp.workspace": "Current workspace",
  "settings.lsp.warning":
    "Language servers can run in this directory and read project files. Only authorize directories you trust.",
  "settings.lsp.authorize": "Authorize",
  "settings.lsp.revoke": "Revoke",
  "settings.lsp.automatic": "Automatic discovery",
  "settings.lsp.explicit": "Custom servers (replace automatic discovery)",
  "settings.lsp.summary":
    "Available means dependencies were detected. Servers start on demand. Changes apply next turn.",
  "settings.lsp.available": "Available",
  "settings.lsp.missing": "Missing dependency",
  "settings.lsp.disabled": "Disabled",
  "settings.lsp.untrusted": "Not authorized",
  "settings.lsp.invalid": "Invalid configuration",
  "settings.lsp.empty": "No language servers configured.",
  "settings.lsp.noTarget": "Select a local workspace first.",
  "settings.lsp.remote":
    "Authorization is unavailable over this connection. Configure lsp in the user file .lcode/cli/config.json on the target Host.",
  "settings.lsp.unavailable": "Could not detect language servers. Check the local CLI and refresh.",
  "settings.lsp.error":
    "Could not confirm settings. Check the workspace path and user file .lcode/cli/config.json, then refresh.",
};
