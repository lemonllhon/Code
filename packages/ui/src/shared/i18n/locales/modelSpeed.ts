export const modelSpeedZhCN = {
  "settings.modelProvider.reasoningSource": "档位来源为{source}",
  "settings.modelProvider.reasoningSource.global": "全局默认",
  "settings.modelProvider.reasoningSource.protocol": "协议规则",
  "settings.modelProvider.reasoningSource.family": "模型家族规则",
  "settings.modelProvider.reasoningSource.model": "模型专属规则",
  "settings.modelProvider.reasoningSource.site": "站点规则",
  "settings.modelProvider.reasoningSource.provider": "供应商目录",
  "settings.modelProvider.reasoningSource.personal": "个人配置",
  "settings.modelProvider.reasoningSource.openai-responses": "OpenAI Responses 协议默认",
  "settings.modelProvider.reasoningSource.openai-chat-completions":
    "OpenAI Chat Completions 协议默认",
  "settings.modelProvider.reasoningSource.anthropic-messages": "Anthropic Messages 协议默认",
  "settings.modelProvider.personalReasoningMap": "请求映射使用个人配置",
  "settings.modelProvider.reasoningFields": "请求字段为 {fields}",
  "chat.error.reasoning.rejected":
    "当前供应商拒绝了 {model} 的「{level}」思考级别，请切换其他级别后重试。",
  "chat.error.reasoning.currentModel": "当前模型",
  "chat.toolbar.speed.tooltip": "模型速度",
  "chat.toolbar.speed.modelDefault": "默认",
  "chat.toolbar.speed.standard": "标准",
  "chat.toolbar.speed.fast": "快速",
  "chat.toolbar.speed.ultrafast": "极速",
  "chat.toolbar.speed.flex": "弹性",
  "chat.error.speed.rejected":
    "当前模型或通道不支持高速档位，未自动降档。请更换为「{speed}」档位后重试。",
  "chat.error.speed.interrupted":
    "当前使用高速档位期间请求中断或失败，未自动降档。建议更换为「{speed}」档位后重试。",
  "chat.error.speed.switchToDefault": "切换为「{speed}」档位",
};

export const modelSpeedEnUS = {
  "settings.modelProvider.reasoningSource": "Levels from {source}",
  "settings.modelProvider.reasoningSource.global": "global defaults",
  "settings.modelProvider.reasoningSource.protocol": "protocol rules",
  "settings.modelProvider.reasoningSource.family": "model family rules",
  "settings.modelProvider.reasoningSource.model": "model rules",
  "settings.modelProvider.reasoningSource.site": "endpoint rules",
  "settings.modelProvider.reasoningSource.provider": "provider catalog",
  "settings.modelProvider.reasoningSource.personal": "personal settings",
  "settings.modelProvider.reasoningSource.openai-responses": "OpenAI Responses defaults",
  "settings.modelProvider.reasoningSource.openai-chat-completions":
    "OpenAI Chat Completions defaults",
  "settings.modelProvider.reasoningSource.anthropic-messages": "Anthropic Messages defaults",
  "settings.modelProvider.personalReasoningMap": "Personal request mapping",
  "settings.modelProvider.reasoningFields": "Request fields include {fields}",
  "chat.error.reasoning.rejected":
    "The provider rejected the {model} reasoning level “{level}”. Choose another level and retry.",
  "chat.error.reasoning.currentModel": "the current model",
  "chat.toolbar.speed.tooltip": "Model speed",
  "chat.toolbar.speed.modelDefault": "Default",
  "chat.toolbar.speed.standard": "Standard",
  "chat.toolbar.speed.fast": "Fast",
  "chat.toolbar.speed.ultrafast": "Ultra Fast",
  "chat.toolbar.speed.flex": "Flex",
  "chat.error.speed.rejected":
    "This model or endpoint does not support the fast speed tier. Automatic downgrade is disabled; switch to {speed} and retry.",
  "chat.error.speed.interrupted":
    "The request was interrupted or failed while using a fast speed tier. Automatic downgrade is disabled; try switching to {speed} and retry.",
  "chat.error.speed.switchToDefault": "Switch to {speed}",
};
