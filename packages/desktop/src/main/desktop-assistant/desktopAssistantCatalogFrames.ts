import {
  DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES,
  type DesktopAssistantModelOption,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";

import type { ActiveBindingState } from "./desktopAssistantMessageRouter.js";
import type { AssistantBridgeTransport } from "./desktopAssistantProcessTransport.js";

type Summary = Extract<HostToAssistantMessage, { type: "host.configSummary" }>;
type Page = Extract<HostToAssistantMessage, { type: "host.modelCatalogPage" }>;
const FRAME_ITEMS = 48;
const byteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

// 旧组件按 UTF-8 字节限制字段且拒绝未知字段。只缩短展示文本，不改变任何模型身份。
function legacyText(text: string): string {
  let value = text;
  while (Buffer.byteLength(value) > 256) value = value.slice(0, -1);
  return value.toWellFormed().trimEnd();
}

function legacySummary(summary: Summary): Summary {
  const { modelOptions, selectedModel, ...base } = summary;
  const validId = (id: string) => Buffer.byteLength(id) <= 256;
  const legacy: Summary = { ...base };
  if (selectedModel && validId(selectedModel.providerId) && validId(selectedModel.modelId)) {
    legacy.selectedModel = selectedModel;
  }
  if (!modelOptions) return legacy;
  const items: DesktopAssistantModelOption[] = [];
  for (const { providerId, modelId, label, providerName } of modelOptions) {
    if (!validId(providerId) || !validId(modelId)) continue;
    items.push({
      providerId,
      modelId,
      label: legacyText(label),
      providerName: legacyText(providerName),
    });
    if (items.length === FRAME_ITEMS) break;
  }
  legacy.modelOptions = items;
  while (items.length && byteLength(legacy) > DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES)
    items.pop();
  return legacy;
}

// 目录可能有数百项。单帧容纳不下时，保留配置主帧，按实际序列化字节数拆分，不截断供应商。
function sendAssistantConfigFrames(
  summary: Summary,
  supportsPages: boolean,
  send: (message: Summary | Page) => boolean,
): boolean {
  if (!supportsPages) return send(legacySummary(summary));
  const { modelOptions, ...header } = summary;
  if (
    !modelOptions ||
    (modelOptions.length <= FRAME_ITEMS &&
      byteLength(summary) <= DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES)
  ) {
    return send(summary);
  }
  if (!send(header) || modelOptions.length > 65536) return false;
  for (let offset = 0; offset < modelOptions.length; ) {
    const page: Page = {
      type: "host.modelCatalogPage",
      bindingId: summary.bindingId,
      bindingGeneration: summary.bindingGeneration,
      configRevision: summary.configRevision,
      offset,
      last: false,
      modelOptions: [],
    };
    let size = byteLength(page);
    for (const item of modelOptions.slice(offset, offset + FRAME_ITEMS)) {
      const next = size + byteLength(item) + (page.modelOptions.length ? 1 : 0);
      if (next > DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES) break;
      page.modelOptions.push(item);
      size = next;
    }
    if (!page.modelOptions.length) return false;
    offset += page.modelOptions.length;
    page.last = offset === modelOptions.length;
    if (!send(page)) return false;
  }
  return true;
}

export type AssistantConfigSummary = Omit<Summary, "type" | "bindingId" | "bindingGeneration">;

export function sendAssistantConfigSummary(
  binding: ActiveBindingState | null,
  transport: AssistantBridgeTransport | null,
  supportsPages: boolean,
  summary: AssistantConfigSummary,
): boolean {
  // 供应商或语音配置变化会并发读取摘要，旧请求不能覆盖已送达的新目录。换绑后从新绑定重新计数。
  if (
    !binding?.hostAlive ||
    !transport ||
    summary.configRevision <= (binding.lastConfigRevision ?? -1)
  )
    return false;
  binding.modeCapabilities = { ...summary.modeCapabilities };
  binding.lastConfigRevision = summary.configRevision;
  return sendAssistantConfigFrames(
    {
      type: "host.configSummary",
      bindingId: binding.bindingId,
      bindingGeneration: binding.bindingGeneration,
      ...summary,
    },
    supportsPages,
    (frame) => transport.send(frame),
  );
}
