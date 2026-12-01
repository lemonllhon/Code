import type { ModelSelection } from "@lcode/contracts";
import type { PresentationSurface } from "@lcode/core";
import { resolveModelSelectionSpeed } from "@lcode/provider";
import { createNodeModelSelectionFacade } from "@lcode/provider-node";
import type { LCodeAppOptions } from "../app/types.js";

export function applyProtocolPresentationSurface(
  options: Omit<LCodeAppOptions, "providerRegistry">,
  presentationSurface: PresentationSurface,
): Omit<LCodeAppOptions, "providerRegistry"> {
  return { ...options, runtimeConfig: { ...options.runtimeConfig, presentationSurface } };
}

/** 进程 Registry 是当前 Environment 的唯一模型配置源。 */
export function applyProtocolProviderRegistry(
  options: Omit<LCodeAppOptions, "providerRegistry">,
  providerRegistry: LCodeAppOptions["providerRegistry"],
  configuredDefaultModelSelection?: ModelSelection,
): LCodeAppOptions {
  return {
    ...options,
    providerRegistry,
    ...(configuredDefaultModelSelection ? { configuredDefaultModelSelection } : {}),
  };
}

/** 只读同进程已应用快照；不为子任务另发 Host RPC，也不在 ModelFactory 偷换模型。 */
export function createProtocolEffectiveModelSelectionResolver(
  registryService: Parameters<typeof createNodeModelSelectionFacade>[0],
): NonNullable<LCodeAppOptions["resolveEffectiveModelSelection"]> {
  const modelSelectionFacade = createNodeModelSelectionFacade(registryService);
  return (selection, parent) => {
    let view = modelSelectionFacade.getView(undefined, undefined, { selection });
    if (selection.options?.speed === undefined && !view.selectionIssue && view.effectiveSelection) {
      // 先按原规则对应账号，再给未来模板继承父速度；目标不支持则由同一规则选正常默认。
      const candidate = { ...selection, providerId: view.effectiveSelection.providerId };
      const inherited = resolveModelSelectionSpeed(registryService.getView(), candidate, parent);
      if (inherited !== candidate) {
        view = modelSelectionFacade.getView(undefined, undefined, { selection: inherited });
      }
    }
    return {
      effectiveSelection: view.effectiveSelection ?? null,
      selectionIssue: view.selectionIssue,
    };
  };
}
