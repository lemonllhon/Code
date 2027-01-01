export const voiceServiceZhCN = {
  "voiceInput.dialog.funasrLinkInvalid":
    "请重新粘贴完整的 wss:// 链接。只允许一个非空的 token 参数，不能包含片段。",
  "voiceInput.dialog.funasrPendingUrl": "待填写的服务地址",
  "voiceInput.dialog.funasrTokenLabel": "访问令牌（可选）",
  "voiceInput.dialog.funasrTokenClear": "清除令牌",
  "voiceInput.dialog.funasrTokenSaved": "已保存令牌，留空可保留原令牌。",
  "voiceInput.dialog.funasrTokenReplacing": "保存后将替换原令牌。",
  "voiceInput.dialog.funasrTokenRemoving": "保存后将清除原令牌。",
  "voiceInput.dialog.funasrTokenInvalid":
    "令牌仅支持 wss:// 地址。请检查令牌内容和长度（最多 8192 个字符）。",
  "voiceInput.card.enabledToggleLabel": "启用输入框语音功能",
  "voiceInput.card.enabledToggleDescription":
    "开启后在聊天输入框显示麦克风按钮；关闭后隐藏入口并保留已配置的识别服务。",
  "voiceInput.card.saveFailed": "保存失败。请检查配置，若其他窗口已修改此服务，请重新打开后再试。",
  "voiceInput.card.requestFailed": "操作未完成，请核对最新配置并重试。",
  "voiceInput.card.loadFailed": "读取语音服务失败。",
  "voiceInput.dialog.apiKeyRequired": "请填写此地址的 API 密钥。",
  "voiceInput.reason.network": "连接失败",
  "voiceInput.reason.timeout": "识别超时",
  "voiceInput.reason.rate": "服务限流",
  "voiceInput.reason.aborted": "操作已取消",
  "voiceInput.reason.unavailable": "识别服务不可用",
  "voiceInput.reason.unknownPaidOutcome": "计费结果未知",
  "voiceInput.dialog.serviceUrlRestricted":
    "请使用不含查询参数和片段的加密地址。仅回环或可信内网 IP 支持明文连接。",
};
export const voiceServiceEnUS = {
  "voiceInput.dialog.funasrLinkInvalid":
    "Paste a full wss:// URL with a single nonempty token parameter and no fragment.",
  "voiceInput.dialog.funasrPendingUrl": "the address you enter",
  "voiceInput.dialog.funasrTokenLabel": "Access token (optional)",
  "voiceInput.dialog.funasrTokenClear": "Clear token",
  "voiceInput.dialog.funasrTokenSaved": "A token is saved. Leave blank to keep it.",
  "voiceInput.dialog.funasrTokenReplacing": "Saving will replace the current token.",
  "voiceInput.dialog.funasrTokenRemoving": "Saving will remove the current token.",
  "voiceInput.dialog.funasrTokenInvalid":
    "Tokens require a wss:// URL. Check the token value and length (up to 8192 characters).",
  "voiceInput.card.enabledToggleLabel": "Enable voice input in composer",
  "voiceInput.card.enabledToggleDescription":
    "Show the microphone button inside the chat composer. When off, the entry is hidden while keeping your configured services.",
  "voiceInput.card.saveFailed":
    "Could not save. Check the configuration or reopen this service if another window changed it.",
  "voiceInput.card.requestFailed":
    "The operation did not complete. Check the latest configuration and try again.",
  "voiceInput.card.loadFailed": "Could not load voice services.",
  "voiceInput.dialog.apiKeyRequired": "Enter the API key for this endpoint.",
  "voiceInput.reason.network": "Connection failed",
  "voiceInput.reason.timeout": "Timed out",
  "voiceInput.reason.rate": "Rate limited",
  "voiceInput.reason.aborted": "Cancelled",
  "voiceInput.reason.unavailable": "Service unavailable",
  "voiceInput.reason.unknownPaidOutcome": "Billing status unknown",
  "voiceInput.dialog.serviceUrlRestricted":
    "Use an encrypted URL without a query or fragment. Plain connections require loopback or a private LAN IP.",
};
