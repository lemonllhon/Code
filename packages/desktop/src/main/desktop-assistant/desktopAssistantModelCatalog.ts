import { completeNewModelSelection } from "@lcode/provider";
import type { IModelSelectionService, ISettingService } from "@lcode/services";
import { resolveDesktopAssistantSettings, type ModelSelection } from "@lcode/shared";
import type {
  DesktopAssistantModelOption,
  DesktopAssistantSelectedModel,
} from "@lcode/shared/desktop-assistant";

const MAX_ASSISTANT_MODEL_OPTIONS = 48;

export interface AssistantModelCatalogSummary {
  modelDisplayName?: string;
  defaultModelDisplayName?: string;
  selectedModel?: DesktopAssistantSelectedModel;
  modelOptions: DesktopAssistantModelOption[];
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
    for (const provider of view.providers) {
      if (provider.config.access?.type === "zhipu-account" || !provider.config.api?.type) {
        continue;
      }
      const providerName = provider.providerName?.trim() || provider.providerId;
      for (const entry of provider.models) {
        if (modelOptions.length >= MAX_ASSISTANT_MODEL_OPTIONS) break;
        modelOptions.push({
          providerId: provider.providerId,
          modelId: entry.modelId,
          label: entry.catalog?.name?.trim() || entry.modelId,
          providerName,
        });
      }
      if (modelOptions.length >= MAX_ASSISTANT_MODEL_OPTIONS) break;
    }
  }
  const findLabel = (providerId: string, modelId: string): string | undefined =>
    modelOptions.find((item) => item.providerId === providerId && item.modelId === modelId)?.label;
  const preferred = view?.preferredSelection;
  const defaultModelDisplayName = preferred
    ? (findLabel(preferred.providerId, preferred.modelId) ?? preferred.modelId)
    : modelOptions[0]?.label;
  const selectedModel =
    currentSelection?.providerId?.trim() && currentSelection.modelId?.trim()
      ? {
          providerId: currentSelection.providerId.trim(),
          modelId: currentSelection.modelId.trim(),
        }
      : undefined;
  const modelDisplayName = selectedModel
    ? (findLabel(selectedModel.providerId, selectedModel.modelId) ?? selectedModel.modelId)
    : undefined;
  return {
    ...(modelDisplayName ? { modelDisplayName } : {}),
    ...(defaultModelDisplayName ? { defaultModelDisplayName } : {}),
    ...(selectedModel ? { selectedModel } : {}),
    modelOptions,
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
    providerId: params.selection.providerId.trim(),
    modelId: params.selection.modelId.trim(),
  };
  const view = params.modelSelectionService
    ? await params.modelSelectionService.getView().catch(() => null)
    : null;
  if (view) {
    const exists = view.providers.some(
      (provider) =>
        provider.providerId === picked.providerId &&
        provider.models.some((model) => model.modelId === picked.modelId),
    );
    if (!exists) {
      return { status: "rejected", reasonCode: "model_not_found" };
    }
  }
  const completed = view ? (completeNewModelSelection(view, picked) ?? picked) : picked;
  await params.settingService.update({
    desktopAssistant: { ...pref, modelSelection: completed },
  });
  return { status: "accepted", modelSelection: completed };
}
