import {
  completeNewModelSelection,
  shouldShowModelVisionBadge,
  type ModelSelectionProviderView,
} from "@lcode/provider";
import type { IModelSelectionService, ISettingService } from "@lcode/services";
import { resolveDesktopAssistantSettings, type ModelSelection } from "@lcode/shared";
import type {
  DesktopAssistantModelOption,
  DesktopAssistantSelectedModel,
} from "@lcode/shared/desktop-assistant";

// 桥上只有展示文本可以缩短，截断模型或供应商 ID 会把一次选择路由给别的条目。
function validId(value: string): boolean {
  return value.length > 0 && value.length <= 256 && value === value.trim() && value.isWellFormed();
}

export function assistantModelLabel(value: string): string {
  const label = value.trim().toWellFormed();
  if (label.length <= 256) return label;
  // 末位可能是双单元字符的前半，不能将截断的代理项送给 Rust。
  return label.slice(0, (label.codePointAt(255) ?? 0) > 0xffff ? 255 : 256).trimEnd();
}

function eligibleProvider(provider: ModelSelectionProviderView): boolean {
  return (
    validId(provider.providerId) &&
    provider.config.access?.type !== "zhipu-account" &&
    !!provider.config.api?.type
  );
}

// 同名的多个登录连接在小窗中无法区分，只给有可选模型的同名供应商加展示序号。
function providerDisplayNames(providers: readonly ModelSelectionProviderView[]) {
  const groups = new Map<string, string[]>();
  for (const provider of providers) {
    if (!eligibleProvider(provider) || !provider.models.some((entry) => validId(entry.modelId)))
      continue;
    const name = assistantModelLabel(provider.providerName ?? "") || provider.providerId;
    const group = groups.get(name);
    if (group) group.push(provider.providerId);
    else groups.set(name, [provider.providerId]);
  }
  const labels = new Map<string, string>();
  for (const [name, ids] of groups) {
    ids.forEach((id, index) => {
      labels.set(id, ids.length === 1 ? name : assistantModelLabel(`${index + 1} · ${name}`));
    });
  }
  return labels;
}

export interface AssistantModelCatalogSummary {
  modelDisplayName?: string;
  defaultModelDisplayName?: string;
  selectedModel?: DesktopAssistantSelectedModel;
  modelOptions?: DesktopAssistantModelOption[];
}

/** 读取本地 Host 已配置的可用模型摘要（纯展示元数据，零凭据），供独立悬浮小窗展示与直选。 */
export async function readAssistantModelCatalogSummary(
  modelSelectionService: Pick<IModelSelectionService, "getView"> | undefined,
  currentSelection: ModelSelection | undefined,
): Promise<AssistantModelCatalogSummary> {
  const view = modelSelectionService
    ? await modelSelectionService.getView().catch(() => null)
    : null;
  const modelOptions: DesktopAssistantModelOption[] = [];
  if (view) {
    const names = providerDisplayNames(view.providers);
    for (const provider of view.providers) {
      const providerName = names.get(provider.providerId);
      if (!providerName) continue;
      for (const entry of provider.models) {
        // 48 是单帧容量；提前终止遍历会漏掉后续供应商，分片交给绑定对应的 Coordinator。
        if (!validId(entry.modelId)) continue;
        const supportsVisionInput = shouldShowModelVisionBadge(
          entry.modelId,
          entry.config.properties?.inputFormat?.supportsImage,
          provider.config.access,
        );
        modelOptions.push({
          providerId: provider.providerId,
          modelId: entry.modelId,
          label: assistantModelLabel(entry.catalog?.name ?? "") || entry.modelId,
          providerName,
          ...(supportsVisionInput ? { supportsVisionInput: true as const } : {}),
        });
      }
    }
  }
  const findLabel = (providerId: string, modelId: string): string | undefined =>
    modelOptions.find((item) => item.providerId === providerId && item.modelId === modelId)?.label;
  const preferred =
    view?.preferredSelection &&
    validId(view.preferredSelection.providerId) &&
    validId(view.preferredSelection.modelId)
      ? view.preferredSelection
      : undefined;
  const defaultModelDisplayName = preferred
    ? (findLabel(preferred.providerId, preferred.modelId) ?? preferred.modelId)
    : modelOptions[0]?.label;
  const selectedModel =
    currentSelection && validId(currentSelection.providerId) && validId(currentSelection.modelId)
      ? {
          providerId: currentSelection.providerId,
          modelId: currentSelection.modelId,
        }
      : undefined;
  const modelDisplayName = selectedModel
    ? (findLabel(selectedModel.providerId, selectedModel.modelId) ?? selectedModel.modelId)
    : undefined;
  return {
    ...(modelDisplayName ? { modelDisplayName } : {}),
    ...(defaultModelDisplayName ? { defaultModelDisplayName } : {}),
    ...(selectedModel ? { selectedModel } : {}),
    // 读取失败时不清空小窗上次完整目录；成功读到空目录才发送空数组。
    ...(view ? { modelOptions } : {}),
  };
}

/** 校验并持久化来自悬浮小窗的模型选择至唯一配置源 AppSettings.desktopAssistant.modelSelection。 */
export async function selectAssistantModelOnHost(params: {
  settingService: Pick<ISettingService, "get" | "update">;
  modelSelectionService?: Pick<IModelSelectionService, "getView">;
  selection: DesktopAssistantSelectedModel | null;
}): Promise<{
  status: "accepted" | "rejected";
  reasonCode?: string;
  modelSelection?: ModelSelection;
}> {
  const current = await params.settingService.get();
  const pref = resolveDesktopAssistantSettings(current.desktopAssistant);
  if (params.selection === null) {
    await params.settingService.update({
      desktopAssistant: { ...pref, modelSelection: null },
    });
    return { status: "accepted" };
  }
  const picked: ModelSelection = {
    providerId: params.selection.providerId,
    modelId: params.selection.modelId,
  };
  const view = params.modelSelectionService
    ? await params.modelSelectionService.getView().catch(() => null)
    : null;
  // 菜单打开后供应商可能已停用；校验失败不能把小窗传入的任意模型写入全局配置。
  if (!view) return { status: "rejected", reasonCode: "model_catalog_unavailable" };
  if (
    !validId(picked.modelId) ||
    !view.providers.some(
      (provider) =>
        provider.providerId === picked.providerId &&
        eligibleProvider(provider) &&
        provider.models.some((model) => model.modelId === picked.modelId),
    )
  ) {
    return { status: "rejected", reasonCode: "model_not_found" };
  }
  const completed = completeNewModelSelection(view, picked) ?? picked;
  await params.settingService.update({
    desktopAssistant: { ...pref, modelSelection: completed },
  });
  return { status: "accepted", modelSelection: completed };
}
