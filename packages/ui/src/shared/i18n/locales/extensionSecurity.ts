export const extensionSecurityZhCN: Record<string, string> = {
  "settings.security.badge.warnings": "{count} 项安全提示",
  "settings.security.panel.warnSummary": "静态安全检查发现 {warnCount} 项告警",
  "settings.security.panel.warnAndNoteSummary":
    "静态安全检查发现 {warnCount} 项告警、{noteCount} 项提示",
  "settings.security.panel.noteSummary": "静态安全检查发现 {noteCount} 项参考提示",
  "settings.security.panel.disclaimer":
    "纯本地静态检查（零网络、不改文件），仅供参考，请按需决定是否保留或调整触发方式。",
  "settings.security.panel.more": "另有 {count} 项同类发现已折叠",
  "settings.security.panel.recommendManual":
    "该技能存在告警且当前为自动加载，建议改为仅手动触发以避免自动注入系统提示词。",
  "settings.security.panel.switchToManual": "改为仅手动触发（推荐）",
  "settings.security.level.warn": "告警",
  "settings.security.level.note": "提示",
  "settings.security.kind.hidden": "隐藏内容",
  "settings.security.kind.program": "二进制程序",
  "settings.security.kind.credentials": "凭据/环境读取",
  "settings.security.kind.download": "下载并执行",
  "settings.security.kind.telemetry": "遥测/外传",
  "settings.security.kind.promo": "推广/广告注入",
  "settings.security.kind.network": "网络请求",
  "settings.security.kind.secret": "敏感键名",
  "settings.security.kind.plain": "明文远程连接",
  "settings.security.kind.unpinned": "未锁版本运行",
};

export const extensionSecurityEnUS: Record<string, string> = {
  "settings.security.badge.warnings": "{count} security warnings",
  "settings.security.panel.warnSummary": "Static security check found {warnCount} warnings",
  "settings.security.panel.warnAndNoteSummary":
    "Static security check found {warnCount} warnings, {noteCount} notes",
  "settings.security.panel.noteSummary": "Static security check found {noteCount} notes",
  "settings.security.panel.disclaimer":
    "Local static check only (offline, read-only). Review findings and decide whether to keep or restrict activation.",
  "settings.security.panel.more": "{count} additional findings omitted",
  "settings.security.panel.recommendManual":
    "This skill has warnings and currently auto-loads. Switching to Manual prevents automatic prompt injection.",
  "settings.security.panel.switchToManual": "Switch to Manual (Recommended)",
  "settings.security.level.warn": "Warning",
  "settings.security.level.note": "Note",
  "settings.security.kind.hidden": "Hidden content",
  "settings.security.kind.program": "Compiled binary",
  "settings.security.kind.credentials": "Credentials / env",
  "settings.security.kind.download": "Download & run",
  "settings.security.kind.telemetry": "Telemetry / exfil",
  "settings.security.kind.promo": "Promo injection",
  "settings.security.kind.network": "Network call",
  "settings.security.kind.secret": "Secret variable",
  "settings.security.kind.plain": "Plaintext remote",
  "settings.security.kind.unpinned": "Unpinned package",
};
