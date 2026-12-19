import type { ModelCatalogPort, ModelSelection } from "@lcode/contracts";

/** 首次编排、审批修改、修订继续共用同一份宿主目录检查。 */
export function isAvailableWorkflowSelection(
  selection: ModelSelection,
  catalog: ModelCatalogPort | undefined,
): boolean {
  const entry = catalog
    ?.listModels()
    .find(
      (candidate) =>
        candidate.providerId === selection.providerId &&
        candidate.modelId === selection.modelId &&
        candidate.disabledReason === undefined,
    );
  if (entry === undefined) return false;
  const level = selection.options?.reasoningLevel;
  const speed = selection.options?.speed;
  return (
    (level === undefined || entry.reasoningLevels.includes(level)) &&
    (speed === undefined ||
      (entry.speeds ?? (entry.defaultSpeed ? [entry.defaultSpeed] : [])).includes(speed))
  );
}
