export const privacyImageRedactionZhCN: Record<string, string> = {
  "settings.providerManagement.mediaRedact": "本地 OCR 涂黑脱敏",
  "settings.providerManagement.redactUnreadAction": "无法读取图片时",
  "settings.providerManagement.redactUnreadBlock": "阻止发送（推荐）",
  "settings.providerManagement.redactUnreadGuide": "替换为本地提取提示",
  "settings.providerManagement.redactUnreadAllow": "放行原图并记录",
  "settings.providerManagement.redactedImages": "已涂黑图片",
  "settings.providerManagement.unreadImages": "未读图片",
  "settings.providerManagement.ocrEngine": "OCR 引擎",
  "settings.providerManagement.ocrEngineCardTitle": "本地 OCR 识别引擎（全局生效）",
  "settings.providerManagement.ocrEngineCardDesc":
    "图片脱敏全程在本地完成、原图绝不外发。默认零配置使用系统内置 OCR（Windows OCR / Apple Vision / Tesseract）；可选下载固定 revision 并校验 SHA-256 的 Apache-2.0 PP-OCRv6 权重。",
  "settings.providerManagement.ocrEngineMode": "引擎策略",
  "settings.providerManagement.ocrEngineAuto": "自动（优先高精度模型，否则用系统 OCR）",
  "settings.providerManagement.ocrEngineSystem": "仅使用系统内置 OCR",
  "settings.providerManagement.ocrEnginePpocr": "仅使用本地 PP-OCRv6 权重",
  "settings.providerManagement.ocrMirrorLabel": "自定义模型镜像（可选）",
  "settings.providerManagement.ocrMirrorPlaceholder": "https://hf-mirror.com",
  "settings.providerManagement.ocrMirrorHelp":
    "留空时自动优先官方 Hugging Face 并回落国内镜像 hf-mirror.com；仅支持无凭据的 https:// 或本机环回地址。",
  "settings.providerManagement.ocrModelPinInfo":
    "固定权重：{name}（{license} · {sizeMb} MB · 3 文件 SHA-256 校验，官方源 {primary} / 回落 {mirror}）",
  "markdownImage.markupToolPen": "红笔批注",
  "markdownImage.markupToolRedact": "涂黑打码框",
};

export const privacyImageRedactionEnUS: Record<string, string> = {
  "settings.providerManagement.mediaRedact": "Local OCR blackout redaction",
  "settings.providerManagement.redactUnreadAction": "When image cannot be read",
  "settings.providerManagement.redactUnreadBlock": "Block sending (recommended)",
  "settings.providerManagement.redactUnreadGuide": "Replace with extraction guidance",
  "settings.providerManagement.redactUnreadAllow": "Allow original & record",
  "settings.providerManagement.redactedImages": "Redacted images",
  "settings.providerManagement.unreadImages": "Unread images",
  "settings.providerManagement.ocrEngine": "OCR engine",
  "settings.providerManagement.ocrEngineCardTitle": "Local OCR engine (global)",
  "settings.providerManagement.ocrEngineCardDesc":
    "Image redaction runs strictly on-device with zero original image upload. Built-in OS OCR (Windows OCR / Apple Vision / Tesseract) works out of the box; optional pinned Apache-2.0 PP-OCRv6 weights are SHA-256 verified.",
  "settings.providerManagement.ocrEngineMode": "Engine mode",
  "settings.providerManagement.ocrEngineAuto": "Auto (prefer PP-OCRv6, fallback to OS OCR)",
  "settings.providerManagement.ocrEngineSystem": "Built-in OS OCR only",
  "settings.providerManagement.ocrEnginePpocr": "Local PP-OCRv6 weights only",
  "settings.providerManagement.ocrMirrorLabel": "Custom model mirror (optional)",
  "settings.providerManagement.ocrMirrorPlaceholder": "https://hf-mirror.com",
  "settings.providerManagement.ocrMirrorHelp":
    "Leave blank to try Hugging Face first with automatic fallback to hf-mirror.com. Accepts credential-free https:// or local loopback URLs only.",
  "settings.providerManagement.ocrModelPinInfo":
    "Pinned weights: {name} ({license} · {sizeMb} MB · 3 SHA-256 verified files, {primary} / fallback {mirror})",
  "markdownImage.markupToolPen": "Red pen markup",
  "markdownImage.markupToolRedact": "Blackout redaction box",
};
